import { useRef, useState } from "react";
import AgoraRTC from "agora-rtc-sdk-ng";

const APP_ID = import.meta.env.VITE_AGORA_APP_ID;

// Ask our token server for a token for this room
async function getToken(channel, role) {
  const res = await fetch(`/api/token?channel=${encodeURIComponent(channel)}&role=${role}`);
  if (!res.ok) throw new Error("Token server not responding. Is server.mjs running?");
  const data = await res.json();
  return data.token;
}

export default function Live({ isGuest = false }) {
  const [channel, setChannel] = useState("test-room");
  const [status, setStatus] = useState("idle"); // idle | live | watching
  const [message, setMessage] = useState("");
  const videoRef = useRef(null);
  const clientRef = useRef(null);
  const tracksRef = useRef([]);

  // Creator: start a live stream
  async function goLive() {
    try {
      setMessage("Starting camera…");
      const client = AgoraRTC.createClient({ mode: "live", codec: "vp8" });
      clientRef.current = client;
      await client.setClientRole("host");
      const token = await getToken(channel, "host");
      await client.join(APP_ID, channel, token, null);

      const [mic, cam] = await AgoraRTC.createMicrophoneAndCameraTracks();
      tracksRef.current = [mic, cam];
      cam.play(videoRef.current);
      await client.publish([mic, cam]);

      setStatus("live");
      setMessage(`You are live in room “${channel}”`);
    } catch (err) {
      console.error(err);
      setMessage("Could not go live: " + err.message);
    }
  }

  // Viewer: watch a live stream
  async function watch() {
    try {
      setMessage("Joining…");
      const client = AgoraRTC.createClient({ mode: "live", codec: "vp8" });
      clientRef.current = client;
      await client.setClientRole("audience");

      client.on("user-published", async (user, mediaType) => {
        await client.subscribe(user, mediaType);
        if (mediaType === "video") user.videoTrack.play(videoRef.current);
        if (mediaType === "audio") user.audioTrack.play();
        setMessage(`Watching room “${channel}”`);
      });

      client.on("user-unpublished", () => {
        setMessage("The creator has ended the live.");
      });

      const token = await getToken(channel, "audience");
      await client.join(APP_ID, channel, token, null);
      setStatus("watching");
      setMessage("Waiting for the creator to go live…");
    } catch (err) {
      console.error(err);
      setMessage("Could not join: " + err.message);
    }
  }

  // Both: leave
  async function leave() {
    tracksRef.current.forEach((t) => t.close());
    tracksRef.current = [];
    if (clientRef.current) await clientRef.current.leave();
    clientRef.current = null;
    setStatus("idle");
    setMessage("");
  }

  return (
    <div className="live">
      <h1>Live app – test</h1>

      {status === "idle" ? (
        <div className="controls">
          <input
            value={channel}
            onChange={(e) => setChannel(e.target.value)}
            placeholder="Room name"
          />
          {!isGuest && <button onClick={goLive}>Go live</button>}
          <button onClick={watch}>Watch</button>
        </div>
      ) : (
        <div className="controls">
          <button onClick={leave}>
            {status === "live" ? "End live" : "Leave"}
          </button>
        </div>
      )}

      {isGuest && status === "idle" && (
        <p className="message">Guests can watch. Sign in with Google to go live.</p>
      )}
      <p className="message">{message}</p>
      <div ref={videoRef} className="video" />
    </div>
  );
}
