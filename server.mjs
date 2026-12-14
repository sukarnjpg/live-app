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
const UPI_NAME = process.env.UPI_NAME || "Live app";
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
  rose: { name: "Rose", emoji: "🌹", coins: 1 },
  heart: { name: "Heart", emoji: "💖", coins: 5 },
  star: { name: "Star", emoji: "🌟", coins: 20 },
  crown: { name: "Crown", emoji: "👑", coins: 100 },
};

// Simple chat spam protection: one message per 2 seconds per user
const lastChat = new Map();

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
    return await adminAuth.verifyIdToken(header.slice(7));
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
      } else if (channel !== user.uid) {
        const live = await db.collection("lives").doc(channel).get();
        if (!live.exists) return send(res, 404, { error: "This live has ended" });
        const l = live.data();
        if (l.premium) {
          const access = await db.collection("access").doc(`${channel}_${user.uid}`).get();
          const session = l.startedAt?.toMillis?.();
          if (!access.exists || access.data().session !== session) {
            return send(res, 402, { error: "premium", price: l.price });
          }
        }
      }

      const role = isHost ? RtcRole.PUBLISHER : RtcRole.SUBSCRIBER;
      const validFor = 60 * 60;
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
        const session = l.startedAt?.toMillis?.();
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
        if (l.premium && (!access.exists || access.data().session !== l.startedAt?.toMillis?.())) {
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
        if (!access.exists || access.data().session !== l.startedAt?.toMillis?.()) {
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
