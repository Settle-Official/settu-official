// A santa cap for anything round.
//
// Two things make it sit rather than hover. The brim is a curved band, not a
// straight bar — on a circle a flat brim reads as a sticker laid on top. And
// the whole cap is tilted, because a hat sitting dead level on a sphere looks
// balanced there rather than worn.
//
// Drawn edge to edge in its own viewBox, so the caller positions and scales it
// with CSS instead of doing arithmetic in the path.

export function SantaCap({ className = "" }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 120 84" className={className} aria-hidden>
      <g transform="rotate(-14 60 60)">
        {/* Cone, rising from the left of the brim and drooping right. */}
        <path d="M14 60 C18 26, 54 6, 82 20 C96 27, 104 44, 108 60 Z" fill="#c0392f" />
        {/* Shading down the right, so it has form against a gold coin. */}
        <path d="M56 11 C78 16, 98 38, 108 60 L68 60 Z" fill="#a8302a" />

        {/* Brim: a band whose underside curves to follow the coin, so the hat
            wraps the top of the circle instead of resting on a flat line. */}
        <path
          d="M6 58 C34 44, 90 44, 114 58 C114 70, 108 76, 100 76
             C76 64, 42 64, 20 76 C12 76, 6 70, 6 58 Z"
          fill="#fdfdfd"
        />
        {/* Soft shadow under the brim, which is what sells contact. */}
        <path
          d="M20 76 C42 64, 76 64, 100 76 C76 70, 42 70, 20 76 Z"
          fill="#000000"
          opacity="0.18"
        />

        {/* Bobble, hanging off the drooping tip. */}
        <circle cx="94" cy="20" r="12" fill="#fdfdfd" />
      </g>
    </svg>
  );
}
