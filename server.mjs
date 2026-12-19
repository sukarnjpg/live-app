// Backend for the live app: Agora tokens + coin wallet.
// Run from the project folder:  node --env-file=.env server.mjs
import http from "node:http";
import { readFileSync, existsSync, statSync, createReadStream } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import pkg from "agora-token";
import { initializeApp, cert } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

const { RtcTokenBuilder, RtcRole } = pkg;
const APP_ID = process.env.VITE_AGORA_APP_ID;
const CERT = process.env.AGORA_APP_CERTIFICATE;
const SERVICE_ACCOUNT = process.env.FIREBASE_SERVICE_ACCOUNT; // file path (on your computer)
const SERVICE_ACCOUNT_JSON = process.env.FIREBASE_SERVICE_ACCOUNT_JSON; // file contents (on the host)
const RZP_KEY_ID = process.env.RAZORPAY_KEY_ID;
const RZP_SECRET = process.env.RAZORPAY_KEY_SECRET;
const PORT = process.env.PORT || 3001;

// Startup check: lists which settings are present (never prints the secret values)
const REQUIRED = {
  VITE_AGORA_APP_ID: APP_ID,
  AGORA_APP_CERTIFICATE: CERT,
  "FIREBASE_SERVICE_ACCOUNT or FIREBASE_SERVICE_ACCOUNT_JSON": SERVICE_ACCOUNT || SERVICE_ACCOUNT_JSON,
};
console.log("Settings check:");
for (const [name, value] of Object.entries(REQUIRED)) {
  console.log(`  ${value ? "✅" : "❌"} ${name}${value ? ` (length ${String(value).length})` : " MISSING"}`);
}
const similar = Object.keys(process.env).filter((k) => /AGORA|FIREBASE|RAZORPAY|UPI|ADMIN/i.test(k));
console.log("  Setting names this server can see:", similar.join(", ") || "(none)");
if (Object.values(REQUIRED).some((v) => !v)) {
  console.error("Server stopped: add the ❌ settings above, then redeploy.");
  process.exit(1);
}

const PAYMENTS_ON = !!(RZP_KEY_ID && RZP_SECRET);
// Manual UPI QR top-ups (India only)
const UPI_ID = process.env.UPI_ID;
const UPI_NAME = process.env.UPI_NAME || "Noxiva Live";
const UPI_ON = !!UPI_ID;
// Admins who can approve UPI top-ups (Firebase user ids, comma separated)
const ADMIN_UIDS = (process.env.ADMIN_UIDS || "").split(",").map((x) => x.trim()).filter(Boolean);
// Developer switch: free test coins with no payment gateway. NEVER turn on in a public server.
const TEST_PURCHASES = process.env.ALLOW_TEST_PURCHASES === "true";
if (!PAYMENTS_ON && !TEST_PURCHASES) {
  console.warn("No Razorpay keys and ALLOW_TEST_PURCHASES is off: coin buying is disabled.");
}
if (TEST_PURCHASES) console.warn("⚠ ALLOW_TEST_PURCHASES is ON: coins are free. Development only!");

const serviceAccount = JSON.parse(SERVICE_ACCOUNT_JSON || readFileSync(SERVICE_ACCOUNT, "utf8"));
initializeApp({ credential: cert(serviceAccount) });
const adminAuth = getAuth();
const db = getFirestore();

// Coin packs (prices in ₹). Change these to your own pricing.
const PACKS = {
  small: { coins: 60, price: 49 },
  medium: { coins: 300, price: 199, tag: "Most popular" },
  large: { coins: 1000, price: 599 },
};

// Creator payouts. CHANGE THESE after deciding your business model.
const CREATOR_PAISE_PER_COIN = 40;   // creator earns ₹0.40 for every coin they receive
const MIN_PAYOUT_PAISE = 50000;      // creators can withdraw from ₹500

// Gifts viewers can send during a live (price in coins). Change freely.
const GIFTS = {
  rose: { name: "Rose", emoji: "🌹", coins: 1, tier: "small" },
  cucumber: { name: "Cucumber", emoji: "🥒", coins: 3, tier: "small" },
  heart: { name: "Heart", emoji: "💖", coins: 5, tier: "small" },
  chocolate: { name: "Chocolate", emoji: "🍫", coins: 10, tier: "small" },
  star: { name: "Star", emoji: "🌟", coins: 20, tier: "medium" },
  ring: { name: "Ring", emoji: "💍", coins: 30, tier: "medium" },
  dress: { name: "Dress", emoji: "👗", coins: 40, tier: "medium" },
  splash: { name: "Water splash", emoji: "🌊", coins: 50, tier: "medium", effect: "splash" },
  teddy: { name: "Teddy bear", emoji: "🧸", coins: 80, tier: "medium" },
  crown: { name: "Crown", emoji: "👑", coins: 100, tier: "big" },
  car: { name: "Sports car", emoji: "🚗", coins: 250, tier: "big" },
  rocket: { name: "Rocket", emoji: "🚀", coins: 500, tier: "big" },
};

// Gift spam protection: at most one gift every 0.7 seconds and 25 a minute per person
const giftTimes = new Map();
function giftRateOk(uid) {
  const now = Date.now();
  const recent = (giftTimes.get(uid) || []).filter((t) => now - t < 60000);
  if (recent.length && now - recent[recent.length - 1] < 700) return false;
  if (recent.length >= 25) return false;
  recent.push(now);
  giftTimes.set(uid, recent);
  return true;
}

// Simple chat spam protection: one message per 2 seconds per user
const lastChat = new Map();

// A "premium session": viewers pay once per session. A new session starts when a creator
// switches a free live to premium (or starts a live as premium).
function liveSession(l) {
  return l.premiumSession ?? l.startedAt?.toMillis?.();
}
const lastPremiumSwitch = new Map();

const lastGalleryCreate = new Map();
function isJpegDataUrl(x, maxLen) {
  return typeof x === "string" && x.startsWith("data:image/jpeg;base64,") && x.length <= maxLen;
}

// Creators must be signed in with Google and have confirmed they are 18+
async function requireCreator(req, res) {
  const user = await getUser(req);
  if (!user) { send(res, 401, { error: "Please log in" }); return null; }
  if (user.firebase?.sign_in_provider === "anonymous") {
    send(res, 403, { error: "Sign in with Google to create galleries" });
    return null;
  }
  const me = (await db.collection("users").doc(user.uid).get()).data() || {};
  if (me.banned) { send(res, 403, { error: "This account is suspended" }); return null; }
  if (!me.ageConfirmed) { send(res, 403, { error: "Please confirm you are 18 or older first" }); return null; }
  return { user, me };
}

// ---------- safety helpers ----------
const REPORT_REASONS = ["sexual", "violence", "harassment", "scam", "minor", "other"];
const lastReport = new Map();

async function requireAdmin(req, res) {
  const user = await getUser(req);
  if (!user || !ADMIN_UIDS.includes(user.uid)) {
    send(res, 403, { error: "Admins only" });
    return null;
  }
  return user;
}

// Removes a live (and its chat/gift feed) from the app
async function endLive(roomId) {
  await db.recursiveDelete(db.collection("lives").doc(roomId));
}

// Bans or unbans an account: can't log in, tokens stop working, live removed
async function setBan(uid, banned) {
  await db.collection("users").doc(uid).set({ banned }, { merge: true });
  await adminAuth.updateUser(uid, { disabled: banned });
  if (banned) {
    await adminAuth.revokeRefreshTokens(uid);
    await endLive(uid);
  }
}

// ---------- Viewer counts ----------
// Who is watching is kept in memory. Only the final number is written to the database,
// at most every 8 seconds per live, so it uses very little of your free database quota.
const presence = new Map();        // roomId -> Map(uid -> time of last "I'm watching" ping)
const presenceWritten = new Map(); // roomId -> { n, t } last number saved
const lastPing = new Map();        // "uid:roomId" -> time
const PRESENCE_TTL = 60 * 1000;    // no ping for 60 seconds = left
const lastJoinNote = new Map();    // roomId -> time of the last "X joined" notice

function presenceCount(roomId) {
  const m = presence.get(roomId);
  if (!m) return 0;
  const now = Date.now();
  for (const [uid, t] of m) if (now - t > PRESENCE_TTL) m.delete(uid);
  return m.size;
}

// Writes an "X joined" notice that the room shows as a small pop-up (at most one per 1.5 seconds per live)
async function announceJoin(roomId, uid) {
  try {
    const [live, me] = await Promise.all([
      db.collection("lives").doc(roomId).get(),
      db.collection("users").doc(uid).get(),
    ]);
    if (!live.exists) return;
    await db.collection("lives").doc(roomId).collection("joins").add({
      from: uid,
      name: String(me.data()?.name || "Someone").slice(0, 30),
      createdAt: FieldValue.serverTimestamp(),
    });
  } catch {
    /* a missing join notice is not worth an error */
  }
}

function maybeWriteViewers(roomId) {
  const n = presenceCount(roomId);
  const last = presenceWritten.get(roomId);
  const now = Date.now();
  if (last && (last.n === n || now - last.t < 8000)) return n;
  presenceWritten.set(roomId, { n, t: now });
  db.collection("lives").doc(roomId).update({ viewers: n }).catch(() => {}); // ignored if the live ended
  return n;
}

setInterval(() => {
  const now = Date.now();
  for (const roomId of [...presence.keys()]) {
    const n = maybeWriteViewers(roomId);
    if (n === 0 && presenceWritten.get(roomId)?.n === 0) {
      presence.delete(roomId);
      presenceWritten.delete(roomId);
      lastJoinNote.delete(roomId);
    }
  }
  for (const [key, t] of lastPing) if (now - t > PRESENCE_TTL) lastPing.delete(key);
}, 15000);

// ---------- website files (the built app in /dist) ----------
const DIST = path.resolve("dist");
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp",
  ".ico": "image/x-icon", ".json": "application/json", ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};

function serveApp(url, res) {
  if (!existsSync(DIST)) return false;
  let file = path.join(DIST, decodeURIComponent(url.pathname));
  if (!file.startsWith(DIST)) return false;
  if (!existsSync(file) || statSync(file).isDirectory()) file = path.join(DIST, "index.html");
  res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
  createReadStream(file).pipe(res);
  return true;
}

// ---------- helpers ----------
function send(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      try { resolve(JSON.parse(body || "{}")); } catch { resolve({}); }
    });
  });
}

// Checks the Firebase login token sent by the app; returns the user or null
async function getUser(req) {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) return null;
  try {
    // true = also reject tokens of banned (disabled / revoked) accounts
    return await adminAuth.verifyIdToken(header.slice(7), true);
  } catch {
    return null;
  }
}

// ---------- routes ----------
http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  try {
    // Agora token for a room (checks login, and premium access for viewers)
    if (url.pathname === "/api/token" && req.method === "GET") {
      const user = await getUser(req);
      if (!user) return send(res, 401, { error: "Please log in" });

      const channel = url.searchParams.get("channel");
      const isHost = url.searchParams.get("role") === "host";
      if (!channel) return send(res, 400, { error: "channel is required" });

      if (isHost) {
        // You can only broadcast in your own room
        if (channel !== user.uid) return send(res, 403, { error: "Not your room" });
        const me = (await db.collection("users").doc(user.uid).get()).data() || {};
        if (me.banned) return send(res, 403, { error: "This account is suspended" });
        if (!me.ageConfirmed) return send(res, 403, { error: "Please confirm you are 18 or older first" });
      } else if (channel !== user.uid) {
        const live = await db.collection("lives").doc(channel).get();
        if (!live.exists) return send(res, 404, { error: "This live has ended" });
        const l = live.data();
        if (l.premium) {
          const access = await db.collection("access").doc(`${channel}_${user.uid}`).get();
          const session = liveSession(l);
          if (!access.exists || access.data().session !== session) {
            return send(res, 402, { error: "premium", price: l.price });
          }
        }
      }

      const role = isHost ? RtcRole.PUBLISHER : RtcRole.SUBSCRIBER;
      // Viewers get short tokens (the app renews them): if a live turns premium,
      // anyone who hasn't paid can't renew and is disconnected within minutes.
      const validFor = isHost ? 60 * 60 : 5 * 60;
      const token = RtcTokenBuilder.buildTokenWithUid(APP_ID, CERT, channel, 0, role, validFor, validFor);
      return send(res, 200, { token });
    }

    // Unlock a premium live: viewer pays coins, creator earns them
    if (url.pathname === "/api/live/unlock" && req.method === "POST") {
      const user = await getUser(req);
      if (!user) return send(res, 401, { error: "Please log in" });
      if (user.firebase?.sign_in_provider === "anonymous") {
        return send(res, 403, { error: "Sign in with Google to join premium lives" });
      }
      const { roomId } = await readBody(req);
      if (!roomId || roomId === user.uid) return send(res, 400, { error: "Invalid room" });

      const liveRef = db.collection("lives").doc(roomId);
      const viewerRef = db.collection("users").doc(user.uid);
      const creatorRef = db.collection("users").doc(roomId);
      const accessRef = db.collection("access").doc(`${roomId}_${user.uid}`);

      const result = await db.runTransaction(async (t) => {
        const [live, viewer, access] = await Promise.all([t.get(liveRef), t.get(viewerRef), t.get(accessRef)]);
        if (!live.exists) return { status: 404, error: "This live has ended" };
        const l = live.data();
        const session = liveSession(l);
        if (!l.premium) return { status: 200, ok: true, charged: 0 };
        if (access.exists && access.data().session === session) {
          return { status: 200, ok: true, charged: 0 }; // already paid for this live
        }
        const price = l.price;
        if (!Number.isInteger(price) || price <= 0) return { status: 400, error: "Invalid price" };
        const coins = viewer.data()?.coins ?? 0;
        if (coins < price) return { status: 402, error: `Not enough coins. You need ${price}, you have ${coins}.` };

        t.update(viewerRef, { coins: FieldValue.increment(-price) });
        t.update(creatorRef, {
          earnings: FieldValue.increment(price),
          earningsPaise: FieldValue.increment(price * CREATOR_PAISE_PER_COIN),
        });
        t.set(accessRef, { roomId, viewer: user.uid, session, paidAt: FieldValue.serverTimestamp() });
        t.set(db.collection("transactions").doc(), {
          uid: user.uid, type: "premium_entry", roomId, coins: -price,
          createdAt: FieldValue.serverTimestamp(),
        });
        t.set(db.collection("transactions").doc(), {
          uid: roomId, type: "premium_earning", from: user.uid, coins: price,
          createdAt: FieldValue.serverTimestamp(),
        });
        return { status: 200, ok: true, charged: price };
      });

      const { status, ...body } = result;
      return send(res, status, body);
    }

    // List of coin packs
    if (url.pathname === "/api/coins/packs" && req.method === "GET") {
      return send(res, 200, {
        packs: PACKS,
        testPurchases: TEST_PURCHASES,
        payments: PAYMENTS_ON,
        upi: UPI_ON ? { id: UPI_ID, name: UPI_NAME } : null,
      });
    }

    // Who am I (used to show the admin page)
    if (url.pathname === "/api/me" && req.method === "GET") {
      const user = await getUser(req);
      if (!user) return send(res, 401, { error: "Please log in" });
      return send(res, 200, { uid: user.uid, isAdmin: ADMIN_UIDS.includes(user.uid) });
    }

    // UPI top-up: user paid by QR and submits the UTR for checking
    if (url.pathname === "/api/topups/submit" && req.method === "POST") {
      if (!UPI_ON) return send(res, 503, { error: "UPI payments are not set up" });
      const user = await getUser(req);
      if (!user) return send(res, 401, { error: "Please log in" });
      if (user.firebase?.sign_in_provider === "anonymous") {
        return send(res, 403, { error: "Sign in with Google to buy coins" });
      }
      const { pack, utr, ref } = await readBody(req);
      const chosen = PACKS[pack];
      if (!chosen) return send(res, 400, { error: "Unknown coin pack" });
      const cleanUtr = String(utr || "").replace(/\s/g, "");
      if (!/^\d{12}$/.test(cleanUtr)) {
        return send(res, 400, { error: "UTR / UPI reference number must be 12 digits" });
      }

      const profile = (await db.collection("users").doc(user.uid).get()).data() || {};
      if (profile.country !== "IN") {
        return send(res, 403, { error: "UPI payment is available only in India" });
      }

      // The UTR is the document id, so the same payment can't be submitted twice
      try {
        await db.collection("topups").doc(cleanUtr).create({
          uid: user.uid, name: profile.name || "", email: profile.email || "",
          pack, coins: chosen.coins, amount: chosen.price, ref: String(ref || "").slice(0, 20),
          status: "pending", createdAt: FieldValue.serverTimestamp(),
        });
      } catch {
        return send(res, 409, { error: "This UTR has already been submitted" });
      }
      return send(res, 200, { ok: true });
    }

    // Admin: list pending UPI top-ups
    if (url.pathname === "/api/admin/topups" && req.method === "GET") {
      const user = await getUser(req);
      if (!user || !ADMIN_UIDS.includes(user.uid)) return send(res, 403, { error: "Admins only" });
      const snap = await db.collection("topups").where("status", "==", "pending").get();
      const items = snap.docs.map((d) => ({
        utr: d.id, ...d.data(), createdAt: d.data().createdAt?.toMillis?.() ?? null,
      }));
      return send(res, 200, { topups: items });
    }

    // Admin: approve or reject a UPI top-up after checking the bank app
    if (url.pathname === "/api/admin/topups/decide" && req.method === "POST") {
      const user = await getUser(req);
      if (!user || !ADMIN_UIDS.includes(user.uid)) return send(res, 403, { error: "Admins only" });
      const { utr, approve } = await readBody(req);
      const ref = db.collection("topups").doc(String(utr));

      const result = await db.runTransaction(async (t) => {
        const snap = await t.get(ref);
        if (!snap.exists) return { status: 404, error: "Top-up not found" };
        const tp = snap.data();
        if (tp.status !== "pending") return { status: 400, error: `Already ${tp.status}` };

        if (!approve) {
          t.update(ref, { status: "rejected", decidedBy: user.uid, decidedAt: FieldValue.serverTimestamp() });
          return { status: 200, ok: true };
        }
        t.update(ref, { status: "approved", decidedBy: user.uid, decidedAt: FieldValue.serverTimestamp() });
        t.update(db.collection("users").doc(tp.uid), { coins: FieldValue.increment(tp.coins) });
        t.set(db.collection("transactions").doc(), {
          uid: tp.uid, type: "purchase", method: "upi", pack: tp.pack, coins: tp.coins,
          amount: tp.amount, utr: snap.id, createdAt: FieldValue.serverTimestamp(),
        });
        return { status: 200, ok: true };
      });
      const { status, ...body } = result;
      return send(res, status, body);
    }

    // Developer-only: add coins without payment (when ALLOW_TEST_PURCHASES=true)
    if (url.pathname === "/api/coins/test-buy" && req.method === "POST") {
      if (!TEST_PURCHASES) return send(res, 403, { error: "Test purchases are off" });
      const user = await getUser(req);
      if (!user) return send(res, 401, { error: "Please log in" });
      if (user.firebase?.sign_in_provider === "anonymous") {
        return send(res, 403, { error: "Sign in with Google to buy coins" });
      }
      const { pack } = await readBody(req);
      const chosen = PACKS[pack];
      if (!chosen) return send(res, 400, { error: "Unknown coin pack" });

      const userRef = db.collection("users").doc(user.uid);
      await db.runTransaction(async (t) => {
        t.update(userRef, { coins: FieldValue.increment(chosen.coins) });
        t.set(db.collection("transactions").doc(), {
          uid: user.uid, type: "purchase", pack, coins: chosen.coins, test: true,
          createdAt: FieldValue.serverTimestamp(),
        });
      });
      return send(res, 200, { ok: true, added: chosen.coins });
    }

    // Step 1 of buying coins: create a Razorpay order
    if (url.pathname === "/api/coins/order" && req.method === "POST") {
      if (!PAYMENTS_ON) return send(res, 503, { error: "Payments are not set up yet" });
      const user = await getUser(req);
      if (!user) return send(res, 401, { error: "Please log in" });
      if (user.firebase?.sign_in_provider === "anonymous") {
        return send(res, 403, { error: "Sign in with Google to buy coins" });
      }
      const { pack } = await readBody(req);
      const chosen = PACKS[pack];
      if (!chosen) return send(res, 400, { error: "Unknown coin pack" });

      const amount = chosen.price * 100; // Razorpay uses paise
      const rzp = await fetch("https://api.razorpay.com/v1/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Basic " + Buffer.from(`${RZP_KEY_ID}:${RZP_SECRET}`).toString("base64"),
        },
        body: JSON.stringify({
          amount,
          currency: "INR",
          receipt: `c_${Date.now()}`,
          notes: { uid: user.uid, pack },
        }),
      });
      const order = await rzp.json();
      if (!rzp.ok) {
        console.error("Razorpay order error:", order);
        return send(res, 502, { error: "Payment service error. Try again." });
      }

      // Remember the order so we know what to credit after payment
      await db.collection("orders").doc(order.id).set({
        uid: user.uid, pack, coins: chosen.coins, amount, status: "created",
        createdAt: FieldValue.serverTimestamp(),
      });

      return send(res, 200, { orderId: order.id, amount, keyId: RZP_KEY_ID, coins: chosen.coins });
    }

    // Step 2 of buying coins: verify the payment and add the coins
    if (url.pathname === "/api/coins/verify" && req.method === "POST") {
      const user = await getUser(req);
      if (!user) return send(res, 401, { error: "Please log in" });

      const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = await readBody(req);
      if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
        return send(res, 400, { error: "Missing payment details" });
      }

      // Razorpay signs order_id|payment_id with your secret: check it is genuine
      const expected = crypto
        .createHmac("sha256", RZP_SECRET)
        .update(`${razorpay_order_id}|${razorpay_payment_id}`)
        .digest("hex");
      const a = Buffer.from(expected);
      const b = Buffer.from(String(razorpay_signature));
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return send(res, 400, { error: "Payment could not be verified" });
      }

      const orderRef = db.collection("orders").doc(razorpay_order_id);
      const userRef = db.collection("users").doc(user.uid);

      const result = await db.runTransaction(async (t) => {
        const order = await t.get(orderRef);
        if (!order.exists) return { status: 404, error: "Order not found" };
        const o = order.data();
        if (o.uid !== user.uid) return { status: 403, error: "Not your order" };
        if (o.status === "paid") return { status: 200, ok: true, added: 0 }; // already credited

        t.update(orderRef, { status: "paid", paymentId: razorpay_payment_id, paidAt: FieldValue.serverTimestamp() });
        t.update(userRef, { coins: FieldValue.increment(o.coins) });
        t.set(db.collection("transactions").doc(), {
          uid: user.uid, type: "purchase", pack: o.pack, coins: o.coins, amount: o.amount,
          orderId: razorpay_order_id, paymentId: razorpay_payment_id,
          createdAt: FieldValue.serverTimestamp(),
        });
        return { status: 200, ok: true, added: o.coins };
      });

      const { status, ...body } = result;
      return send(res, status, body);
    }

    // Creator switches their own live between free and premium
    if (url.pathname === "/api/live/premium" && req.method === "POST") {
      const user = await getUser(req);
      if (!user) return send(res, 401, { error: "Please log in" });

      const { premium, price } = await readBody(req);
      const cost = Number(price);
      if (premium && !(Number.isInteger(cost) && cost >= 1 && cost <= 10000)) {
        return send(res, 400, { error: "Price must be between 1 and 10,000 coins" });
      }

      const now = Date.now();
      if (now - (lastPremiumSwitch.get(user.uid) || 0) < 5000) {
        return send(res, 429, { error: "Please wait a few seconds before changing again" });
      }
      lastPremiumSwitch.set(user.uid, now);

      const liveRef = db.collection("lives").doc(user.uid);
      const live = await liveRef.get();
      if (!live.exists) return send(res, 404, { error: "You are not live" });

      if (!premium) {
        await liveRef.update({ premium: false, price: 0 });
      } else if (live.data().premium) {
        await liveRef.update({ price: cost }); // only the price changes: people who paid keep access
      } else {
        await liveRef.update({ premium: true, price: cost, premiumSession: now }); // new session: everyone pays
      }
      return send(res, 200, { ok: true });
    }

    // Follow or unfollow a creator
    if (url.pathname === "/api/follow" && req.method === "POST") {
      const user = await getUser(req);
      if (!user) return send(res, 401, { error: "Please log in" });
      if (user.firebase?.sign_in_provider === "anonymous") {
        return send(res, 403, { error: "Sign in with Google to follow creators" });
      }
      const { creatorId, follow } = await readBody(req);
      if (!creatorId || creatorId === user.uid) return send(res, 400, { error: "Invalid creator" });

      const creatorRef = db.collection("users").doc(creatorId);
      const followRef = db.collection("users").doc(user.uid).collection("following").doc(creatorId);

      const result = await db.runTransaction(async (t) => {
        const [creator, existing] = await Promise.all([t.get(creatorRef), t.get(followRef)]);
        if (!creator.exists || creator.data().banned) return { status: 404, error: "Creator not found" };
        const c = creator.data();
        let count = c.followers || 0;

        if (follow && !existing.exists) {
          count += 1;
          t.set(followRef, {
            name: c.name || "", photo: c.photo || "", country: c.country || "",
            createdAt: FieldValue.serverTimestamp(),
          });
          t.update(creatorRef, { followers: count });
        } else if (!follow && existing.exists) {
          count = Math.max(0, count - 1);
          t.delete(followRef);
          t.update(creatorRef, { followers: count });
        }
        return { status: 200, ok: true, following: !!follow, followers: count };
      });

      // Keep the number on their live card up to date (ignored if they aren't live)
      if (result.status === 200) {
        await db.collection("lives").doc(creatorId).update({ followers: result.followers }).catch(() => {});
      }
      const { status, ...body } = result;
      return send(res, status, body);
    }

    // ================= Photo galleries =================
    // Create an empty gallery (free or locked by coins). The price can't be changed later.
    if (url.pathname === "/api/gallery/create" && req.method === "POST") {
      const ctx = await requireCreator(req, res);
      if (!ctx) return;
      const { user, me } = ctx;
      const { title, price, cover, tiny } = await readBody(req);
      const t = String(title || "").trim().slice(0, 60);
      const cost = Number(price || 0);
      if (!t) return send(res, 400, { error: "Please add a title" });
      if (!Number.isInteger(cost) || cost < 0 || cost > 10000) return send(res, 400, { error: "Price must be 0 to 10,000 coins" });
      if (!isJpegDataUrl(tiny, 6000)) return send(res, 400, { error: "Missing preview picture" });
      if (cost === 0 && !isJpegDataUrl(cover, 80000)) return send(res, 400, { error: "Missing cover picture" });

      const now = Date.now();
      if (now - (lastGalleryCreate.get(user.uid) || 0) < 5000) return send(res, 429, { error: "Please wait a few seconds" });
      lastGalleryCreate.set(user.uid, now);

      const mine = await db.collection("galleries").where("owner", "==", user.uid).count().get();
      if (mine.data().count >= 20) return send(res, 400, { error: "You can have up to 20 galleries" });

      const ref = db.collection("galleries").doc();
      await ref.set({
        owner: user.uid, ownerName: me.name || "", country: me.country || "",
        title: t, price: cost, photoCount: 0, unlocks: 0, tiny,
        ...(cost === 0 ? { cover } : {}), // locked galleries only show a tiny blurred preview
        createdAt: FieldValue.serverTimestamp(),
      });
      return send(res, 200, { id: ref.id });
    }

    // Add one photo to your gallery
    if (url.pathname === "/api/gallery/photo" && req.method === "POST") {
      const ctx = await requireCreator(req, res);
      if (!ctx) return;
      const { galleryId, data } = await readBody(req);
      if (!galleryId) return send(res, 400, { error: "galleryId is required" });
      if (!isJpegDataUrl(data, 400000)) return send(res, 400, { error: "Photo is too large or not a JPEG" });

      const ref = db.collection("galleries").doc(galleryId);
      const result = await db.runTransaction(async (t) => {
        const g = await t.get(ref);
        if (!g.exists || g.data().owner !== ctx.user.uid) return { status: 403, error: "Not your gallery" };
        const count = g.data().photoCount || 0;
        if (count >= 40) return { status: 400, error: "A gallery can hold up to 40 photos" };
        t.set(ref.collection("photos").doc(), { data, order: Date.now(), createdAt: FieldValue.serverTimestamp() });
        t.update(ref, { photoCount: count + 1 });
        return { status: 200, ok: true, photoCount: count + 1 };
      });
      const { status, ...body } = result;
      return send(res, status, body);
    }

    // Remove one photo from your gallery
    if (url.pathname === "/api/gallery/photo/delete" && req.method === "POST") {
      const user = await getUser(req);
      if (!user) return send(res, 401, { error: "Please log in" });
      const { galleryId, photoId } = await readBody(req);
      if (!galleryId || !photoId) return send(res, 400, { error: "Missing details" });
      const ref = db.collection("galleries").doc(galleryId);
      const result = await db.runTransaction(async (t) => {
        const g = await t.get(ref);
        if (!g.exists || g.data().owner !== user.uid) return { status: 403, error: "Not your gallery" };
        const photoRef = ref.collection("photos").doc(photoId);
        const p = await t.get(photoRef);
        if (!p.exists) return { status: 404, error: "Photo not found" };
        t.delete(photoRef);
        t.update(ref, { photoCount: Math.max(0, (g.data().photoCount || 1) - 1) });
        return { status: 200, ok: true };
      });
      const { status, ...body } = result;
      return send(res, status, body);
    }

    // Delete a whole gallery (the owner, or an admin)
    if (url.pathname === "/api/gallery/delete" && req.method === "POST") {
      const user = await getUser(req);
      if (!user) return send(res, 401, { error: "Please log in" });
      const { galleryId } = await readBody(req);
      if (!galleryId) return send(res, 400, { error: "galleryId is required" });
      const ref = db.collection("galleries").doc(galleryId);
      const g = await ref.get();
      if (!g.exists) return send(res, 404, { error: "Gallery not found" });
      if (g.data().owner !== user.uid && !ADMIN_UIDS.includes(user.uid)) return send(res, 403, { error: "Not allowed" });
      await db.recursiveDelete(ref);
      const acc = await db.collection("gallery_access").where("galleryId", "==", galleryId).get();
      for (let i = 0; i < acc.docs.length; i += 400) {
        const batch = db.batch();
        acc.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
      return send(res, 200, { ok: true });
    }

    // Unlock a locked gallery with coins: viewer pays, creator earns
    if (url.pathname === "/api/gallery/unlock" && req.method === "POST") {
      const user = await getUser(req);
      if (!user) return send(res, 401, { error: "Please log in" });
      if (user.firebase?.sign_in_provider === "anonymous") {
        return send(res, 403, { error: "Sign in with Google to unlock galleries" });
      }
      const { galleryId } = await readBody(req);
      if (!galleryId) return send(res, 400, { error: "galleryId is required" });

      const gRef = db.collection("galleries").doc(galleryId);
      const viewerRef = db.collection("users").doc(user.uid);
      const accessRef = db.collection("gallery_access").doc(`${user.uid}_${galleryId}`);

      const result = await db.runTransaction(async (t) => {
        const [g, viewer, access] = await Promise.all([t.get(gRef), t.get(viewerRef), t.get(accessRef)]);
        if (!g.exists) return { status: 404, error: "Gallery not found" };
        const gd = g.data();
        if (gd.price === 0 || gd.owner === user.uid || access.exists) return { status: 200, ok: true, charged: 0 };
        const coins = viewer.data()?.coins ?? 0;
        if (coins < gd.price) return { status: 402, error: `Not enough coins. You need ${gd.price}, you have ${coins}.` };

        t.update(viewerRef, { coins: FieldValue.increment(-gd.price) });
        t.update(db.collection("users").doc(gd.owner), {
          earnings: FieldValue.increment(gd.price),
          earningsPaise: FieldValue.increment(gd.price * CREATOR_PAISE_PER_COIN),
        });
        t.set(accessRef, { viewer: user.uid, galleryId, paidAt: FieldValue.serverTimestamp() });
        t.update(gRef, { unlocks: FieldValue.increment(1) });
        t.set(db.collection("transactions").doc(), {
          uid: user.uid, type: "gallery_entry", galleryId, coins: -gd.price, createdAt: FieldValue.serverTimestamp(),
        });
        t.set(db.collection("transactions").doc(), {
          uid: gd.owner, type: "gallery_earning", galleryId, from: user.uid, coins: gd.price, createdAt: FieldValue.serverTimestamp(),
        });
        return { status: 200, ok: true, charged: gd.price };
      });
      const { status, ...body } = result;
      return send(res, status, body);
    }

    // Admin: latest galleries (to remove inappropriate ones)
    if (url.pathname === "/api/admin/galleries" && req.method === "GET") {
      if (!(await requireAdmin(req, res))) return;
      const snap = await db.collection("galleries").orderBy("createdAt", "desc").limit(100).get();
      const galleries = snap.docs.map((d) => {
        const g = d.data();
        return { id: d.id, title: g.title, owner: g.owner, ownerName: g.ownerName, price: g.price, photoCount: g.photoCount, unlocks: g.unlocks || 0 };
      });
      return send(res, 200, { galleries });
    }

    // Viewer heartbeat: "I am watching this live" (sent every 25 seconds by the app)
    if (url.pathname === "/api/live/ping" && req.method === "POST") {
      const user = await getUser(req);
      if (!user) return send(res, 401, { error: "Please log in" });
      const { roomId } = await readBody(req);
      if (typeof roomId !== "string" || !roomId || roomId.length > 60 || roomId === user.uid) {
        return send(res, 400, { error: "Invalid room" });
      }
      const key = `${user.uid}:${roomId}`;
      const now = Date.now();
      if (now - (lastPing.get(key) || 0) < 8000) return send(res, 200, { viewers: presenceCount(roomId) });
      lastPing.set(key, now);
      if (!presence.has(roomId) && presence.size >= 2000) return send(res, 429, { error: "Busy" });
      if (!presence.has(roomId)) presence.set(roomId, new Map());
      const room = presence.get(roomId);
      const isNew = !room.has(user.uid);
      room.set(user.uid, now);
      if (isNew && now - (lastJoinNote.get(roomId) || 0) > 1500) {
        lastJoinNote.set(roomId, now);
        announceJoin(roomId, user.uid);
      }
      return send(res, 200, { viewers: maybeWriteViewers(roomId) });
    }

    // Viewer left the live
    if (url.pathname === "/api/live/leave" && req.method === "POST") {
      const user = await getUser(req);
      if (!user) return send(res, 401, { error: "Please log in" });
      const { roomId } = await readBody(req);
      if (typeof roomId === "string") {
        presence.get(roomId)?.delete(user.uid);
        lastPing.delete(`${user.uid}:${roomId}`);
        maybeWriteViewers(roomId);
      }
      return send(res, 200, { ok: true });
    }

    // Report a live
    if (url.pathname === "/api/report" && req.method === "POST") {
      const user = await getUser(req);
      if (!user) return send(res, 401, { error: "Please log in" });
      const { roomId, reason, note, galleryId } = await readBody(req);
      if (!roomId || roomId === user.uid) return send(res, 400, { error: "Invalid report" });
      if (!REPORT_REASONS.includes(reason)) return send(res, 400, { error: "Please choose a reason" });

      const now = Date.now();
      if (now - (lastReport.get(user.uid) || 0) < 15000) {
        return send(res, 429, { error: "Please wait a moment before reporting again" });
      }
      lastReport.set(user.uid, now);

      const [live, creator] = await Promise.all([
        db.collection("lives").doc(roomId).get(),
        db.collection("users").doc(roomId).get(),
      ]);
      // One report per person per creator (a new one replaces the old)
      await db.collection("reports").doc(`${roomId}_${user.uid}`).set({
        roomId,
        creatorName: creator.data()?.name || live.data()?.name || "Unknown",
        reporter: user.uid,
        reason,
        galleryId: galleryId ? String(galleryId).slice(0, 40) : null,
        note: (galleryId ? `[Gallery ${String(galleryId).slice(0, 40)}] ` : "") + String(note || "").slice(0, 300),
        status: "open",
        createdAt: FieldValue.serverTimestamp(),
      });
      return send(res, 200, { ok: true });
    }

    // Admin: open reports, grouped by creator
    if (url.pathname === "/api/admin/reports" && req.method === "GET") {
      if (!(await requireAdmin(req, res))) return;
      const snap = await db.collection("reports").where("status", "==", "open").get();
      const groups = {};
      for (const d of snap.docs) {
        const r = d.data();
        const g = (groups[r.roomId] ??= { roomId: r.roomId, creatorName: r.creatorName, count: 0, reasons: {}, notes: [], latest: 0 });
        g.count++;
        g.reasons[r.reason] = (g.reasons[r.reason] || 0) + 1;
        if (r.note && g.notes.length < 3) g.notes.push(r.note);
        g.latest = Math.max(g.latest, r.createdAt?.toMillis?.() ?? 0);
      }
      const list = Object.values(groups).sort((a, b) => b.count - a.count);
      const liveNow = await Promise.all(list.map((g) => db.collection("lives").doc(g.roomId).get()));
      list.forEach((g, i) => (g.live = liveNow[i].exists));
      return send(res, 200, { reports: list });
    }

    // Admin: act on all open reports about one creator
    if (url.pathname === "/api/admin/reports/resolve" && req.method === "POST") {
      const admin = await requireAdmin(req, res);
      if (!admin) return;
      const { roomId, action } = await readBody(req);
      if (!roomId || !["dismiss", "end", "ban"].includes(action)) return send(res, 400, { error: "Invalid action" });
      if (ADMIN_UIDS.includes(roomId)) return send(res, 400, { error: "Can't act on an admin" });

      if (action === "end") await endLive(roomId);
      if (action === "ban") await setBan(roomId, true);

      const open = await db.collection("reports").where("roomId", "==", roomId).where("status", "==", "open").get();
      const batch = db.batch();
      open.docs.forEach((d) =>
        batch.update(d.ref, { status: action === "dismiss" ? "dismissed" : "actioned", action, decidedBy: admin.uid, decidedAt: FieldValue.serverTimestamp() })
      );
      await batch.commit();
      return send(res, 200, { ok: true });
    }

    // Admin: everyone live right now
    if (url.pathname === "/api/admin/lives" && req.method === "GET") {
      if (!(await requireAdmin(req, res))) return;
      const snap = await db.collection("lives").get();
      const lives = snap.docs.map((d) => ({
        roomId: d.id, name: d.data().name, premium: !!d.data().premium, price: d.data().price || 0,
        viewers: d.data().viewers || 0,
        startedAt: d.data().startedAt?.toMillis?.() ?? null,
      }));
      return send(res, 200, { lives });
    }

    // Admin: end a live, ban or unban an account
    if (url.pathname === "/api/admin/live/end" && req.method === "POST") {
      if (!(await requireAdmin(req, res))) return;
      const { roomId } = await readBody(req);
      if (!roomId) return send(res, 400, { error: "roomId is required" });
      await endLive(roomId);
      return send(res, 200, { ok: true });
    }
    if (url.pathname === "/api/admin/ban" && req.method === "POST") {
      if (!(await requireAdmin(req, res))) return;
      const { uid, ban } = await readBody(req);
      if (!uid || ADMIN_UIDS.includes(uid)) return send(res, 400, { error: "Invalid account" });
      await setBan(uid, ban !== false);
      return send(res, 200, { ok: true });
    }

    // Payout settings (shown in the wallet)
    if (url.pathname === "/api/payouts/info" && req.method === "GET") {
      return send(res, 200, { paisePerCoin: CREATOR_PAISE_PER_COIN, minPaise: MIN_PAYOUT_PAISE });
    }

    // Creator asks to withdraw their earnings to UPI
    if (url.pathname === "/api/payouts/request" && req.method === "POST") {
      const user = await getUser(req);
      if (!user) return send(res, 401, { error: "Please log in" });
      if (user.firebase?.sign_in_provider === "anonymous") {
        return send(res, 403, { error: "Sign in with Google first" });
      }
      const { upiId } = await readBody(req);
      const upi = String(upiId || "").trim();
      if (!/^[\w.\-]{2,256}@[a-zA-Z]{2,64}$/.test(upi)) {
        return send(res, 400, { error: "Enter a valid UPI ID, like name@okaxis" });
      }

      const userRef = db.collection("users").doc(user.uid);
      const payoutRef = db.collection("payouts").doc();

      const result = await db.runTransaction(async (t) => {
        const snap = await t.get(userRef);
        const balance = snap.data()?.earningsPaise ?? 0;
        if (balance < MIN_PAYOUT_PAISE) {
          return { status: 400, error: `Minimum withdrawal is ₹${MIN_PAYOUT_PAISE / 100}.` };
        }
        // Move the whole balance into a pending payout
        t.update(userRef, { earningsPaise: FieldValue.increment(-balance) });
        t.set(payoutRef, {
          uid: user.uid, name: snap.data()?.name || "", email: snap.data()?.email || "",
          amountPaise: balance, upiId: upi, status: "pending",
          createdAt: FieldValue.serverTimestamp(),
        });
        return { status: 200, ok: true, amountPaise: balance };
      });

      const { status, ...body } = result;
      return send(res, status, body);
    }

    // Gift catalogue
    if (url.pathname === "/api/gifts" && req.method === "GET") {
      return send(res, 200, { gifts: GIFTS });
    }

    // Send a gift: viewer pays coins, creator earns them, everyone sees it
    if (url.pathname === "/api/live/gift" && req.method === "POST") {
      const user = await getUser(req);
      if (!user) return send(res, 401, { error: "Please log in" });
      if (user.firebase?.sign_in_provider === "anonymous") {
        return send(res, 403, { error: "Sign in with Google to send gifts" });
      }
      const { roomId, gift } = await readBody(req);
      const g = GIFTS[gift];
      if (!g) return send(res, 400, { error: "Unknown gift" });
      if (!giftRateOk(user.uid)) return send(res, 429, { error: "Slow down a little. Gifts are limited to a few per second." });
      if (!roomId || roomId === user.uid) return send(res, 400, { error: "Invalid room" });

      const liveRef = db.collection("lives").doc(roomId);
      const viewerRef = db.collection("users").doc(user.uid);
      const creatorRef = db.collection("users").doc(roomId);
      const accessRef = db.collection("access").doc(`${roomId}_${user.uid}`);
      const eventRef = liveRef.collection("events").doc();

      const result = await db.runTransaction(async (t) => {
        const [live, viewer, access] = await Promise.all([t.get(liveRef), t.get(viewerRef), t.get(accessRef)]);
        if (!live.exists) return { status: 404, error: "This live has ended" };
        const l = live.data();
        if (l.premium && (!access.exists || access.data().session !== liveSession(l))) {
          return { status: 403, error: "Join this premium live first" };
        }
        const v = viewer.data() || {};
        if ((v.coins ?? 0) < g.coins) {
          return { status: 402, error: `Not enough coins for ${g.name} (${g.coins}).` };
        }

        t.update(viewerRef, { coins: FieldValue.increment(-g.coins) });
        t.update(creatorRef, {
          earnings: FieldValue.increment(g.coins),
          earningsPaise: FieldValue.increment(g.coins * CREATOR_PAISE_PER_COIN),
        });
        t.set(eventRef, {
          type: "gift", gift, emoji: g.emoji, giftName: g.name, coins: g.coins,
          tier: g.tier, effect: g.effect || null,
          from: user.uid, fromName: v.name || "Someone",
          createdAt: FieldValue.serverTimestamp(),
        });
        t.set(db.collection("transactions").doc(), {
          uid: user.uid, type: "gift_sent", roomId, gift, coins: -g.coins,
          createdAt: FieldValue.serverTimestamp(),
        });
        t.set(db.collection("transactions").doc(), {
          uid: roomId, type: "gift_received", from: user.uid, gift, coins: g.coins,
          createdAt: FieldValue.serverTimestamp(),
        });
        return { status: 200, ok: true };
      });

      const { status, ...body } = result;
      return send(res, status, body);
    }

    // Chat message in a live
    if (url.pathname === "/api/live/chat" && req.method === "POST") {
      const user = await getUser(req);
      if (!user) return send(res, 401, { error: "Please log in" });

      const { roomId, text } = await readBody(req);
      const clean = String(text || "").trim().slice(0, 200);
      if (!roomId || !clean) return send(res, 400, { error: "Empty message" });

      const now = Date.now();
      if (now - (lastChat.get(user.uid) || 0) < 2000) {
        return send(res, 429, { error: "Slow down a little" });
      }
      lastChat.set(user.uid, now);

      const liveRef = db.collection("lives").doc(roomId);
      const [live, profile] = await Promise.all([
        liveRef.get(),
        db.collection("users").doc(user.uid).get(),
      ]);
      if (!live.exists) return send(res, 404, { error: "This live has ended" });
      const l = live.data();

      // In premium lives, only the creator and paid viewers can chat
      if (l.premium && roomId !== user.uid) {
        const access = await db.collection("access").doc(`${roomId}_${user.uid}`).get();
        if (!access.exists || access.data().session !== liveSession(l)) {
          return send(res, 403, { error: "Join this premium live first" });
        }
      }

      await liveRef.collection("events").add({
        type: "chat",
        text: clean,
        from: user.uid,
        fromName: profile.data()?.name || "Someone",
        isHost: roomId === user.uid,
        createdAt: FieldValue.serverTimestamp(),
      });
      return send(res, 200, { ok: true });
    }

    // Anything that isn't /api is the app itself
    if (req.method === "GET" && !url.pathname.startsWith("/api/") && serveApp(url, res)) return;

    send(res, 404, { error: "Not found" });
  } catch (err) {
    console.error(err);
    send(res, 500, { error: err.message });
  }
}).listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
