import { useEffect, useState } from "react";
import {
  onAuthStateChanged, signInWithPopup, signInAnonymously, linkWithPopup, signOut,
} from "firebase/auth";
import { doc, getDoc, setDoc, updateDoc, onSnapshot, serverTimestamp } from "firebase/firestore";
import { auth, db, googleProvider } from "./firebase";
import Home from "./Home";
import LiveRoom from "./LiveRoom";
import Wallet from "./Wallet";
import Admin from "./Admin";
import Profile from "./Profile";
import AgeGate from "./AgeGate";
import GalleryView from "./GalleryView";
import Splash from "./Splash";
import { guessCountry } from "./countries";
import "./App.css";

export default function App() {
  const [user, setUser] = useState(null);     // Firebase login info
  const [profile, setProfile] = useState(null); // our users/{uid} document
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showWallet, setShowWallet] = useState(false);
  const [showAdmin, setShowAdmin] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [galleryId, setGalleryId] = useState(null);
  const [isAdmin, setIsAdmin] = useState(false);

  // Ask the server if this user is an admin (to show the Admin button)
  useEffect(() => {
    if (!user || user.isAnonymous) return setIsAdmin(false);
    user.getIdToken()
      .then((t) => fetch("/api/me", { headers: { Authorization: `Bearer ${t}` } }))
      .then((r) => r.json())
      .then((d) => setIsAdmin(!!d.isAdmin))
      .catch(() => setIsAdmin(false));
  }, [user]);
  const [room, setRoom] = useState(null); // { mode, roomId, host } when inside a live

  useEffect(() => {
    let stopProfile = () => {};

    const stopAuth = onAuthStateChanged(auth, async (u) => {
      stopProfile();
      setUser(u);
      setProfile(null);

      try {
      if (u) {
        const ref = doc(db, "users", u.uid);
        // First login: create the profile with 0 coins
        const snap = await getDoc(ref);
        if (!snap.exists()) {
          await setDoc(ref, {
            name: u.isAnonymous ? `Guest ${u.uid.slice(0, 4)}` : u.displayName || "User",
            email: u.email || null,
            photo: u.photoURL || "",
            isGuest: u.isAnonymous,
            country: guessCountry(),
            coins: 0,
            createdAt: serverTimestamp(),
          });
        }
        // Older profiles without a country get a best guess (they can change it in Wallet)
        else if (!snap.data().country) {
          await updateDoc(ref, { country: guessCountry() });
        }
        // Keep the profile (and coin balance) updated live
        stopProfile = onSnapshot(
          ref,
          (s) => setProfile(s.data()),
          (err) => setError("Could not load your profile: " + err.message)
        );
      }
      } catch (err) {
        console.error(err);
        setError("Could not load your profile: " + err.message);
      } finally {
        setLoading(false);
      }
    });

    return () => { stopAuth(); stopProfile(); };
  }, []);

  async function login() {
    setError("");
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      console.error(err);
      setError(
        err.code === "auth/user-disabled"
          ? "This account has been suspended for breaking the community rules."
          : "Login failed: " + err.message
      );
    }
  }

  async function loginAsGuest() {
    setError("");
    try {
      await signInAnonymously(auth);
    } catch (err) {
      console.error(err);
      setError("Guest login failed: " + err.message);
    }
  }

  // Guest → Google: keeps the same account, so coins and history stay
  async function upgradeToGoogle() {
    setError("");
    try {
      const result = await linkWithPopup(auth.currentUser, googleProvider);
      const u = result.user;
      await updateDoc(doc(db, "users", u.uid), {
        name: u.displayName || "User",
        email: u.email || null,
        photo: u.photoURL || "",
        isGuest: false,
      });
    } catch (err) {
      console.error(err);
      if (err.code === "auth/credential-already-in-use") {
        setError("This Google account already has a profile. Log out and use Continue with Google.");
      } else {
        setError("Could not link Google: " + err.message);
      }
    }
  }

  if (loading) return <Splash />;

  if (!user) {
    return (
      <div className="login">
        <img className="login-logo" src="/noxiva-logo.webp" alt="Noxiva Live" width="1100" height="614" />
        <p>Live video from creators. Watching is free, and premium lives open with coins.</p>
        <button onClick={login}>Continue with Google</button>
        <button className="link" onClick={loginAsGuest}>Continue as guest</button>
        {error && <p className="error">{error}</p>}
      </div>
    );
  }

  // Wait for the profile, then ask every new account to confirm they are 18+
  if (!profile) {
    return error ? <p className="error center">{error}</p> : <Splash />;
  }
  if (!profile.ageConfirmed) {
    return <AgeGate uid={user.uid} onDecline={() => signOut(auth)} />;
  }

  return (
    <div>
      <header className="topbar">
        <span className="brand">NOXIVA<small>.LIVE</small></span>
        <button className="me" onClick={() => { setShowProfile(true); setShowWallet(false); setShowAdmin(false); }}>
          {profile?.photo ? <img src={profile.photo} alt="" /> : <span className="me-dot">{profile?.name?.[0]}</span>}
          <span className="name">{profile?.name}</span>
        </button>
        {isAdmin && <button onClick={() => setShowAdmin(true)}>Admin</button>}
        <button className="coins" onClick={() => setShowWallet(true)}>
          🪙 {profile?.coins ?? 0}
        </button>
        {user.isAnonymous && <button onClick={upgradeToGoogle}>Sign in with Google</button>}
        <button onClick={() => signOut(auth)}>Log out</button>
      </header>
      {error && <p className="error center">{error}</p>}
      <div
        className="view"
        key={galleryId ? "gallery" : showProfile ? "profile" : showAdmin ? "admin" : showWallet ? "wallet" : room ? "room" : "home"}
      >
      {galleryId ? (
        <GalleryView
          gid={galleryId}
          uid={user.uid}
          isGuest={user.isAnonymous}
          coins={profile?.coins ?? 0}
          onClose={() => setGalleryId(null)}
          onOpenWallet={() => { setGalleryId(null); setShowWallet(true); }}
        />
      ) : showProfile ? (
        <Profile
          uid={user.uid}
          profile={profile}
          isGuest={user.isAnonymous}
          onClose={() => setShowProfile(false)}
          onOpenGallery={(id) => { setShowProfile(false); setGalleryId(id); }}
        />
      ) : showAdmin ? (
        <Admin onClose={() => setShowAdmin(false)} />
      ) : showWallet ? (
        <Wallet
          coins={profile?.coins ?? 0}
          earnings={profile?.earnings ?? 0}
          earningsPaise={profile?.earningsPaise ?? 0}
          country={profile?.country}
          uid={user.uid}
          isGuest={user.isAnonymous}
          onClose={() => setShowWallet(false)}
        />
      ) : room ? (
        <LiveRoom
          mode={room.mode}
          roomId={room.roomId}
          host={room.host}
          uid={user.uid}
          isGuest={user.isAnonymous}
          coins={profile?.coins ?? 0}
          onExit={() => setRoom(null)}
          onOpenWallet={() => setShowWallet(true)}
        />
      ) : (
        <Home
          onOpenGallery={setGalleryId}
          uid={user.uid}
          isGuest={user.isAnonymous}
          myCountry={profile?.country}
          onGoLive={({ premium, price }) =>
            setRoom({
              mode: "host",
              roomId: user.uid,
              host: {
                name: profile?.name, photo: profile?.photo, thumb: profile?.thumb,
                country: profile?.country, followers: profile?.followers || 0, premium, price,
              },
            })
          }
          onWatch={(live) =>
            setRoom({
              mode: "viewer",
              roomId: live.id,
              host: { name: live.name, photo: live.photo, premium: live.premium, price: live.price },
            })
          }
        />
      )}
      </div>
    </div>
  );
}
