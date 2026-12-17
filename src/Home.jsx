import { useEffect, useState } from "react";
import { collection, onSnapshot } from "firebase/firestore";
import { auth, db } from "./firebase";
import { COUNTRIES, countryName, flag } from "./countries";
import Galleries from "./Galleries";

const STALE_AFTER = 90 * 1000; // hide lives with no signal for 90s

async function unfollow(creatorId) {
  const idToken = await auth.currentUser.getIdToken();
  await fetch("/api/follow", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ creatorId, follow: false }),
  });
}

function Skeletons() {
  return (
    <div className="grid" aria-hidden="true">
      {Array.from({ length: 6 }, (_, i) => <div key={i} className="card sk" />)}
    </div>
  );
}

function LiveCard({ l, onWatch, i = 0 }) {
  return (
    <button className="card" style={{ "--i": i }} onClick={() => onWatch(l)}>
      {l.thumb || l.photo ? <img src={l.thumb || l.photo} alt="" /> : <div className="avatar">{l.name?.[0]}</div>}
      <span className="badge">LIVE</span>
      {l.premium && <span className="badge premium">💎 {l.price}</span>}
      <span className="card-name">
        {flag(l.country)} {l.name}
        {(l.viewers > 0 || l.followers > 0) && (
          <span className="card-sub">
            {l.viewers > 0 && `👁 ${l.viewers}`}
            {l.viewers > 0 && l.followers > 0 && " · "}
            {l.followers > 0 && `👥 ${l.followers}`}
          </span>
        )}
      </span>
    </button>
  );
}

export default function Home({ uid, isGuest, myCountry, onGoLive, onWatch, onOpenGallery }) {
  const [lives, setLives] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [following, setFollowing] = useState([]);
  const [tab, setTabState] = useState(() => sessionStorage.getItem("homeTab") || "all"); // all | following | premium | galleries
  const setTab = (t) => {
    setTabState(t);
    try { sessionStorage.setItem("homeTab", t); } catch { /* ignore */ }
  };
  const [filter, setFilter] = useState(null); // null = not chosen yet → use my country
  const [now, setNow] = useState(Date.now());
  const [premium, setPremium] = useState(false);
  const [price, setPrice] = useState(20);

  const country = filter ?? myCountry ?? "ALL";

  // Everyone who is live, updates instantly
  useEffect(() => {
    return onSnapshot(collection(db, "lives"), (snap) => {
      setLives(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      setLoaded(true);
    });
  }, []);

  // The creators I follow
  useEffect(() => {
    if (isGuest || !uid) return setFollowing([]);
    return onSnapshot(
      collection(db, "users", uid, "following"),
      (snap) => setFollowing(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      () => {}
    );
  }, [uid, isGuest]);

  // Re-check every 15s so stale lives drop off
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(t);
  }, []);

  const active = lives.filter((l) => now - (l.lastSeen?.toMillis?.() ?? now) < STALE_AFTER);
  const inCountry = (l) => country === "ALL" || l.country === country;

  const allList = active.filter(inCountry);
  const premiumList = active
    .filter((l) => l.premium && inCountry(l))
    .sort((a, b) => (b.followers || 0) - (a.followers || 0));
  const followedIds = new Set(following.map((f) => f.id));
  const followingLive = active.filter((l) => followedIds.has(l.id));
  const liveIds = new Set(active.map((l) => l.id));
  const followingOffline = following.filter((f) => !liveIds.has(f.id));

  const showCountry = tab !== "following";

  return (
    <div className="live">
      <div className="room-bar">
        <h2>{{ premium: "Premium lives", following: "Following", galleries: "Galleries" }[tab] || "Live now"}</h2>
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

      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "all"} className={tab === "all" ? "on" : ""} onClick={() => setTab("all")}>
          All
        </button>
        <button role="tab" aria-selected={tab === "following"} className={tab === "following" ? "on" : ""} onClick={() => setTab("following")}>
          Following{followingLive.length > 0 && <span className="tab-count">{followingLive.length}</span>}
        </button>
        <button role="tab" aria-selected={tab === "premium"} className={tab === "premium" ? "on" : ""} onClick={() => setTab("premium")}>
          💎 Premium
        </button>
        <button role="tab" aria-selected={tab === "galleries"} className={tab === "galleries" ? "on" : ""} onClick={() => setTab("galleries")}>
          🖼 Galleries
        </button>
      </div>

      {showCountry && (
        <div className="filter">
          <select value={country} onChange={(e) => setFilter(e.target.value)} aria-label="Country">
            <option value="ALL">🌐 All countries</option>
            {COUNTRIES.map((c) => (
              <option key={c.code} value={c.code}>{flag(c.code)} {c.name}</option>
            ))}
          </select>
        </div>
      )}

      {!loaded && (tab === "all" || tab === "premium") && <Skeletons />}

      {loaded && tab === "all" &&
        (allList.length === 0 ? (
          <p className="message">
            {country !== "ALL" ? `No one is live in ${countryName(country)} right now. ` : "No one is live right now. "}
            {country !== "ALL" && <button className="linkish" onClick={() => setFilter("ALL")}>See all countries</button>}
            {country === "ALL" && !isGuest && "Tap Go live to start the first stream."}
          </p>
        ) : (
          <div className="grid">{allList.map((l, i) => <LiveCard key={l.id} i={i} l={l} onWatch={onWatch} />)}</div>
        ))}

      {tab === "galleries" && (
        <>
          <p className="hint">Photo sets from creators. Some are free, some cost coins to unlock.</p>
          <Galleries country={country} onOpen={onOpenGallery} onClearCountry={() => setFilter("ALL")} />
        </>
      )}

      {loaded && tab === "premium" && (
        <>
          <p className="hint">Entry costs coins. Creators earn from every entry and gift.</p>
          {premiumList.length === 0 ? (
            <p className="message">
              No premium lives {country !== "ALL" ? `in ${countryName(country)} ` : ""}right now.{" "}
              {country !== "ALL" && <button className="linkish" onClick={() => setFilter("ALL")}>See all countries</button>}
            </p>
          ) : (
            <div className="grid">{premiumList.map((l, i) => <LiveCard key={l.id} i={i} l={l} onWatch={onWatch} />)}</div>
          )}
        </>
      )}

      {tab === "following" &&
        (isGuest ? (
          <p className="message">Sign in with Google to follow creators and see when they go live.</p>
        ) : following.length === 0 ? (
          <p className="message">You aren’t following anyone yet. Open a live and tap “+ Follow”.</p>
        ) : (
          <>
            {followingLive.length === 0 ? (
              <p className="message">None of the creators you follow are live right now.</p>
            ) : (
              <div className="grid">{followingLive.map((l, i) => <LiveCard key={l.id} i={i} l={l} onWatch={onWatch} />)}</div>
            )}
            {followingOffline.length > 0 && (
              <div className="offline">
                <h3>Not live</h3>
                <ul>
                  {followingOffline.map((f) => (
                    <li key={f.id}>
                      {f.photo ? <img src={f.photo} alt="" /> : <span className="me-dot">{f.name?.[0]}</span>}
                      <span className="who">{flag(f.country)} {f.name}</span>
                      <button onClick={() => unfollow(f.id)}>Unfollow</button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        ))}
    </div>
  );
}
