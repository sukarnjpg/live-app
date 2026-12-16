export default function Splash({ label = "" }) {
  return (
    <div className="splash" role="status" aria-live="polite">
      <img className="splash-logo" src="/icon-192.png" alt="" />
      <div className="splash-spinner" />
      {label && <p className="splash-label">{label}</p>}
    </div>
  );
}
