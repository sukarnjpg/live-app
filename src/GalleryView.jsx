import { useEffect, useState } from "react";
import { collection, doc, getDocs, onSnapshot, orderBy, query } from "firebase/firestore";
import { db } from "./firebase";
import { flag } from "./countries";
import { gApi, uploadPhotos } from "./galleryApi";

const REASONS = [
  ["sexual", "Nudity or sexual content"],
  ["violence", "Violence or self-harm"],
  ["harassment", "Harassment or hate"],
  ["scam", "Scam or spam"],
  ["minor", "Someone under 18"],
  ["other", "Something else"],
];

export default function GalleryView({ gid, uid, isGuest, coins, onClose, onOpenWallet }) {
  const [g, setG] = useState(undefined); // undefined = loading, null = not found
  const [hasAccess, setHasAccess] = useState(false);
  const [photos, setPhotos] = useState([]);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState("");
  const [big, setBig] = useState(null);
  const [showReport, setShowReport] = useState(false);
  const [reason, setReason] = useState("");

  useEffect(() => {
    return onSnapshot(doc(db, "galleries", gid), (s) => setG(s.exists() ? { id: s.id, ...s.data() } : null), () => setG(null));
  }, [gid]);

  useEffect(() => {
    if (isGuest) return;
    return onSnapshot(doc(db, "gallery_access", `${uid}_${gid}`), (s) => setHasAccess(s.exists()), () => {});
  }, [uid, gid, isGuest]);

  const isOwner = !!g && g.owner === uid;
  const unlocked = !!g && (g.price === 0 || isOwner || hasAccess);

  // Photos can only be read once unlocked (the database enforces this too)
  useEffect(() => {
    if (!g || !unlocked) return setPhotos([]);
    getDocs(query(collection(db, "galleries", gid, "photos"), orderBy("order")))
      .then((snap) => setPhotos(snap.docs.map((d) => ({ id: d.id, ...d.data() }))))
      .catch((err) => setMsg("Could not load photos: " + err.message));
  }, [gid, unlocked, g?.photoCount]);

  async function unlock() {
    setMsg("");
    setBusy("unlock");
    try {
      await gApi("/api/gallery/unlock", { galleryId: gid });
    } catch (err) {
      setMsg(err.message);
    } finally {
      setBusy("");
    }
  }

  async function addPhotos(e) {
    const files = [...(e.target.files || [])].filter((f) => f.type.startsWith("image/")).slice(0, 20);
    e.target.value = "";
    if (!files.length) return;
    setMsg("");
    try {
      await uploadPhotos(gid, files, (d, t) => setBusy(`Uploading ${d} of ${t}…`));
    } catch (err) {
      setMsg(err.message);
    } finally {
      setBusy("");
    }
  }

  async function removePhoto(photoId) {
    if (!window.confirm("Remove this photo?")) return;
    try {
      await gApi("/api/gallery/photo/delete", { galleryId: gid, photoId });
      setPhotos((p) => p.filter((x) => x.id !== photoId));
    } catch (err) {
      setMsg(err.message);
    }
  }

  async function removeGallery() {
    if (!window.confirm("Delete this whole gallery? People who paid will not get their coins back.")) return;
    try {
      await gApi("/api/gallery/delete", { galleryId: gid });
      onClose();
    } catch (err) {
      setMsg(err.message);
    }
  }

  async function sendReport() {
    if (!reason) return setMsg("Please choose a reason.");
    try {
      await gApi("/api/report", { roomId: g.owner, galleryId: gid, reason, note: "" });
      setShowReport(false);
      setMsg("Thank you. Our team will review this.");
    } catch (err) {
      setMsg(err.message);
    }
  }

  if (g === undefined) return <div className="live"><p className="message">Loading…</p></div>;
  if (g === null) {
    return (
      <div className="live">
        <div className="room-bar"><h2>Gallery</h2><button onClick={onClose}>Back</button></div>
        <p className="message">This gallery is no longer available.</p>
      </div>
    );
  }

  return (
    <div className="live">
      <div className="room-bar">
        <h2>{g.title}</h2>
        <button onClick={onClose}>Back</button>
      </div>
      <p className="hint">
        {flag(g.country)} {g.ownerName} · 📷 {g.photoCount} · {g.price > 0 ? `🔒 ${g.price} coins` : "Free"}
        {g.unlocks > 0 && isOwner && ` · ${g.unlocks} unlock${g.unlocks > 1 ? "s" : ""}`}
      </p>

      {!unlocked ? (
        <div className="glock">
          <img src={g.tiny} alt="" className="blurred" />
          <div className="glock-body">
            <h3>🔒 Locked gallery</h3>
            <p>{g.photoCount} photos. Unlock for {g.price} coins. You have {coins}.</p>
            {isGuest ? (
              <p className="hint">Sign in with Google to unlock galleries.</p>
            ) : coins >= g.price ? (
              <button className="primary" disabled={busy === "unlock"} onClick={unlock}>
                {busy === "unlock" ? "Unlocking…" : `Unlock for ${g.price} coins`}
              </button>
            ) : (
              <button className="primary" onClick={onOpenWallet}>Buy coins</button>
            )}
          </div>
        </div>
      ) : (
        <>
          {isOwner && (
            <div className="owner-tools">
              <label className="pick">
                {busy.startsWith("Uploading") ? busy : "+ Add photos"}
                <input type="file" accept="image/*" multiple onChange={addPhotos} hidden />
              </label>
              <button onClick={removeGallery}>Delete gallery</button>
            </div>
          )}
          {photos.length === 0 ? (
            <p className="message">{g.photoCount === 0 ? "No photos yet." : "Loading photos…"}</p>
          ) : (
            <div className="photos">
              {photos.map((p) => (
                <div key={p.id} className="photo">
                  <img src={p.data} alt="" loading="lazy" onClick={() => setBig(p.data)} />
                  {isOwner && <button className="x" aria-label="Remove photo" onClick={() => removePhoto(p.id)}>✕</button>}
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {!isOwner && !isGuest && (
        <div className="greport">
          {showReport ? (
            <>
              <select value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Reason">
                <option value="">Choose a reason…</option>
                {REASONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
              <button onClick={sendReport}>Send</button>
              <button onClick={() => setShowReport(false)}>Cancel</button>
            </>
          ) : (
            <button className="linkish" onClick={() => setShowReport(true)}>⚑ Report this gallery</button>
          )}
        </div>
      )}

      {msg && <p className="message">{msg}{msg.startsWith("Not enough") && <> <button className="linkish" onClick={onOpenWallet}>Buy coins</button></>}</p>}

      {big && (
        <div className="lightbox" onClick={() => setBig(null)} role="dialog" aria-label="Photo">
          <img src={big} alt="" />
        </div>
      )}
    </div>
  );
}
