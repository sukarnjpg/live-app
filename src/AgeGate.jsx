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
      <h1>Before you start</h1>
      <p>Live video is for adults. Please confirm to continue.</p>

      <div className="rules">
        <b>Community rules</b>
        <ul>
          <li>No nudity or sexual content</li>
          <li>No violence, threats or self-harm</li>
          <li>No harassment, hate or bullying</li>
          <li>No scams, spam or fake giveaways</li>
          <li>Never show or invite anyone under 18</li>
        </ul>
        <p className="hint">Accounts that break these rules are removed.</p>
      </div>

      <label className="agree">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
        I am 18 years or older and I agree to follow the community rules.
      </label>

      <button disabled={!agreed || busy} onClick={confirm}>
        {busy ? "Saving…" : "Continue"}
      </button>
      <button className="link" onClick={onDecline}>I’m under 18 / Log out</button>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
