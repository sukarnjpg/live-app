import { useEffect, useRef, useState } from "react";
import AgoraRTC from "agora-rtc-sdk-ng";
import {
  doc, setDoc, updateDoc, deleteDoc, serverTimestamp,
  collection, query, orderBy, limit, onSnapshot,
} from "firebase/firestore";
import { auth, db } from "./firebase";
import GiftAnimations from "./GiftAnimations";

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
export default function LiveRoom({ mode, roomId, host, uid, isGuest, coins, onExit, onOpenWallet }) {
  const videoRef = useRef(null);
  const [message, setMessage] = useState("Connecting…");
  const [needsUnlock, setNeedsUnlock] = useState(false);
  const [unlockError, setUnlockError] = useState("");
  const [attempt, setAttempt] = useState(0); // bump to retry after unlocking
  const [gifts, setGifts] = useState({});
  const [feed, setFeed] = useState([]);
  const [giftError, setGiftError] = useState("");
  const [giftCooldown, setGiftCooldown] = useState(false);
  const [chatHidden, setChatHidden] = useState(() => localStorage.getItem("chatHidden") === "1");
  const [ended, setEnded] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [reason, setReason] = useState("");
  const [reportNote, setReportNote] = useState("");
  const [reportMsg, setReportMsg] = useState("");
  const [livePremium, setLivePremium] = useState(!!host.premium);
  const [livePrice, setLivePrice] = useState(host.price || 0);
  const [wantPremium, setWantPremium] = useState(!!host.premium);
  const [wantPrice, setWantPrice] = useState(host.price || 20);
  const [hostMsg, setHostMsg] = useState("");
  const [followers, setFollowers] = useState(host.followers || 0);
  const [viewers, setViewers] = useState(0);
  const [joined, setJoined] = useState(false); // viewer is really in the live (not on the unlock screen)
  const [isFollowing, setIsFollowing] = useState(false);
  const [chatText, setChatText] = useState("");
  const [chatError, setChatError] = useState("");
  const [joinedAt] = useState(() => Date.now());

  // Watches the live's record: ended? switched between free and premium? new price?
  useEffect(() => {
    let seen = false;
    let lastSession; // null = free, otherwise the premium session
    return onSnapshot(doc(db, "lives", roomId), (snap) => {
      if (!snap.exists()) {
        if (seen) setEnded(true);
        return;
      }
      const d = snap.data();
      setLivePremium(!!d.premium);
      setLivePrice(d.price || 0);
      setFollowers(d.followers || 0);
      setViewers(d.viewers || 0);
      const session = d.premium ? (d.premiumSession ?? "start") : null;
      // A viewer is watching and the live just turned premium (or free): re-check access
      if (seen && mode === "viewer" && session !== lastSession) setAttempt((a) => a + 1);
      seen = true;
      lastSession = session;
    }, () => {});
  }, [roomId, mode]);

  // Tell the server every 25 seconds that I'm watching, so the viewer count is right
  useEffect(() => {
    if (mode !== "viewer" || !joined || ended) return;
    const body = JSON.stringify({ roomId });
    const ping = () => api("/api/live/ping", { method: "POST", body }).catch(() => {});
    ping();
    const t = setInterval(ping, 25000);
    return () => {
      clearInterval(t);
      api("/api/live/leave", { method: "POST", body, keepalive: true }).catch(() => {});
    };
  }, [mode, joined, ended, roomId]);

  // Am I following this creator?
  useEffect(() => {
    if (mode !== "viewer" || isGuest || !uid) return;
    return onSnapshot(doc(db, "users", uid, "following", roomId), (snap) => setIsFollowing(snap.exists()), () => {});
  }, [mode, isGuest, uid, roomId]);

  async function toggleFollow() {
    if (isGuest) {
      setMessage("Sign in with Google to follow creators.");
      return;
    }
    const { status, data } = await api("/api/follow", {
      method: "POST",
      body: JSON.stringify({ creatorId: roomId, follow: !isFollowing }),
    });
    if (status === 200) setFollowers(data.followers);
    else setMessage(data.error || "Could not update follow.");
  }

  async function applyPremium() {
    setHostMsg("");
    const price = Math.floor(Number(wantPrice));
    if (wantPremium && !livePremium) {
      const ok = window.confirm(
        `Everyone watching will need to pay ${price} coins to keep watching. Switch to premium?`
      );
      if (!ok) return;
    }
    const { status, data } = await api("/api/live/premium", {
      method: "POST",
      body: JSON.stringify({ premium: wantPremium, price }),
    });
    setHostMsg(
      status === 200
        ? wantPremium ? "Premium is on." : "Your live is free again."
        : data.error || "Could not change this."
    );
  }

  const exitRef = useRef(onExit);
  exitRef.current = onExit;
  useEffect(() => {
    if (!ended) return;
    setMessage(mode === "host" ? "A moderator ended your live." : "This live has ended.");
    if (mode === "host") {
      const t = setTimeout(() => exitRef.current(), 3000);
      return () => clearTimeout(t);
    }
  }, [ended, mode]);

  async function submitReport() {
    setReportMsg("");
    if (!reason) return setReportMsg("Please choose a reason.");
    const { status, data } = await api("/api/report", {
      method: "POST",
      body: JSON.stringify({ roomId, reason, note: reportNote }),
    });
    if (status === 200) {
      setReportMsg("Thank you. Our team will review this.");
      setTimeout(() => setShowReport(false), 1800);
    } else {
      setReportMsg(data.error || "Could not send the report.");
    }
  }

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

  function toggleChat() {
    const next = !chatHidden;
    setChatHidden(next);
    try { localStorage.setItem("chatHidden", next ? "1" : "0"); } catch { /* ignore */ }
  }

  async function sendGift(giftId) {
    if (giftCooldown) return;
    setGiftCooldown(true);
    setTimeout(() => setGiftCooldown(false), 800);
    setGiftError("");
    const { status, data } = await api("/api/live/gift", {
      method: "POST",
      body: JSON.stringify({ roomId, gift: giftId }),
    });
    if (status !== 200) setGiftError(data.error || "Could not send gift.");
  }

  useEffect(() => {
    setJoined(false);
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
        client.on("token-privilege-will-expire", async () => {
          try { await client.renewToken(await getToken(roomId, "host")); } catch (err) { console.error(err); }
        });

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
        // Tokens are short; renew before they expire. If the live turned premium
        // and this viewer hasn't paid, renewal is refused and we show the unlock screen.
        client.on("token-privilege-will-expire", async () => {
          try {
            await client.renewToken(await getToken(roomId, "audience"));
          } catch (err) {
            if (err.premium) setAttempt((a) => a + 1);
          }
        });
        client.on("token-privilege-did-expire", () => setAttempt((a) => a + 1));
        await client.join(APP_ID, roomId, token, null);
        setJoined(true);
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
        if (client) client.leave().catch(() => {});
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
    <div className={"live room" + (chatHidden ? " chat-off" : "")}>
      <div className="room-bar">
        <span className="room-name">
          {mode === "host" ? "Your live" : host.name}
          <span className="room-sub" aria-label={`${viewers} watching`}> · 👁 {viewers}</span>
          {followers > 0 && <span className="room-sub"> · 👥 {followers}</span>}
        </span>
        <div className="bar-actions">
          <button
            className="chat-toggle"
            aria-pressed={chatHidden}
            aria-label={chatHidden ? "Show chat" : "Hide chat"}
            onClick={toggleChat}
          >
            {chatHidden ? "💬 Show" : "💬 Hide"}
          </button>
          {mode === "viewer" && (
            <button className={isFollowing ? "following" : "follow"} onClick={toggleFollow}>
              {isFollowing ? "✓ Following" : "+ Follow"}
            </button>
          )}
          {mode === "viewer" && (
            <button onClick={() => { setShowReport(true); setReportMsg(""); }} aria-label="Report this live">⚑ Report</button>
          )}
          <button onClick={onExit}>{mode === "host" ? "End live" : "Leave"}</button>
        </div>
      </div>

      {showReport && (
        <div className="sheet" role="dialog" aria-label="Report this live">
          <h3>Report this live</h3>
          {[
            ["sexual", "Nudity or sexual content"],
            ["violence", "Violence or self-harm"],
            ["harassment", "Harassment or hate"],
            ["scam", "Scam or spam"],
            ["minor", "Someone under 18"],
            ["other", "Something else"],
          ].map(([value, label]) => (
            <label key={value} className="opt">
              <input type="radio" name="reason" checked={reason === value} onChange={() => setReason(value)} />
              {label}
            </label>
          ))}
          <input
            value={reportNote}
            maxLength={300}
            placeholder="Add details (optional)"
            onChange={(e) => setReportNote(e.target.value)}
          />
          <div className="chat">
            <button onClick={submitReport}>Send report</button>
            <button onClick={() => setShowReport(false)}>Cancel</button>
          </div>
          {reportMsg && <p className="message">{reportMsg}</p>}
        </div>
      )}

      {needsUnlock ? (
        <div className="unlock">
          <h3>💎 Premium live</h3>
          <p>Enter for {livePrice} coins. You have {coins}.</p>
          {coins >= livePrice ? (
            <button onClick={unlock}>Enter for {livePrice} coins</button>
          ) : (
            <button onClick={onOpenWallet}>Buy coins</button>
          )}
          {unlockError && <p className="error">{unlockError}</p>}
        </div>
      ) : (
        <div className="stage">
          <div ref={videoRef} className="video" />
          <GiftAnimations roomId={roomId} uid={uid} showJoins={!chatHidden && (mode === "host" || viewers <= 25)} />
          {feed.length > 0 && !chatHidden && (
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

      {mode === "host" && !ended && (
        <div className="host-tools">
          <span className={livePremium ? "state premium" : "state"}>
            {livePremium ? `💎 Premium · ${livePrice} coins` : "Free live"}
          </span>
          <label>
            <input type="checkbox" checked={wantPremium} onChange={(e) => setWantPremium(e.target.checked)} />
            Premium
          </label>
          {wantPremium && (
            <input
              type="number" min="1" max="10000" value={wantPrice}
              onChange={(e) => setWantPrice(e.target.value)} aria-label="Entry price in coins"
            />
          )}
          <button
            onClick={applyPremium}
            disabled={wantPremium === livePremium && (!wantPremium || Number(wantPrice) === livePrice)}
          >
            Apply
          </button>
          {hostMsg && <span className="hint">{hostMsg}</span>}
        </div>
      )}

      {!needsUnlock && !chatHidden && (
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
            <button
              key={id}
              className={"gift" + (coins < g.coins ? " poor" : "")}
              disabled={giftCooldown}
              onClick={() => sendGift(id)}
              title={`${g.name} (${g.coins} coins)`}
            >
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
