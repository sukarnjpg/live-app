import { useState } from "react";
import { resizeImage } from "./imageUtils";
import { gApi, uploadPhotos } from "./galleryApi";

const MAX_AT_ONCE = 20;

// Form for creating a new gallery: title, free or paid, photos
export default function GalleryCreate({ onDone, onCancel }) {
  const [title, setTitle] = useState("");
  const [paid, setPaid] = useState(false);
  const [price, setPrice] = useState(20);
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");

  function pick(e) {
    const chosen = [...(e.target.files || [])].filter((f) => f.type.startsWith("image/"));
    setFiles(chosen.slice(0, MAX_AT_ONCE));
    setError(chosen.length > MAX_AT_ONCE ? `Only the first ${MAX_AT_ONCE} photos were kept. Add more later.` : "");
  }

  async function create() {
    setError("");
    if (!title.trim()) return setError("Please add a title.");
    if (files.length === 0) return setError("Please choose at least one photo.");
    const cost = paid ? Math.floor(Number(price)) : 0;
    if (paid && !(cost >= 1 && cost <= 10000)) return setError("Price must be 1 to 10,000 coins.");

    setBusy(true);
    let id = null;
    try {
      setProgress("Preparing…");
      const cover = await resizeImage(files[0], 300, 400, 0.7);
      const tiny = await resizeImage(files[0], 24, 32, 0.6);
      const made = await gApi("/api/gallery/create", { title: title.trim(), price: cost, cover, tiny });
      id = made.id;
      await uploadPhotos(id, files, (d, t) => setProgress(`Uploading photo ${d} of ${t}…`));
      onDone(id);
    } catch (err) {
      setBusy(false);
      setProgress("");
      if (id) {
        setError(`${err.message} The gallery was created. Open it from “My galleries” to add the rest.`);
      } else {
        setError(err.message);
      }
    }
  }

  return (
    <div className="gform">
      <h3>New gallery</h3>
      <label>
        Title
        <input value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Durga Puja 2026" />
      </label>

      <div className="gform-price">
        <label className="opt">
          <input type="radio" name="gprice" checked={!paid} onChange={() => setPaid(false)} /> Free for everyone
        </label>
        <label className="opt">
          <input type="radio" name="gprice" checked={paid} onChange={() => setPaid(true)} /> Locked: viewers pay coins
        </label>
        {paid && (
          <input type="number" min="1" max="10000" value={price} onChange={(e) => setPrice(e.target.value)} aria-label="Price in coins" />
        )}
      </div>
      <p className="hint">The price can’t be changed later. To change it, delete the gallery and make a new one.</p>

      <label className="pick">
        {files.length ? `${files.length} photo${files.length > 1 ? "s" : ""} chosen. Change` : "Choose photos"}
        <input type="file" accept="image/*" multiple onChange={pick} hidden />
      </label>
      <p className="hint">The first photo becomes the cover. Locked galleries show only a blurred preview. Up to {MAX_AT_ONCE} photos at a time, 40 per gallery.</p>

      <div className="chat">
        <button disabled={busy} onClick={create}>{busy ? progress || "Working…" : "Create gallery"}</button>
        <button disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
