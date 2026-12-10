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

// Admin page: check each payment in your bank app, then approve or reject
export default function Admin({ onClose }) {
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
    <div className="live">
      <div className="room-bar">
        <h2>Pending UPI payments</h2>
        <button onClick={onClose}>Back</button>
      </div>
      <p className="hint">
        Approve only after you see a payment with the same UTR and amount in your bank app.
      </p>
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
    </div>
  );
}
