import { useEffect, useRef, useState } from "react";
import AgoraRTC from "agora-rtc-sdk-ng";
import {
  doc, setDoc, updateDoc, deleteDoc, serverTimestamp,
  collection, query, orderBy, limit, onSnapshot,
} from "firebase/firestore";
import { auth, db } from "./firebase";

const APP_ID = import.meta.env.VITE_AGORA_APP_ID;

// Calls our server with the user's login token
async function api(path, options = {}) {
  const idToken = await auth.currentUser.getIdToken();
  const res = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}`, ...options.headers },
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function getToken(channel, role) {
  const { status, data } = await api(`/api/token?channel=${encodeURIComponent(channel)}&role=${role}`);
  if (status === 402) {
    const err = new Error("premium");
    err.premium = true;
    throw err;
  }
  if (status !== 200) throw new Error(data.error || "Token server not responding. Is server.mjs running?");
  return data.token;
}

// mode: "host" or "viewer"; roomId: creator's user id
// host: { name, photo, premium, price }
export default function LiveRoom({ mode, roomId, host, coins, onExit, onOpenWallet }) {
  const videoRef = useRef(null);
  const [message, setMessage] = useState("Connecting…");
  const [needsUnlock, setNeedsUnlock] = useState(false);
  const [unlockError, setUnlockError] = useState("");
  const [attempt, setAttempt] = useState(0); // bump to retry after unlocking
  const [gifts, setGifts] = useState({});
  const [feed, setFeed] = useState([]);
  const [giftError, setGiftError] = useState("");
  const [chatText, setChatText] = useState("");
  const [chatError, setChatError] = useState("");
  const [joinedAt] = useState(() => Date.now());

  // Gift catalogue (for viewers)
  useEffect(() => {
    if (mode !== "viewer") return;
    fetch("/api/gifts").then((r) => r.json()).then((d) => setGifts(d.gifts || {})).catch(() => {});
  }, [mode]);

  // Live gift feed: shows gifts sent since you opened this live
  useEffect(() => {
    const q = query(collection(db, "lives", roomId, "events"), orderBy("createdAt", "desc"), limit(30));
    return onSnapshot(q, (snap) => {
      const items = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((e) => (e.createdAt?.toMillis?.() ?? Date.now()) >= joinedAt - 5000)
        .reverse();
      setFeed(items);
    }, () => {});
  }, [roomId, joinedAt]);

  async function sendChat() {
    const text = chatText.trim();
    if (!text) return;
    setChatError("");
    setChatText("");
    const { status, data } = await api("/api/live/chat", {
      method: "POST",
      body: JSON.stringify({ roomId, text }),
    });
    if (status !== 200) {
      setChatError(data.error || "Message not sent.");
      setChatText(text); // give it back so they can retry
    }
  }

  async function sendGift(giftId) {
    setGiftError("");
    const { status, data } = await api("/api/live/gift", {
      method: "POST",
      body: JSON.stringify({ roomId, gift: giftId }),
    });
    if (status !== 200) setGiftError(data.error || "Could not send gift.");
  }

  useEffect(() => {
    let cancelled = false;
    let client = null;
    let tracks = [];
    let heartbeat = null;
    let listedLive = false;
    const liveRef = doc(db, "lives", roomId);

    async function start() {
      if (mode === "host") {
        client = AgoraRTC.createClient({ mode: "live", codec: "vp8" });
        await client.setClientRole("host");
        const token = await getToken(roomId, "host");
        if (cancelled) return;
        await client.join(APP_ID, roomId, token, null);
        if (cancelled) return;
        tracks = await AgoraRTC.createMicrophoneAndCameraTracks();
        if (cancelled) return;
        tracks[1].play(videoRef.current);
        await client.publish(tracks);

        await setDoc(liveRef, {
          name: host.name,
          photo: host.photo || "",
          thumb: host.thumb || "",
          country: host.country || "",
          premium: !!host.premium,
          price: host.premium ? host.price : 0,
          startedAt: serverTimestamp(),
          lastSeen: serverTimestamp(),
        });
        listedLive = true;
        heartbeat = setInterval(() => {
          updateDoc(liveRef, { lastSeen: serverTimestamp() }).catch(() => {});
        }, 30000);
        setMessage(host.premium ? `You are live (premium, ${host.price} coins)` : "You are live");
      } else {
        // Get the token first: for premium lives the server refuses until paid
        const token = await getToken(roomId, "audience");
        if (cancelled) return;
        client = AgoraRTC.createClient({ mode: "live", codec: "vp8" });
        await client.setClientRole("audience");
        client.on("user-published", async (user, mediaType) => {
          await client.subscribe(user, mediaType);
          if (mediaType === "video") user.videoTrack.play(videoRef.current);
          if (mediaType === "audio") user.audioTrack.play();
          setMessage("");
        });
        client.on("user-unpublished", () => setMessage("The creator has ended the live."));
        await client.join(APP_ID, roomId, token, null);
        setNeedsUnlock(false);
        setMessage("Waiting for the creator…");
      }
    }

    const started = start().catch((err) => {
      if (err.premium) {
        setNeedsUnlock(true);
        setMessage("");
        return;
      }
      console.error(err);
      setMessage("Error: " + err.message);
    });

    return () => {
      cancelled = true;
      started.finally(() => {
        clearInterval(heartbeat);
        tracks.forEach((t) => t.close());
        if (listedLive) deleteDoc(liveRef).catch(() => {});
        if (client) client.leave();
      });
    };
  }, [mode, roomId, attempt]);

  async function unlock() {
    setUnlockError("");
    const { status, data } = await api("/api/live/unlock", {
      method: "POST",
      body: JSON.stringify({ roomId }),
    });
    if (status === 200) {
      setMessage("Joining…");
      setAttempt((a) => a + 1);
    } else {
      setUnlockError(data.error || "Could not unlock this live.");
    }
  }

  return (
    <div className="live room">
      <div className="room-bar">
        <span className="room-name">{mode === "host" ? "Your live" : host.name}</span>
        <button onClick={onExit}>{mode === "host" ? "End live" : "Leave"}</button>
      </div>

      {needsUnlock ? (
        <div className="unlock">
          <h3>💎 Premium live</h3>
          <p>Enter for {host.price} coins. You have {coins}.</p>
          {coins >= host.price ? (
            <button onClick={unlock}>Enter for {host.price} coins</button>
          ) : (
            <button onClick={onOpenWallet}>Buy coins</button>
          )}
          {unlockError && <p className="error">{unlockError}</p>}
        </div>
      ) : (
        <div className="stage">
          <div ref={videoRef} className="video" />
          {feed.length > 0 && (
            <ul className="feed">
              {feed.map((e) => (
                <li key={e.id} className={e.type === "gift" ? "gift-msg" : ""}>
                  <b>{e.fromName}{e.isHost ? " (host)" : ""}</b>{" "}
                  {e.type === "gift" ? `sent ${e.emoji} ${e.giftName}` : e.text}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {message && <p className="message">{message}</p>}

      {!needsUnlock && (
        <div className="chat">
          <input
            value={chatText}
            onChange={(e) => setChatText(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && sendChat()}
            placeholder="Say something…"
            maxLength={200}
          />
          <button onClick={sendChat}>Send</button>
        </div>
      )}
      {chatError && <p className="error">{chatError}</p>}

      {mode === "viewer" && !needsUnlock && Object.keys(gifts).length > 0 && (
        <div className="gifts">
          {Object.entries(gifts).map(([id, g]) => (
            <button key={id} className="gift" onClick={() => sendGift(id)} title={g.name}>
              <span className="gift-emoji">{g.emoji}</span>
              <span>🪙 {g.coins}</span>
            </button>
          ))}
        </div>
      )}
      {giftError && (
        <p className="error">
          {giftError} {giftError.startsWith("Not enough") && <button onClick={onOpenWallet}>Buy coins</button>}
        </p>
      )}
    </div>
  );
}
