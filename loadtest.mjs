// Load test: many fake viewers join a fake live, chat and send gifts at the same time.
// No real video is used, so it costs no Agora minutes.
//
// Run from the project folder:
//   node --env-file=.env loadtest.mjs <server-url> <viewers> <rounds>
// Examples:
//   node --env-file=.env loadtest.mjs http://localhost:3001 10 5
//   node --env-file=.env loadtest.mjs https://your-app.onrender.com 30 5
import { readFileSync } from "node:fs";
import { initializeApp, cert } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, Timestamp } from "firebase-admin/firestore";

const BASE = (process.argv[2] || "http://localhost:3001").replace(/\/$/, "");
const VIEWERS = Math.min(Number(process.argv[3] || 10), 100);
const ROUNDS = Math.min(Number(process.argv[4] || 5), 20);
const API_KEY = process.env.VITE_FIREBASE_API_KEY;
const START_COINS = 1000;
const GIFT = "rose"; // must exist in GIFTS in server.mjs
const GIFT_COINS = 1;

const sa = JSON.parse(
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON || readFileSync(process.env.FIREBASE_SERVICE_ACCOUNT, "utf8")
);
initializeApp({ credential: cert(sa) });
const auth = getAuth();
const db = getFirestore();

const HOST = "loadtest-host";
const viewerIds = Array.from({ length: VIEWERS }, (_, i) => `loadtest-v${i + 1}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- results ----------
const stats = {};
function record(name, ms, ok, err) {
  const s = (stats[name] ??= { ok: 0, fail: 0, times: [], errors: {} });
  s.times.push(ms);
  if (ok) s.ok++;
  else {
    s.fail++;
    s.errors[err] = (s.errors[err] || 0) + 1;
  }
}

async function call(name, path, token, body) {
  const t0 = performance.now();
  try {
    const res = await fetch(BASE + path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    record(name, performance.now() - t0, res.ok, `${res.status} ${data.error || ""}`.trim());
    return res.ok;
  } catch (err) {
    record(name, performance.now() - t0, false, err.cause?.code || err.message);
    return false;
  }
}

// Fake users log in with a custom token, exactly like real users get a login token
async function idTokenFor(uid) {
  const custom = await auth.createCustomToken(uid);
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: custom, returnSecureToken: true }),
    }
  );
  const data = await res.json();
  if (!res.ok) throw new Error(`Login failed for ${uid}: ${data.error?.message}`);
  return data.idToken;
}

async function cleanup() {
  const ids = [HOST, ...viewerIds];
  await db.recursiveDelete(db.collection("lives").doc(HOST)).catch(() => {});
  for (const id of ids) await db.collection("users").doc(id).delete().catch(() => {});
  const tx = await db.collection("transactions").where("uid", ">=", "loadtest-").where("uid", "<", "loadtest.").get();
  for (let i = 0; i < tx.docs.length; i += 400) {
    const batch = db.batch();
    tx.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  await auth.deleteUsers(ids).catch(() => {});
}

function pct(arr, p) {
  const s = [...arr].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : 0;
}

// ---------- test ----------
console.log(`\nLoad test: ${VIEWERS} viewers × ${ROUNDS} rounds against ${BASE}\n`);
await cleanup(); // remove leftovers from an earlier run

console.log("Setting up fake creator, live and viewers…");
await db.collection("users").doc(HOST).set({ name: "Test Host", coins: 0, country: "IN", isGuest: false });
await db.collection("lives").doc(HOST).set({
  name: "Load test live", photo: "", thumb: "", country: "IN", premium: false, price: 0,
  startedAt: Timestamp.now(), lastSeen: Timestamp.now(),
});
await Promise.all(
  viewerIds.map((id, i) =>
    db.collection("users").doc(id).set({ name: `Tester ${i + 1}`, coins: START_COINS, country: "IN", isGuest: false })
  )
);
const tokens = await Promise.all(viewerIds.map(idTokenFor));
console.log("Ready. Starting…\n");

// Everyone joins at once (asks for a video token)
await Promise.all(tokens.map((t) => call("join (token)", `/api/token?channel=${HOST}&role=audience`, t)));

for (let r = 1; r <= ROUNDS; r++) {
  // Everyone chats and sends a gift at the same moment
  await Promise.all(
    tokens.flatMap((t, i) => [
      call("chat", "/api/live/chat", t, { roomId: HOST, text: `Hello from tester ${i + 1}, round ${r}` }),
      call("gift", "/api/live/gift", t, { roomId: HOST, gift: GIFT }),
    ])
  );
  process.stdout.write(`Round ${r}/${ROUNDS} done\n`);
  await sleep(2100); // chat allows 1 message per 2 seconds per user
}

// ---------- check the coins add up ----------
const host = (await db.collection("users").doc(HOST).get()).data();
const viewers = await Promise.all(viewerIds.map((id) => db.collection("users").doc(id).get()));
const spent = viewers.reduce((sum, d) => sum + (START_COINS - (d.data()?.coins ?? 0)), 0);
const giftsOk = stats.gift?.ok ?? 0;

console.log("\n================ RESULTS ================");
for (const [name, s] of Object.entries(stats)) {
  console.log(
    `${name.padEnd(13)} ok ${String(s.ok).padStart(4)}  failed ${String(s.fail).padStart(4)}  ` +
      `typical ${pct(s.times, 50).toFixed(0)} ms  slowest 5% ${pct(s.times, 95).toFixed(0)} ms  worst ${Math.max(...s.times).toFixed(0)} ms`
  );
  for (const [e, n] of Object.entries(s.errors)) console.log(`   ↳ ${n} × ${e}`);
}
console.log("\nCoin check:");
console.log(`  Successful gifts:          ${giftsOk}  → creator should earn ${giftsOk * GIFT_COINS}`);
console.log(`  Creator actually earned:   ${host?.earnings ?? 0}`);
console.log(`  Coins spent by viewers:    ${spent}`);
const balanced = (host?.earnings ?? 0) === giftsOk * GIFT_COINS && spent === giftsOk * GIFT_COINS;
console.log(balanced ? "  ✅ Coins add up: nothing lost or duplicated." : "  ❌ Coins do NOT add up: tell Claude!");

if (process.argv.includes("--keep")) {
  console.log("\n--keep given: test data left in Firestore.");
} else {
  console.log("\nCleaning up test users and data…");
  await cleanup();
  console.log("Done.");
}
process.exit(0);
