import { useEffect, useState } from "react";
import { collection, query, where, limit, onSnapshot } from "firebase/firestore";
import { auth, db } from "./firebase";
import UpiPay from "./UpiPay";

// Loads Razorpay's checkout script once
function loadRazorpay() {
  return new Promise((resolve) => {
    if (window.Razorpay) return resolve(true);
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

async function api(path, body) {
  const idToken = await auth.currentUser.getIdToken();
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Something went wrong");
  return data;
}

const HISTORY_LABELS = {
  purchase: "Bought coins",
  premium_entry: "Premium live entry",
  gift_sent: "Gift sent",
  premium_earning: "Premium viewer",
  gift_received: "Gift received",
  gallery_entry: "Gallery unlocked",
  gallery_earning: "Gallery sale",
};

function when(ts) {
  const ms = ts?.toMillis?.();
  return ms ? new Date(ms).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "";
}

export default function Wallet({ coins, earnings = 0, earningsPaise = 0, country, uid, isGuest, onClose }) {
  const [packs, setPacks] = useState({});
  const [testMode, setTestMode] = useState(false);
  const [upi, setUpi] = useState(null);
  const [upiPack, setUpiPack] = useState(null);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [history, setHistory] = useState([]);
  const [pending, setPending] = useState([]);
  const [payout, setPayout] = useState({ minPaise: 0 });
  const [upiId, setUpiId] = useState("");
  const [payoutMsg, setPayoutMsg] = useState("");

  useEffect(() => {
    fetch("/api/coins/packs")
      .then((r) => r.json())
      .then((d) => {
        setPacks(d.packs || {});
        setTestMode(!!d.testPurchases);
        setUpi(d.upi);
      })
      .catch(() => setMessage("Could not load coin packs. Is server.mjs running?"));
    fetch("/api/payouts/info").then((r) => r.json()).then(setPayout).catch(() => {});
  }, []);

  // Your recent coin history and UPI payments still being checked
  useEffect(() => {
    if (!uid) return;
    const stopHistory = onSnapshot(
      query(collection(db, "transactions"), where("uid", "==", uid), limit(30)),
      (snap) => {
        const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        items.sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
        setHistory(items.slice(0, 10));
      },
      () => {}
    );
    const stopPending = onSnapshot(
      query(collection(db, "topups"), where("uid", "==", uid), where("status", "==", "pending")),
      (snap) => setPending(snap.docs.map((d) => ({ utr: d.id, ...d.data() }))),
      () => {}
    );
    return () => { stopHistory(); stopPending(); };
  }, [uid]);

  // Cheapest price per coin gets the "Best value" tag
  const entries = Object.entries(packs);
  const best = entries.reduce((b, [id, p]) => (!b || p.price / p.coins < b.rate ? { id, rate: p.price / p.coins } : b), null);

  async function buy(packId) {
    setBusy(packId);
    setMessage("");
    try {
      if (testMode) {
        const r = await api("/api/coins/test-buy", { pack: packId });
        setMessage(`Test mode: added ${r.added} coins.`);
        setBusy("");
        return;
      }
      if (upi) {
        setUpiPack(packId);
        setBusy("");
        return;
      }
      const ok = await loadRazorpay();
      if (!ok) throw new Error("Could not load the payment window. Check your internet.");
      const order = await api("/api/coins/order", { pack: packId });
      const user = auth.currentUser;
      const checkout = new window.Razorpay({
        key: order.keyId,
        order_id: order.orderId,
        amount: order.amount,
        currency: "INR",
        name: "Noxiva Live",
        description: `${order.coins} coins`,
        prefill: { name: user.displayName || "", email: user.email || "" },
        theme: { color: "#e6cb8f" },
        handler: async (response) => {
          try {
            const result = await api("/api/coins/verify", response);
            setMessage(result.added ? `Payment successful. Added ${result.added} coins.` : "Coins already added.");
          } catch (err) {
            setMessage("Payment received but not verified yet: " + err.message);
          } finally {
            setBusy("");
          }
        },
        modal: { ondismiss: () => setBusy("") },
      });
      checkout.on("payment.failed", (resp) => {
        setMessage("Payment failed: " + (resp.error?.description || "please try again"));
        setBusy("");
      });
      checkout.open();
    } catch (err) {
      setMessage(err.message);
      setBusy("");
    }
  }

  async function withdraw() {
    setPayoutMsg("");
    try {
      const r = await api("/api/payouts/request", { upiId });
      setPayoutMsg(`Withdrawal of ₹${(r.amountPaise / 100).toFixed(2)} requested. You’ll be paid to ${upiId} soon.`);
    } catch (err) {
      setPayoutMsg(err.message);
    }
  }

  const canBuy = !isGuest && !(upi && !testMode && country !== "IN");

  return (
    <div className="live store">
      <div className="room-bar">
        <h2>Coin store</h2>
        <button onClick={onClose}>Back</button>
      </div>

      <div className="store-balance">
        <span className="hint">Your coins</span>
        <span className="balance">🪙 {coins.toLocaleString("en-IN")}</span>
        <span className="hint">Coins pay for premium lives, locked galleries and gifts.</span>
      </div>

      {pending.map((t) => (
        <p key={t.utr} className="pending">
          ₹{t.amount} for 🪙 {t.coins} is being checked. Coins arrive once it’s verified.
        </p>
      ))}

      {upiPack ? (
        <UpiPay
          upi={upi}
          packId={upiPack}
          pack={packs[upiPack]}
          onCancel={() => setUpiPack(null)}
          onSubmit={async (body) => {
            await api("/api/topups/submit", body);
            setUpiPack(null);
            setMessage("Payment submitted. Coins will be added after it’s verified, usually within a few hours.");
          }}
        />
      ) : isGuest ? (
        <p className="message">Sign in with Google to buy coins, so they stay safe in your account.</p>
      ) : !canBuy ? (
        <p className="message">Buying coins is currently available only in India.</p>
      ) : (
        <>
          {testMode && <p className="hint">Developer test mode: coins are free.</p>}
          <div className="packs">
            {entries.map(([id, p]) => {
              const tag = p.tag || (best?.id === id && entries.length > 1 ? "Best value" : "");
              return (
                <button key={id} className={"pack" + (tag ? " tagged" : "")} disabled={!!busy} onClick={() => buy(id)}>
                  {tag && <span className="pack-tag">{tag}</span>}
                  <span className="pack-icon" aria-hidden="true">🪙</span>
                  <span className="pack-coins">{p.coins.toLocaleString("en-IN")}</span>
                  <span className="pack-price">{busy === id ? "Opening…" : `₹${p.price}`}</span>
                  <span className="hint">₹{(p.price / p.coins).toFixed(2)} per coin</span>
                </button>
              );
            })}
          </div>
          <p className="hint">Paid with UPI. Coins can’t be exchanged back for money.</p>
        </>
      )}
      {message && <p className="message">{message}</p>}

      {earnings > 0 && (
        <div className="earn">
          <h3>Creator earnings</h3>
          <p>Coins received in your lives: 🪙 {earnings}</p>
          <p className="balance">₹{(earningsPaise / 100).toFixed(2)} <span className="hint">available</span></p>
          {earningsPaise >= payout.minPaise && payout.minPaise > 0 ? (
            <div className="chat">
              <input value={upiId} onChange={(e) => setUpiId(e.target.value)} placeholder="Your UPI ID" />
              <button onClick={withdraw}>Withdraw</button>
            </div>
          ) : (
            <p className="hint">You can withdraw once you reach ₹{(payout.minPaise / 100).toFixed(0)}.</p>
          )}
          {payoutMsg && <p className="message">{payoutMsg}</p>}
        </div>
      )}

      {history.length > 0 && (
        <div className="history">
          <h3>Recent activity</h3>
          <ul>
            {history.map((t) => (
              <li key={t.id}>
                <span>
                  {HISTORY_LABELS[t.type] || t.type}
                  <span className="hint"> {when(t.createdAt)}</span>
                </span>
                <b className={t.coins < 0 ? "minus" : "plus"}>
                  {t.coins > 0 ? "+" : ""}{t.coins}
                </b>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
