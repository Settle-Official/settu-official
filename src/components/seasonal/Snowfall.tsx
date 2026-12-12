// Falling snow, CSS-only.
//
// No canvas and no requestAnimationFrame: a particle loop is exactly the kind
// of thing that costs frames and battery on the low-end Android phones most of
// this app's traffic comes from. These are transform-and-opacity keyframes,
// which the compositor handles without touching layout or the main thread.
//
// Hidden entirely under prefers-reduced-motion, and thinned to every fourth
// flake on phones — see .snowfall in globals.css.

/**
 * Spread, size, speed, delay and sideways drift per flake.
 *
 * Generated rather than hand-written at this count, but from a fixed seed, so
 * the pattern is identical on the server and the client — a Math.random() here
 * would mismatch on hydration. The irregular multipliers keep flakes off a
 * visible grid and stop them pulsing in unison.
 */
const FLAKE_COUNT = 96;

interface Flake {
  left: number;
  size: number;
  duration: number;
  delay: number;
  drift: number;
  peak: number;
}

// Deterministic: a fractional-part hash, not a PRNG with hidden state.
function spread(index: number, salt: number): number {
  return ((index + 1) * salt) % 1;
}

const FLAKES: ReadonlyArray<Flake> = Array.from(
  { length: FLAKE_COUNT },
  (_unused, index) => {
    const a = spread(index, 0.6180339887);
    const b = spread(index, 0.7548776662);
    const c = spread(index, 0.4142135624);
    const size = 2 + Math.round(b * 5);
    return {
      // Nudged off an even split so columns don't line up.
      left: ((index * 100) / FLAKE_COUNT + a * 2.1) % 100,
      size,
      duration: 26 + Math.round(a * 22),
      // Negative delays start mid-fall, so the screen is never empty at load.
      // Spread across the whole duration range, which also scatters the sway
      // phase — otherwise flakes would swing in step with each other.
      delay: Math.round(c * 46),
      // Amplitude of the sway to each side, not a one-way push; the sign
      // comes from the keyframes. See .snowflake in globals.css.
      drift: 8 + Math.round(b * 14),
      // Brightness tracks size, so the field reads as depth rather than as a
      // flat sheet — which is what a uniform opacity looks like at this count.
      peak: Number((0.4 + ((size - 2) / 5) * 0.5).toFixed(2)),
    };
  },
);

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
              "--peak": flake.peak,
            } as React.CSSProperties
          }
        />
      ))}
    </div>
  );
}
