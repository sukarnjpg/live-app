import { auth } from "./firebase";
import { resizeFit } from "./imageUtils";

// Calls our server as the logged-in user. Throws an Error with the server's message.
export async function gApi(path, body) {
  const idToken = await auth.currentUser.getIdToken();
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Something went wrong");
  return data;
}

// Shrinks and uploads photos one by one. onProgress(done, total) is called after each.
export async function uploadPhotos(galleryId, files, onProgress) {
  let done = 0;
  for (const file of files) {
    const data = await resizeFit(file, 1000, 0.72);
    await gApi("/api/gallery/photo", { galleryId, data });
    done += 1;
    onProgress?.(done, files.length);
  }
}
