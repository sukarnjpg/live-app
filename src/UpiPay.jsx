import { useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";

// Shows a UPI QR for one coin pack, then collects the UTR after payment
export default function UpiPay({ upi, packId, pack, onSubmit, onCancel }) {
  const [qr, setQr] = useState("");
  const [utr, setUtr] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Short reference so you can match the payment in your bank app
  const ref = useMemo(() => "LA" + Math.random().toString(36).slice(2, 8).toUpperCase(), []);

  const link =
    `upi://pay?pa=${encodeURIComponent(upi.id)}&pn=${encodeURIComponent(upi.name)}` +
    `&am=${pack.price}&cu=INR&tn=${encodeURIComponent(`${pack.coins} coins ${ref}`)}`;

  useEffect(() => {
    QRCode.toDataURL(link, { width: 240, margin: 1 }).then(setQr).catch(() => setError("Could not make QR"));
  }, [link]);

  async function submit() {
    setBusy(true);
    setError("");
    try {
      await onSubmit({ pack: packId, utr, ref });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <div className="upi">
      <h3>Pay ₹{pack.price} for 🪙 {pack.coins}</h3>
      {qr && <img src={qr} alt="UPI QR code" width="240" height="240" />}
      <p className="hint">Scan with any UPI app (GPay, PhonePe, Paytm, BHIM)</p>
      <a className="upi-btn" href={link}>Open UPI app</a>
      <p className="hint">Paying to {upi.name} ({upi.id}). Reference: <b>{ref}</b></p>

      <p>After paying, enter the 12-digit <b>UTR / UPI reference number</b> from your UPI app:</p>
      <div className="chat">
        <input
          value={utr}
          onChange={(e) => setUtr(e.target.value)}
          inputMode="numeric"
          maxLength={14}
          placeholder="e.g. 412345678901"
        />
        <button disabled={busy} onClick={submit}>Submit</button>
      </div>
      {error && <p className="error">{error}</p>}
      <button className="linkish" onClick={onCancel}>Cancel</button>
    </div>
  );
}
