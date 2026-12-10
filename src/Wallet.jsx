import { useEffect, useState } from "react";
import { doc, updateDoc } from "firebase/firestore";
import { auth, db } from "./firebase";
import { COUNTRIES, flag } from "./countries";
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

export default function Wallet({ coins, earnings = 0, earningsPaise = 0, country, uid, isGuest, onClose }) {
  const [packs, setPacks] = useState({});
  const [testMode, setTestMode] = useState(false);
  const [upi, setUpi] = useState(null);
  const [upiPack, setUpiPack] = useState(null); // pack id being paid by UPI
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [payout, setPayout] = useState({ minPaise: 0 });
  const [upiId, setUpiId] = useState("");
  const [payoutMsg, setPayoutMsg] = useState("");

  useEffect(() => {
    fetch("/api/payouts/info").then((r) => r.json()).then(setPayout).catch(() => {});
  }, []);

  async function withdraw() {
    setPayoutMsg("");
    try {
      const r = await api("/api/payouts/request", { upiId });
      setPayoutMsg(`Withdrawal of ₹${(r.amountPaise / 100).toFixed(2)} requested. You'll be paid to ${upiId} soon.`);
    } catch (err) {
      setPayoutMsg(err.message);
    }
  }

  useEffect(() => {
    fetch("/api/coins/packs")
      .then((r) => r.json())
      .then((d) => {
        setPacks(d.packs || {});
        setTestMode(!!d.testPurchases);
        setUpi(d.upi);
      })
      .catch(() => setMessage("Could not load coin packs. Is server.mjs running?"));
  }, []);

  async function buy(packId) {
    setBusy(packId);
    setMessage("");
    try {
      if (testMode) {
        const r = await api("/api/coins/test-buy", { pack: packId });
        setMessage(`Test mode: added ${r.added} coins (no payment).`);
        setBusy("");
        return;
      }
      if (upi) {
        setUpiPack(packId); // show the QR screen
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
        name: "Live app",
        description: `${order.coins} coins`,
        prefill: { name: user.displayName || "", email: user.email || "" },
        theme: { color: "#6a1b9a" },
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

  return (
    <div className="live">
      <div className="room-bar">
        <h2>Wallet</h2>
        <button onClick={onClose}>Back</button>
      </div>

      <p className="balance">🪙 {coins} coins</p>

      <label className="country-pick">
        Your country:{" "}
        <select
          value={country || ""}
          onChange={(e) => updateDoc(doc(db, "users", uid), { country: e.target.value })}
        >
          {COUNTRIES.map((c) => (
            <option key={c.code} value={c.code}>{flag(c.code)} {c.name}</option>
          ))}
        </select>
      </label>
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

      {upiPack ? (
        <UpiPay
          upi={upi}
          packId={upiPack}
          pack={packs[upiPack]}
          onCancel={() => setUpiPack(null)}
          onSubmit={async (body) => {
            await api("/api/topups/submit", body);
            setUpiPack(null);
            setMessage("Payment submitted. Coins will be added after we verify it, usually within a few hours.");
          }}
        />
      ) : isGuest ? (
        <p className="message">Sign in with Google to buy coins, so they stay safe in your account.</p>
      ) : upi && !testMode && country !== "IN" ? (
        <p className="message">Buying coins is currently available only in India.</p>
      ) : (
        <>
        {testMode && <p className="hint">Developer test mode: coins are free.</p>}
        <div className="packs">
          {Object.entries(packs).map(([id, p]) => (
            <button key={id} className="pack" disabled={!!busy} onClick={() => buy(id)}>
              <span className="pack-coins">🪙 {p.coins}</span>
              <span>₹{p.price}</span>
              {busy === id && <span className="hint">Opening…</span>}
            </button>
          ))}
        </div>
        </>
      )}
      {message && <p className="message">{message}</p>}
    </div>
  );
}
