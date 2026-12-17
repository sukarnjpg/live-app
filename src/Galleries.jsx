import { useEffect, useState } from "react";
import { collection, onSnapshot, query, orderBy, limit } from "firebase/firestore";
import { db } from "./firebase";
import { flag, countryName } from "./countries";

// A gallery card: free ones show the cover, locked ones a blurred preview
export function GalleryCard({ g, onOpen, i = 0 }) {
  const locked = g.price > 0;
  return (
    <button className="card gcard" style={{ "--i": i }} onClick={() => onOpen(g.id)}>
      <img src={locked ? g.tiny : g.cover || g.tiny} alt="" className={locked ? "blurred" : ""} />
      <span className={"badge gbadge" + (locked ? " locked" : " free")}>{locked ? `🔒 ${g.price}` : "FREE"}</span>
      <span className="card-name">
        {g.title}
        <span className="card-sub">
          {flag(g.country)} {g.ownerName} · 📷 {g.photoCount}
        </span>
      </span>
    </button>
  );
}

// The Galleries tab on the home screen
export default function Galleries({ country, onOpen, onClearCountry }) {
  const [items, setItems] = useState(null);

  useEffect(() => {
    const q = query(collection(db, "galleries"), orderBy("createdAt", "desc"), limit(60));
    return onSnapshot(q, (snap) => setItems(snap.docs.map((d) => ({ id: d.id, ...d.data() }))), () => setItems([]));
  }, []);

  if (items === null) {
    return (
      <div className="grid" aria-hidden="true">
        {Array.from({ length: 6 }, (_, i) => <div key={i} className="card sk" />)}
      </div>
    );
  }
  const list = items.filter((g) => g.photoCount > 0 && (country === "ALL" || g.country === country));

  if (list.length === 0) {
    return (
      <p className="message">
        No galleries {country !== "ALL" ? `in ${countryName(country)} ` : ""}yet.{" "}
        {country !== "ALL" && <button className="linkish" onClick={onClearCountry}>See all countries</button>}
        {country === "ALL" && "Creators can add one from their Profile."}
      </p>
    );
  }
  return <div className="grid">{list.map((g, i) => <GalleryCard key={g.id} i={i} g={g} onOpen={onOpen} />)}</div>;
}
