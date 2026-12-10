// Falling snow, CSS-only.
//
// No canvas and no requestAnimationFrame: a particle loop is exactly the kind
// of thing that costs frames and battery on the low-end Android phones most of
// this app's traffic comes from. These are transform-and-opacity keyframes,
// which the compositor handles without touching layout or the main thread.
//
// Hidden entirely under prefers-reduced-motion and on small screens — see
// .snowfall in globals.css.

/** Spread, size, speed and delay, hand-set so the fall never looks banded. */
const FLAKES: ReadonlyArray<{
  left: number;
  size: number;
  duration: number;
  delay: number;
  drift: number;
}> = [
  { left: 4, size: 6, duration: 14, delay: 0, drift: 18 },
  { left: 11, size: 3, duration: 19, delay: 5, drift: -12 },
  { left: 18, size: 5, duration: 16, delay: 9, drift: 24 },
  { left: 26, size: 2, duration: 22, delay: 2, drift: -8 },
  { left: 33, size: 7, duration: 13, delay: 11, drift: 14 },
  { left: 41, size: 4, duration: 18, delay: 6, drift: -20 },
  { left: 48, size: 3, duration: 21, delay: 14, drift: 10 },
  { left: 56, size: 6, duration: 15, delay: 3, drift: -16 },
  { left: 63, size: 2, duration: 23, delay: 8, drift: 22 },
  { left: 71, size: 5, duration: 17, delay: 12, drift: -10 },
  { left: 78, size: 3, duration: 20, delay: 1, drift: 16 },
  { left: 85, size: 7, duration: 14, delay: 16, drift: -22 },
  { left: 92, size: 4, duration: 19, delay: 7, drift: 12 },
  { left: 97, size: 5, duration: 16, delay: 13, drift: -14 },
];

export function Snowfall({ className = "" }: { readonly className?: string }) {
  return (
    <div className={`snowfall ${className}`} aria-hidden>
      {FLAKES.map((flake, index) => (
        <span
          key={index}
          className="snowflake"
          style={
            {
              left: `${flake.left}%`,
              width: `${flake.size}px`,
              height: `${flake.size}px`,
              animationDuration: `${flake.duration}s`,
              animationDelay: `-${flake.delay}s`,
              "--drift": `${flake.drift}px`,
            } as React.CSSProperties
          }
        />
      ))}
    </div>
  );
}
