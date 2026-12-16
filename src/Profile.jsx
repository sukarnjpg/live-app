import { useEffect, useState } from "react";
import { collection, doc, onSnapshot, query, updateDoc, where } from "firebase/firestore";
import { db } from "./firebase";
import { resizeImage } from "./imageUtils";
import { COUNTRIES, flag } from "./countries";
import GalleryCreate from "./GalleryCreate";

export default function Profile({ uid, profile, isGuest, onClose, onOpenGallery }) {
  const [name, setName] = useState(profile?.name || "");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [mine, setMine] = useState([]);
  const [creating, setCreating] = useState(false);

  // My galleries
  useEffect(() => {
    if (isGuest) return;
    return onSnapshot(
      query(collection(db, "galleries"), where("owner", "==", uid)),
      (snap) => setMine(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      () => {}
    );
  }, [uid, isGuest]);

  async function save(fields, label) {
    setBusy(label);
    setMessage("");
    try {
      await updateDoc(doc(db, "users", uid), fields);
      setMessage(`${label} updated.`);
    } catch (err) {
      setMessage(`Could not update ${label.toLowerCase()}: ${err.message}`);
    } finally {
      setBusy("");
    }
  }

  async function pick(e, kind) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      if (kind === "photo") {
        const data = await resizeImage(file, 256, 256, 0.8);
        await save({ photo: data }, "Profile photo");
      } else {
        const data = await resizeImage(file, 450, 600, 0.72);
        await save({ thumb: data }, "Live cover");
      }
    } catch (err) {
      setMessage(err.message);
    }
  }

  return (
    <div className="live">
      <div className="room-bar">
        <h2>Your profile</h2>
        <button onClick={onClose}>Back</button>
      </div>

      <div className="profile-grid">
        <div className="profile-item">
          <div className="avatar-big">
            {profile?.photo ? <img src={profile.photo} alt="" /> : <span>{name?.[0] || "?"}</span>}
          </div>
          <label className="pick">
            {busy === "Profile photo" ? "Saving…" : "Change photo"}
            <input type="file" accept="image/*" onChange={(e) => pick(e, "photo")} hidden />
          </label>
        </div>

        {!isGuest && (
          <div className="profile-item">
            <div className="cover">
              {profile?.thumb ? (
                <img src={profile.thumb} alt="" />
              ) : (
                <span className="hint">No cover yet. Your profile photo is used.</span>
              )}
            </div>
            <label className="pick">
              {busy === "Live cover" ? "Saving…" : "Change live cover"}
              <input type="file" accept="image/*" onChange={(e) => pick(e, "thumb")} hidden />
            </label>
            <p className="hint">Shown on your card in “Live now”. A tall photo works best.</p>
          </div>
        )}
      </div>

      <label className="country-pick">
        Display name
        <div className="chat">
          <input value={name} maxLength={30} onChange={(e) => setName(e.target.value)} />
          <button
            disabled={!!busy || !name.trim() || name.trim() === profile?.name}
            onClick={() => save({ name: name.trim() }, "Name")}
          >
            Save
          </button>
        </div>
      </label>

      <label className="country-pick">
        Country (decides which “Live now” list you appear in)
        <select
          value={profile?.country || ""}
          onChange={(e) => save({ country: e.target.value }, "Country")}
        >
          {COUNTRIES.map((c) => (
            <option key={c.code} value={c.code}>{flag(c.code)} {c.name}</option>
          ))}
        </select>
      </label>

      {message && <p className="message">{message}</p>}

      {!isGuest && (
        <div className="my-galleries">
          <div className="room-bar">
            <h3>My galleries</h3>
            {!creating && <button onClick={() => setCreating(true)}>+ New gallery</button>}
          </div>
          {creating && (
            <GalleryCreate
              onCancel={() => setCreating(false)}
              onDone={(id) => { setCreating(false); onOpenGallery(id); }}
            />
          )}
          {mine.length === 0 && !creating && (
            <p className="hint">Share photos with your followers. Make them free, or lock them behind coins.</p>
          )}
          <ul className="glist">
            {mine.map((g) => (
              <li key={g.id}>
                <img src={g.tiny} alt="" className={g.price > 0 ? "blurred" : ""} />
                <span className="who">
                  {g.title}
                  <span className="hint"> {g.price > 0 ? `🔒 ${g.price}` : "Free"} · 📷 {g.photoCount}{g.unlocks ? ` · ${g.unlocks} unlocks` : ""}</span>
                </span>
                <button onClick={() => onOpenGallery(g.id)}>Open</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
