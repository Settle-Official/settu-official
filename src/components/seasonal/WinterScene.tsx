// Hills and a tree along the bottom of the hero.
//
// In Settu's palette rather than the reference's green: the hills use the
// app's own surface tones and the tree is picked out in the gold accent, so
// it reads as the same brand wearing a hat, not a different site.
//
// One static SVG, no animation — the snow above it carries the movement, and
// a second animating layer would be the thing that costs frames.

export function WinterScene({ className = "" }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 1200 260"
      preserveAspectRatio="xMidYMax slice"
      className={className}
      aria-hidden
    >
      {/* Far hill, barely above the fold. */}
      <path d="M0 190 C180 120, 360 150, 520 186 C700 226, 900 160, 1200 196 L1200 260 L0 260 Z" fill="#141313" />
      {/* Snow cap tracing the same ridge. */}
      <path
        d="M0 190 C180 120, 360 150, 520 186 C700 226, 900 160, 1200 196 L1200 206 C900 170, 700 236, 520 196 C360 160, 180 130, 0 200 Z"
        fill="#ffffff"
        opacity="0.07"
      />

      {/* Near hill, darker so the two read as depth rather than one shape. */}
      <path d="M0 232 C220 188, 420 214, 640 230 C860 246, 1020 212, 1200 230 L1200 260 L0 260 Z" fill="#0f0e0e" />

      {/* Tree, left of centre so it never sits behind the hero copy. */}
      <g transform="translate(182 96)">
        {/* Trunk. */}
        <rect x="-5" y="104" width="10" height="24" rx="2" fill="#3a2f1d" />
        {/* Three tiers, gold at low opacity so it glows rather than shouts. */}
        <path d="M0 0 L30 42 L-30 42 Z" fill="#c9a962" opacity="0.5" />
        <path d="M0 30 L40 80 L-40 80 Z" fill="#c9a962" opacity="0.42" />
        <path d="M0 62 L50 116 L-50 116 Z" fill="#c9a962" opacity="0.34" />
        {/* Snow sitting on each tier. */}
        <path d="M-30 42 L30 42 L24 36 L-24 36 Z" fill="#ffffff" opacity="0.5" />
        <path d="M-40 80 L40 80 L33 73 L-33 73 Z" fill="#ffffff" opacity="0.45" />
        <path d="M-50 116 L50 116 L42 109 L-42 109 Z" fill="#ffffff" opacity="0.4" />
        {/* Star. */}
        <path
          d="M0 -16 L3.4 -5.6 L14 -5.6 L5.4 1 L8.7 11 L0 4.6 L-8.7 11 L-5.4 1 L-14 -5.6 L-3.4 -5.6 Z"
          fill="#f4e1ad"
        />
        {/* Baubles. */}
        <circle cx="-14" cy="56" r="2.6" fill="#f4e1ad" opacity="0.9" />
        <circle cx="17" cy="70" r="2.6" fill="#c0392f" opacity="0.85" />
        <circle cx="-25" cy="96" r="2.6" fill="#c0392f" opacity="0.85" />
        <circle cx="28" cy="104" r="2.6" fill="#f4e1ad" opacity="0.9" />
      </g>
    </svg>
  );
}
