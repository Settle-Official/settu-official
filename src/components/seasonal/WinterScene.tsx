// Mountains and a tree along the bottom of the page.
//
// In Settu's palette rather than the reference's green: the slopes use the
// app's own near-black tones and the tree is picked out in gold, so it reads
// as the same brand wearing a hat rather than a different site.
//
// Static apart from the lights, which animate opacity only — see .tree-bulb
// in globals.css. Anything that moved geometry here would be the thing that
// costs frames.

/**
 * A garland draped across a tier, with bulbs hanging along it.
 *
 * The strings are what the reference has and isolated dots do not: the sag
 * is what makes them read as draped rather than painted on.
 */
function Garland({
  y,
  half,
  startDelay,
}: {
  readonly y: number;
  readonly half: number;
  readonly startDelay: number;
}) {
  const sag = half * 0.22;
  const bulbs = 5;
  return (
    <g>
      <path
        d={`M${-half} ${y} Q0 ${y + sag * 2} ${half} ${y}`}
        fill="none"
        stroke="#e8d9b0"
        strokeWidth="1.1"
        opacity="0.45"
      />
      {Array.from({ length: bulbs }, (_unused, i) => {
        const t = (i + 1) / (bulbs + 1);
        // Point on the quadratic, so each bulb hangs on the wire itself.
        const x = -half + 2 * half * t;
        const by = y + 2 * sag * 2 * t * (1 - t);
        return (
          <circle
            key={i}
            className="tree-bulb"
            cx={x}
            cy={by + 2.6}
            r="3.2"
            // fill and color are both set so the CSS drop-shadow glow, which
            // resolves currentColor, matches the bulb instead of inheriting.
            fill="currentColor"
            style={{
              color: BULB_COLOURS[i % BULB_COLOURS.length],
              animationDelay: `${startDelay + i * 0.37}s`,
            }}
          />
        );
      })}
    </g>
  );
}

// Gold and cream from the brand, with the hat's red so cap, bow and bulb all
// read as one scene. Deliberately not the reference's full rainbow.
const BULB_COLOURS = ["#f4e1ad", "#c0392f", "#e8d9b0", "#c0392f", "#f4e1ad"];

/** One scalloped snow band: the rounded bough shape, not a flat triangle. */
function Bough({
  y,
  half,
  fill,
  opacity,
}: {
  readonly y: number;
  readonly half: number;
  readonly fill: string;
  readonly opacity: number;
}) {
  const bumps = Math.max(3, Math.round(half / 11));
  const step = (half * 2) / bumps;
  let d = `M${-half} ${y}`;
  for (let i = 0; i < bumps; i++) {
    const x = -half + step * (i + 1);
    d += ` A ${step / 2} ${step / 2.4} 0 0 0 ${x} ${y}`;
  }
  d += ` L${half - 4} ${y - 9} L${-half + 4} ${y - 9} Z`;
  return <path d={d} fill={fill} opacity={opacity} />;
}

/**
 * The scene itself, framed by whichever <svg> wraps it.
 *
 * Shared rather than duplicated because phones need a different *window* onto
 * the same drawing, not a different drawing — see WinterScene below.
 */
function Scene() {
  return (
    <>
      {/* Peaks on the right only. The left pair was removed: the tree already
          occupies that side, and two shapes competing there read as clutter
          rather than depth. */}
      <path d="M520 300 L700 150 L840 240 L980 142 L1240 300 Z" fill="#1e1c1b" />
      {/* Snow caps, following each summit. */}
      <path d="M700 150 L742 186 L722 190 L700 177 L676 188 L660 182 Z" fill="#ffffff" opacity="0.2" />
      <path d="M980 142 L1024 180 L1004 184 L980 171 L956 182 L938 176 Z" fill="#ffffff" opacity="0.2" />

      {/* Near slope, darkest, to seat the tree. */}
      <path d="M0 256 C220 220, 430 242, 660 254 C880 266, 1030 240, 1200 254 L1200 300 L0 300 Z" fill="#171615" />
      <path
        d="M0 256 C220 220, 430 242, 660 254 C880 266, 1030 240, 1200 254 L1200 262 C1030 248, 880 274, 660 262 C430 250, 220 228, 0 264 Z"
        fill="#ffffff"
        opacity="0.08"
      />

      {/* Tree, left of centre so it never sits behind the hero copy. The
          scale keeps its full height inside the safe band above. */}
      <g transform="translate(240 140) scale(0.87)">
        <rect x="-7" y="150" width="14" height="26" rx="3" fill="#4a3a22" />

        {/* Three tiers: gold body, a garland draped on each, scalloped snow
            sitting over the top. Order matters — snow drawn after the garland
            is what makes the wire disappear under the bough. */}
        <path d="M0 8 L34 54 L-34 54 Z" fill="#c9a962" opacity="0.46" />
        <Garland y={38} half={26} startDelay={0} />
        <Bough y={54} half={34} fill="#ffffff" opacity={0.58} />

        <path d="M0 40 L50 96 L-50 96 Z" fill="#c9a962" opacity="0.4" />
        <Garland y={78} half={40} startDelay={1.1} />
        <Bough y={96} half={50} fill="#ffffff" opacity={0.52} />

        <path d="M0 78 L64 136 L-64 136 Z" fill="#c9a962" opacity="0.34" />
        <Garland y={116} half={53} startDelay={2.3} />
        <Bough y={136} half={64} fill="#ffffff" opacity={0.46} />

        {/* Star, over a soft halo — the reference's glow is most of what
            makes it read as lit rather than as a gold shape. */}
        <circle className="tree-glow" cx="0" cy="-6" r="26" fill="#f4e1ad" opacity="0.14" />
        <path
          className="tree-star"
          d="M0 -30 L7 -9 L29 -9 L11 4 L18 25 L0 12 L-18 25 L-11 4 L-29 -9 L-7 -9 Z"
          fill="#f4e1ad"
        />
        <circle cx="0" cy="-4" r="4" fill="#fff6dc" opacity="0.9" />

        {/* Presents at the foot, as in the reference. */}
        <rect x="-54" y="160" width="30" height="20" rx="3" fill="#2f4f66" />
        <rect x="-41" y="160" width="4" height="20" fill="#f4e1ad" opacity="0.8" />
        <rect x="22" y="164" width="26" height="16" rx="3" fill="#7a2f2a" />
        <rect x="33" y="164" width="4" height="16" fill="#f4e1ad" opacity="0.8" />
      </g>
    </>
  );
}

export function WinterScene({ className = "" }: { readonly className?: string }) {
  return (
    <div className={className} aria-hidden>
      {/* Wide screens. `slice` scales to COVER the box and crops the rest, and
          `YMax` anchors the bottom — so the TOP is what gets cut, by more the
          wider the viewport. At 1200x320 in a 320px box that was 118 units at
          1900px wide and 170 at 2560, which is why the star kept getting
          clipped. 1200x300 in a 420px box crops at most ~103, and nothing is
          drawn above y=110, so the tree survives every width. */}
      <svg
        viewBox="0 0 1200 300"
        preserveAspectRatio="xMidYMax slice"
        className="absolute bottom-0 left-0 h-[420px] w-full max-[720px]:hidden"
      >
        <Scene />
      </svg>

      {/* Phones. The same drawing cannot simply be unhidden here: below an
          aspect of 4 `slice` starts cropping HORIZONTALLY, and at 390x420 it
          keeps only x 460–740 — the tree, at x 184–296, is entirely outside
          it. So phones get a narrower window onto the same scene, framed on
          the tree, and a box whose aspect matches the viewBox exactly, which
          is what makes the crop zero at every width instead of merely small. */}
      <svg
        viewBox="140 100 600 200"
        preserveAspectRatio="xMidYMax meet"
        className="absolute bottom-0 left-0 hidden aspect-[3/1] w-full max-[720px]:block"
      >
        <Scene />
      </svg>
    </div>
  );
}
