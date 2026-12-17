// Gives test coins to one of YOUR accounts, so you can test gifts, premium lives and galleries.
// Run from the project folder:
//   node --env-file=.env give-coins.mjs you@gmail.com 500
//
// NOTE: this changes the same database as your online app. Use it only on your own test accounts.
import { readFileSync } from "node:fs";
import { initializeApp, cert } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

const [email, amountText] = process.argv.slice(2);
const amount = Number(amountText);
if (!email || !Number.isInteger(amount) || amount < 1 || amount > 100000) {
  console.error("Usage: node --env-file=.env give-coins.mjs you@gmail.com 500   (amount 1 to 100000)");
  process.exit(1);
}

const sa = JSON.parse(
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON || readFileSync(process.env.FIREBASE_SERVICE_ACCOUNT, "utf8")
);
initializeApp({ credential: cert(sa) });
const auth = getAuth();
const db = getFirestore();

const user = await auth.getUserByEmail(email).catch(() => null);
if (!user) {
  console.error(`No account found for ${email}. Log in to the app with it once first.`);
  process.exit(1);
}

const ref = db.collection("users").doc(user.uid);
const balance = await db.runTransaction(async (t) => {
  const snap = await t.get(ref);
  if (!snap.exists) throw new Error("This account has no profile yet. Open the app with it once.");
  const next = (snap.data().coins || 0) + amount;
  t.update(ref, { coins: FieldValue.increment(amount) });
  t.set(db.collection("transactions").doc(), {
    uid: user.uid, type: "purchase", method: "admin_grant", coins: amount, test: true,
    createdAt: FieldValue.serverTimestamp(),
  });
  return next;
});
console.log(`Added ${amount} test coins to ${email}. New balance: ${balance}`);
process.exit(0);
