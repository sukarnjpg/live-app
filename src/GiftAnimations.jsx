import { useEffect, useRef, useState } from "react";
import { collection, query, orderBy, limit, onSnapshot } from "firebase/firestore";
import { db } from "./firebase";

// Anti-spam rules for the animations (the chat feed still lists every gift):
//  - at most 2 animations on screen at once
//  - the same person sending the same gift again just raises a "×N" counter
//  - when it is busy, small gifts are skipped; medium and big gifts wait in a short queue
//  - big gifts jump to the front of the queue
const MAX_ACTIVE = 2;
const MAX_QUEUE = 4;
const DURATION = { small: 2400, medium: 3200, big: 4800 };

const DROPS = Array.from({ length: 8 }, (_, i) => i);
const SPARKS = Array.from({ length: 10 }, (_, i) => i);

export default function GiftAnimations({ roomId, uid, showJoins = true }) {
  const [plays, setPlays] = useState([]);
  const [joins, setJoins] = useState([]);
  const playsRef = useRef([]);
  const queue = useRef([]);
  const timers = useRef(new Map());

  function commit(next) {
    playsRef.current = next;
    setPlays(next);
  }

  function arm(key, ms) {
    clearTimeout(timers.current.get(key));
    timers.current.set(
      key,
      setTimeout(() => {
        timers.current.delete(key);
        commit(playsRef.current.filter((p) => p.key !== key));
        const next = queue.current.shift();
        if (next) start(next);
      }, ms)
    );
  }

  function start(ev) {
    const used = new Set(playsRef.current.map((p) => p.slot));
    const slot = used.has(0) ? 1 : 0;
    commit([...playsRef.current, { ...ev, key: ev.id, slot, combo: 1, bump: 0 }]);
    arm(ev.id, DURATION[ev.tier] || DURATION.small);
  }

  function handle(ev) {
    const same = playsRef.current.find((p) => p.from === ev.from && p.gift === ev.gift);
    if (same) {
      commit(playsRef.current.map((p) => (p.key === same.key ? { ...p, combo: p.combo + 1, bump: p.bump + 1 } : p)));
      arm(same.key, DURATION[same.tier] || DURATION.small);
      return;
    }
    if (playsRef.current.length < MAX_ACTIVE) return start(ev);
    if (ev.tier === "small") return; // too busy: skip
    if (ev.tier === "big") queue.current.unshift(ev);
    else queue.current.push(ev);
    queue.current = queue.current.slice(0, MAX_QUEUE);
  }

  useEffect(() => {
    let first = true; // the gifts already in the feed when you arrive are not replayed
    const q = query(collection(db, "lives", roomId, "events"), orderBy("createdAt", "desc"), limit(10));
    const stop = onSnapshot(
      q,
      (snap) => {
        if (first) {
          first = false;
          return;
        }
        snap.docChanges().forEach((ch) => {
          if (ch.type !== "added") return;
          const d = ch.doc.data();
          if (d.type === "gift") handle({ id: ch.doc.id, ...d });
        });
      },
      () => {}
    );
    const activeTimers = timers.current;
    return () => {
      stop();
      activeTimers.forEach(clearTimeout);
      activeTimers.clear();
      queue.current = [];
      playsRef.current = [];
    };
  }, [roomId]);

  // "X joined" pop-ups. Short-lived, at most 3 on screen, never for yourself.
  useEffect(() => {
    if (!showJoins) return setJoins([]);
    let first = true;
    const q = query(collection(db, "lives", roomId, "joins"), orderBy("createdAt", "desc"), limit(5));
    return onSnapshot(
      q,
      (snap) => {
        if (first) {
          first = false;
          return;
        }
        snap.docChanges().forEach((ch) => {
          if (ch.type !== "added") return;
          const d = ch.doc.data();
          if (d.from === uid) return;
          const id = ch.doc.id;
          setJoins((j) => [...j.slice(-2), { id, name: d.name }]);
          setTimeout(() => setJoins((j) => j.filter((x) => x.id !== id)), 3200);
        });
      },
      () => {}
    );
  }, [roomId, uid, showJoins]);

  return (
    <>
    <div className="join-pops" aria-live="polite">
      {joins.map((j) => (
        <div key={j.id} className="join-pop"><b>{j.name}</b> joined</div>
      ))}
    </div>
    <div className="gift-layer" aria-hidden="true">
      {plays.map((p) => (
        <div key={p.key}>
          {p.effect === "splash" && (
            <>
              <div className="splash-wave" />
              {DROPS.map((i) => (
                <i key={i} className="drop" style={{ left: `${8 + i * 11}%`, animationDelay: `${i * 0.1}s` }}>💧</i>
              ))}
            </>
          )}
          <div className={`gift-play ${p.tier || "small"} slot${p.slot}`}>
            {p.tier === "big" && SPARKS.map((i) => <i key={i} className="spark" style={{ "--a": `${i * 36}deg` }}>✨</i>)}
            <div className="gift-big" key={p.bump}>{p.emoji}</div>
            <div className="gift-caption">
              <b>{p.fromName}</b> sent {p.giftName}
              {p.combo > 1 && <span className="combo"> ×{p.combo}</span>}
            </div>
          </div>
        </div>
      ))}
    </div>
    </>
  );
}
