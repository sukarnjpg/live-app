import { useEffect, useState } from "react";
import { auth } from "./firebase";

async function api(path, body) {
  const idToken = await auth.currentUser.getIdToken();
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Something went wrong");
  return data;
}

const REASONS = {
  sexual: "Nudity / sexual content",
  violence: "Violence or self-harm",
  harassment: "Harassment or hate",
  scam: "Scam or spam",
  minor: "Person under 18",
  other: "Something else",
};

function Payments() {
  const [items, setItems] = useState([]);
  const [message, setMessage] = useState("Loading…");

  async function load() {
    try {
      const d = await api("/api/admin/topups");
      setItems(d.topups.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0)));
      setMessage(d.topups.length ? "" : "No pending payments.");
    } catch (err) {
      setMessage(err.message);
    }
  }
  useEffect(() => { load(); }, []);

  async function decide(utr, approve) {
    try {
      await api("/api/admin/topups/decide", { utr, approve });
      load();
    } catch (err) {
      setMessage(err.message);
    }
  }

  return (
    <>
      <p className="hint">Approve only after you see the same UTR and amount in your bank app.</p>
      <button onClick={load}>Refresh</button>
      {message && <p className="message">{message}</p>}
      {items.map((t) => (
        <div key={t.utr} className="earn">
          <p><b>₹{t.amount}</b> for 🪙 {t.coins} · {t.name} ({t.email})</p>
          <p>UTR: <b>{t.utr}</b> · Ref: {t.ref || "-"}</p>
          <p className="hint">{t.createdAt ? new Date(t.createdAt).toLocaleString() : ""}</p>
          <div className="chat">
            <button onClick={() => decide(t.utr, true)}>Approve</button>
            <button onClick={() => decide(t.utr, false)}>Reject</button>
          </div>
        </div>
      ))}
    </>
  );
}

function Reports() {
  const [items, setItems] = useState([]);
  const [message, setMessage] = useState("Loading…");

  async function load() {
    try {
      const d = await api("/api/admin/reports");
      setItems(d.reports);
      setMessage(d.reports.length ? "" : "No open reports.");
    } catch (err) {
      setMessage(err.message);
    }
  }
  useEffect(() => { load(); }, []);

  async function act(roomId, action) {
    const text = { ban: "Ban this account? They can no longer log in.", end: "End this live now?", dismiss: "Dismiss these reports?" }[action];
    if (!window.confirm(text)) return;
    try {
      await api("/api/admin/reports/resolve", { roomId, action });
      load();
    } catch (err) {
      setMessage(err.message);
    }
  }

  return (
    <>
      <button onClick={load}>Refresh</button>
      {message && <p className="message">{message}</p>}
      {items.map((g) => (
        <div key={g.roomId} className="earn">
          <p>
            <b>{g.creatorName}</b> · {g.count} report{g.count > 1 ? "s" : ""}{" "}
            {g.live && <span className="badge-inline">LIVE NOW</span>}
          </p>
          <p>{Object.entries(g.reasons).map(([r, n]) => `${REASONS[r] || r} ×${n}`).join(", ")}</p>
          {g.notes.map((n, i) => <p key={i} className="hint">“{n}”</p>)}
          <div className="chat">
            {g.live && <button onClick={() => act(g.roomId, "end")}>End live</button>}
            <button onClick={() => act(g.roomId, "ban")}>Ban</button>
            <button onClick={() => act(g.roomId, "dismiss")}>Dismiss</button>
          </div>
        </div>
      ))}
    </>
  );
}

function Lives() {
  const [items, setItems] = useState([]);
  const [message, setMessage] = useState("Loading…");

  async function load() {
    try {
      const d = await api("/api/admin/lives");
      setItems(d.lives);
      setMessage(d.lives.length ? "" : "No one is live.");
    } catch (err) {
      setMessage(err.message);
    }
  }
  useEffect(() => { load(); }, []);

  async function end(roomId) {
    if (!window.confirm("End this live now?")) return;
    try {
      await api("/api/admin/live/end", { roomId });
      load();
    } catch (err) {
      setMessage(err.message);
    }
  }
  async function ban(roomId) {
    if (!window.confirm("Ban this account? They can no longer log in.")) return;
    try {
      await api("/api/admin/ban", { uid: roomId, ban: true });
      load();
    } catch (err) {
      setMessage(err.message);
    }
  }

  return (
    <>
      <button onClick={load}>Refresh</button>
      {message && <p className="message">{message}</p>}
      {items.map((l) => (
        <div key={l.roomId} className="earn">
          <p><b>{l.name}</b> {l.premium && `· 💎 ${l.price}`}</p>
          <p className="hint">👁 {l.viewers || 0} watching{l.startedAt ? " · started " + new Date(l.startedAt).toLocaleTimeString() : ""}</p>
          <div className="chat">
            <button onClick={() => end(l.roomId)}>End live</button>
            <button onClick={() => ban(l.roomId)}>Ban</button>
          </div>
        </div>
      ))}
    </>
  );
}

function Galleries() {
  const [items, setItems] = useState([]);
  const [message, setMessage] = useState("Loading…");

  async function load() {
    try {
      const d = await api("/api/admin/galleries");
      setItems(d.galleries);
      setMessage(d.galleries.length ? "" : "No galleries yet.");
    } catch (err) {
      setMessage(err.message);
    }
  }
  useEffect(() => { load(); }, []);

  async function remove(id) {
    if (!window.confirm("Delete this gallery for everyone?")) return;
    try {
      await api("/api/gallery/delete", { galleryId: id });
      load();
    } catch (err) {
      setMessage(err.message);
    }
  }
  async function ban(uid) {
    if (!window.confirm("Ban this account? They can no longer log in.")) return;
    try {
      await api("/api/admin/ban", { uid, ban: true });
      load();
    } catch (err) {
      setMessage(err.message);
    }
  }

  return (
    <>
      <button onClick={load}>Refresh</button>
      {message && <p className="message">{message}</p>}
      {items.map((g) => (
        <div key={g.id} className="earn">
          <p><b>{g.title}</b> · {g.ownerName}</p>
          <p className="hint">{g.price > 0 ? `🔒 ${g.price} coins` : "Free"} · 📷 {g.photoCount} · {g.unlocks} unlocks</p>
          <div className="chat">
            <button onClick={() => remove(g.id)}>Delete gallery</button>
            <button onClick={() => ban(g.owner)}>Ban owner</button>
          </div>
        </div>
      ))}
    </>
  );
}

// Admin page with tabs
export default function Admin({ onClose }) {
  const [tab, setTab] = useState("reports");
  return (
    <div className="live">
      <div className="room-bar">
        <h2>Admin</h2>
        <button onClick={onClose}>Back</button>
      </div>
      <div className="tabs" role="tablist">
        {[["reports", "Reports"], ["lives", "Live now"], ["galleries", "Galleries"], ["payments", "Payments"]].map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      {tab === "reports" && <Reports />}
      {tab === "lives" && <Lives />}
      {tab === "galleries" && <Galleries />}
      {tab === "payments" && <Payments />}
    </div>
  );
}
