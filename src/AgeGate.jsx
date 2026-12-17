import { useState } from "react";
import { doc, updateDoc, serverTimestamp } from "firebase/firestore";
import { db } from "./firebase";

// Shown once to every new account before they can use the app
export default function AgeGate({ uid, onDecline }) {
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function confirm() {
    setBusy(true);
    setError("");
    try {
      await updateDoc(doc(db, "users", uid), {
        ageConfirmed: true,
        ageConfirmedAt: serverTimestamp(),
      });
    } catch (err) {
      setError("Could not save. Please try again. " + err.message);
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <h1>Confirm your age</h1>
      <p>Noxiva Live is for adults only.</p>

      <div className="rules">
        <b>Community rules</b>
        <ul>
          <li>No nudity or sexual content</li>
          <li>No violence, threats or self-harm</li>
          <li>No harassment, hate or bullying</li>
          <li>No scams, spam or fake giveaways</li>
          <li>Never show or invite anyone under 18</li>
        </ul>
        <p className="hint">We remove accounts that break these rules.</p>
      </div>

      <label className="agree">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
        I am 18 or older and I will follow these rules.
      </label>

      <button disabled={!agreed || busy} onClick={confirm}>
        {busy ? "Saving…" : "Continue"}
      </button>
      <button className="link" onClick={onDecline}>I’m under 18 (log out)</button>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
