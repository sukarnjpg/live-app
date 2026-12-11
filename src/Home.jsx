import { useEffect, useState } from "react";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { db } from "./firebase";
import { COUNTRIES, countryName, flag } from "./countries";

const STALE_AFTER = 90 * 1000; // hide lives with no signal for 90s

export default function Home({ isGuest, myCountry, onGoLive, onWatch }) {
  const [lives, setLives] = useState([]);
  const [filter, setFilter] = useState(null); // null = not chosen yet → use my country
  const [now, setNow] = useState(Date.now());
  const [premium, setPremium] = useState(false);
  const [price, setPrice] = useState(20);

  const country = filter ?? myCountry ?? "ALL";

  // Live list from Firestore (only the chosen country), updates instantly
  useEffect(() => {
    const ref = collection(db, "lives");
    const q = country === "ALL" ? ref : query(ref, where("country", "==", country));
    return onSnapshot(q, (snap) => {
      setLives(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    });
  }, [country]);

  // Re-check every 15s so stale lives drop off
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(t);
  }, []);

  const active = lives.filter((l) => {
    const seen = l.lastSeen?.toMillis?.() ?? now;
    return now - seen < STALE_AFTER;
  });

  return (
    <div className="live">
      <div className="room-bar">
        <h2>Live now</h2>
        {isGuest ? (
          <span className="hint">Sign in with Google to go live</span>
        ) : (
          <div className="golive">
            <label>
              <input type="checkbox" checked={premium} onChange={(e) => setPremium(e.target.checked)} />
              Premium
            </label>
            {premium && (
              <input
                type="number"
                min="1"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                aria-label="Entry price in coins"
              />
            )}
            <button
              onClick={() => {
                const p = Math.max(1, Math.floor(Number(price) || 1));
                onGoLive({ premium, price: premium ? p : 0 });
              }}
            >
              Go live
            </button>
          </div>
        )}
      </div>

      <div className="filter">
        <select value={country} onChange={(e) => setFilter(e.target.value)} aria-label="Country">
          <option value="ALL">🌐 All countries</option>
          {COUNTRIES.map((c) => (
            <option key={c.code} value={c.code}>{flag(c.code)} {c.name}</option>
          ))}
        </select>
      </div>

      {active.length === 0 && country !== "ALL" ? (
        <p className="message">
          No one is live in {countryName(country)} right now.{" "}
          <button className="linkish" onClick={() => setFilter("ALL")}>See all countries</button>
        </p>
      ) : active.length === 0 ? (
        <p className="message">
          No one is live right now.{!isGuest && " Tap Go live to start the first stream."}
        </p>
      ) : (
        <div className="grid">
          {active.map((l) => (
            <button key={l.id} className="card" onClick={() => onWatch(l)}>
              {l.thumb || l.photo ? (
                <img src={l.thumb || l.photo} alt="" />
              ) : (
                <div className="avatar">{l.name?.[0]}</div>
              )}
              <span className="badge">LIVE</span>
              {l.premium && <span className="badge premium">💎 {l.price}</span>}
              <span className="card-name">{flag(l.country)} {l.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
