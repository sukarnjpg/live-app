// Puts fake creators "live" so you can test the Live now list, filters, premium unlock,
// gifts, reports and admin tools without needing real people.
// There is no real video: viewers see "Waiting for the creator…".
//
// Run from the project folder (keep the window open; Ctrl+C removes the fake creators):
//   node --env-file=.env seed-creators.mjs              (12 creators)
//   node --env-file=.env seed-creators.mjs 6            (6 creators)
//   node --env-file=.env seed-creators.mjs --chatter    (also post fake chat messages)
//   node --env-file=.env seed-creators.mjs --clean      (only remove leftovers)
//
// NOTE: this uses the same database as your online app, so the fake creators also show
// on your Render site while this script is running.
import { readFileSync } from "node:fs";
import { initializeApp, cert } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, Timestamp, FieldValue } from "firebase-admin/firestore";

const args = process.argv.slice(2);
const CLEAN_ONLY = args.includes("--clean");
const CHATTER = args.includes("--chatter");

const CREATORS = [
  { name: "Riya (test)", country: "IN", color: ["#ff3d6e", "#ffb224"] },
  { name: "Sunita (test)", country: "NP", color: ["#9b5cff", "#ff3d6e"], premium: 20 },
  { name: "Arjun (test)", country: "IN", color: ["#2ec4b6", "#3a2850"], premium: 50 },
  { name: "Mitu (test)", country: "BD", color: ["#ffb224", "#9b5cff"] },
  { name: "Bikash (test)", country: "NP", color: ["#4361ee", "#9b5cff"] },
  { name: "Priya (test)", country: "IN", color: ["#f72585", "#7209b7"] },
  { name: "Tashi (test)", country: "NP", color: ["#06d6a0", "#118ab2"] },
  { name: "Sourav (test)", country: "IN", color: ["#ef476f", "#ffd166"] },
  { name: "Anika (test)", country: "BD", color: ["#8338ec", "#3a86ff"], premium: 10 },
  { name: "Rohan (test)", country: "IN", color: ["#fb5607", "#ff006e"], premium: 100 },
  { name: "Pema (test)", country: "NP", color: ["#3a0ca3", "#4cc9f0"] },
  { name: "Neha (test)", country: "IN", color: ["#e63946", "#f1a208"] },
];
const COUNT = Math.min(Number(args.find((a) => /^\d+$/.test(a)) || CREATORS.length), CREATORS.length);

const sa = JSON.parse(
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON || readFileSync(process.env.FIREBASE_SERVICE_ACCOUNT, "utf8")
);
initializeApp({ credential: cert(sa) });
const auth = getAuth();
const db = getFirestore();

const ids = CREATORS.map((_, i) => `fake-creator-${i + 1}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Small picture made from text (no image files needed)
function svgDataUrl(width, height, [c1, c2], letter) {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>` +
    `<rect width="100%" height="100%" fill="url(#g)"/>` +
    `<text x="50%" y="55%" font-family="Arial" font-weight="700" font-size="${Math.round(height / 3)}" fill="white" fill-opacity="0.9" text-anchor="middle" dominant-baseline="middle">${letter}</text></svg>`;
  return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
}

async function deleteByRange(collection, field) {
  const snap = await db.collection(collection).where(field, ">=", "fake-creator-").where(field, "<", "fake-creator.").get();
  for (let i = 0; i < snap.docs.length; i += 400) {
    const batch = db.batch();
    snap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
}

async function cleanup() {
  for (const id of ids) {
    await db.recursiveDelete(db.collection("lives").doc(id)).catch(() => {});
    await db.collection("users").doc(id).delete().catch(() => {});
  }
  await deleteByRange("transactions", "uid");
  await deleteByRange("access", "roomId");
  await deleteByRange("reports", "roomId");
  await auth.deleteUsers(ids).catch(() => {});
}

console.log("Removing any leftovers from earlier runs…");
await cleanup();
if (CLEAN_ONLY) {
  console.log("Clean. Done.");
  process.exit(0);
}

console.log(`Creating ${COUNT} fake creators…`);
const live = ids.slice(0, COUNT);
for (let i = 0; i < COUNT; i++) {
  const c = CREATORS[i];
  const id = ids[i];
  const photo = svgDataUrl(256, 256, c.color, c.name[0]);
  const thumb = svgDataUrl(450, 600, c.color, c.name[0]);
  await auth.createUser({ uid: id, displayName: c.name }).catch(() => {});
  await db.collection("users").doc(id).set({
    name: c.name, photo, thumb, country: c.country,
    coins: 0, earnings: 0, earningsPaise: 0,
    isGuest: false, ageConfirmed: true, fake: true,
    createdAt: FieldValue.serverTimestamp(),
  });
  await db.collection("lives").doc(id).set({
    name: c.name, photo, thumb, country: c.country,
    premium: !!c.premium, price: c.premium || 0,
    startedAt: Timestamp.now(), lastSeen: Timestamp.now(),
  });
  console.log(`  ✓ ${c.name.padEnd(16)} ${c.country}  ${c.premium ? "💎 premium " + c.premium + " coins" : "free"}`);
}

// Keep them "live": the app hides lives with no signal for 90 seconds
const heartbeat = setInterval(() => {
  for (const id of live) db.collection("lives").doc(id).update({ lastSeen: Timestamp.now() }).catch(() => {});
}, 30000);

const LINES = ["Hello! 👋", "Nice stream 🔥", "Where are you from?", "Love this 😍", "Sing a song please 🎶",
  "Namaste 🙏", "Kemon acho?", "Hi from Kathmandu", "Good vibes", "First here!", "Can you say hi to me?"];
const chatter = CHATTER
  ? setInterval(async () => {
      const id = live[Math.floor(Math.random() * live.length)];
      const ref = db.collection("lives").doc(id);
      if (!(await ref.get()).exists) return; // ended or removed by an admin: don't bring it back
      await ref.collection("events").add({
        type: "chat",
        text: LINES[Math.floor(Math.random() * LINES.length)],
        from: "fake-fan", fromName: "Fan " + (1 + Math.floor(Math.random() * 20)),
        createdAt: FieldValue.serverTimestamp(),
      });
    }, 4000)
  : null;

console.log("\nThey are live now. Open the app and look at 'Live now'.");
console.log("Press Ctrl+C here to remove them.\n");

async function stop() {
  clearInterval(heartbeat);
  if (chatter) clearInterval(chatter);
  console.log("\nRemoving fake creators…");
  await cleanup();
  console.log("Done.");
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
await new Promise(() => {}); // keep running
