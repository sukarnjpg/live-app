import { useEffect, useState } from "react";

// Plays one gift animation at a time. Files live in /public/gifts/<giftId>.webm (+ .mov for iPhone).
// Without a file the gift flies up as a big emoji instead.
export default function GiftOverlay({ queue, onDone }) {
  const current = queue[0];
  const [failedId, setFailedId] = useState(null);
  const failed = failedId === current?.id;

  // safety: a broken file never blocks the queue
  useEffect(() => {
    if (!current) return;
    const t = setTimeout(() => onDone(current.id), 6000);
    return () => clearTimeout(t);
  }, [current, onDone]);

  if (!current) return null;
  const file = `/gifts/${current.gift}`;

  return (
    <div className="gift-overlay" key={current.id}>
      {!failed ? (
        <video autoPlay muted playsInline onEnded={() => onDone(current.id)}>
          <source src={`${file}.mov`} type='video/quicktime; codecs="hvc1"' />
          <source src={`${file}.webm`} type="video/webm" onError={() => setFailedId(current.id)} />
        </video>
      ) : (
        <div className="gift-emoji-fly" onAnimationEnd={() => onDone(current.id)}>
          {current.emoji}
        </div>
      )}
      <div className="gift-from">
        {current.fromName} sent {current.emoji} {current.giftName}
      </div>
    </div>
  );
}
