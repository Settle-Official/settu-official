"use client";

import { LETTERS, LOCKUP, MARK } from "./logo-geometry";
import { Gradients, Shapes, useLogoPrefix } from "./svg-parts";

export interface SettuLogoProps {
  /** Size with height; width follows the lockup's aspect ratio (~3.9:1). */
  readonly className?: string;
  readonly decorative?: boolean;
  /**
   * Which background it sits on. The artwork was drawn for dark grounds —
   * its silver letters nearly vanish on white — so "light" swaps them for
   * graphite, and deepens the U's gold accent, whose pale end (#e5bd71) is
   * under 2:1 against white. The $ mark is unchanged in both.
   */
  readonly variant?: "dark" | "light";
  /** Seasonal hat on the $ mark. Callers decide; see src/lib/season.ts. */
  readonly festive?: boolean;
}

/**
 * A santa hat worn by the $ mark.
 *
 * The lockup's viewBox is "63 96 523 133" and the mark starts at y=96 — its
 * top edge IS the top of the frame. Drawing the hat inside those bounds is
 * what made it cover half the $ instead of sitting on it.
 *
 * So it is drawn ABOVE y=96 and the <svg> is given `overflow-visible` when
 * festive. Extending the viewBox instead would have worked too, but it
 * changes the lockup's aspect ratio, and since callers size the logo by
 * height the whole wordmark would shrink at every call site.
 */
/**
 * The two knobs for seating the hat, in lockup units (the mark is 133 tall,
 * so ~5 units is 1px at the 25px nav logo).
 *
 * HAT_DROP slides it down the mark — raise it to sit deeper, lower it toward
 * 0 to perch higher. HAT_TILT is the lean, in degrees, negative to the left.
 */
const HAT_DROP = 14;
const HAT_TILT = -12;

function SantaHat() {
  return (
    // Tilted about a point near the mark's crown, then dropped onto it. The
    // brim's underside lands inside the mark's top so it rests on the $
    // rather than floating above it.
    <g transform={`translate(0 ${HAT_DROP}) rotate(${HAT_TILT} 110 100)`} aria-hidden>
      {/* Cone, drooping right. Kept low enough that the bobble clears the
          frame by ~52 units: at a 25px lockup that is 10px of overflow, and
          every call site has at least 17px of headroom above the logo. */}
      <path
        d="M68 90 C72 60, 108 46, 134 60 C146 68, 155 80, 158 92 Z"
        fill="#c0392f"
      />
      {/* Shading down the right so the cone has some form. */}
      <path d="M106 50 C130 54, 152 74, 158 92 L116 92 Z" fill="#a8302a" />
      {/* Brim, a soft band rather than a rectangle — a hard edge reads as a
          bar across the letter once this is scaled to ~25px tall. */}
      <path
        d="M60 94 C62 82, 76 78, 110 78 C144 78, 160 82, 162 94
           C162 106, 148 110, 110 110 C72 110, 60 106, 60 94 Z"
        fill="#fdfdfd"
      />
      {/* Bobble, hanging off the drooping tip. */}
      <circle cx="146" cy="62" r="12" fill="#fdfdfd" />
    </g>
  );
}

// Same gradient directions as the silver/gold, re-coloured for a light ground.
const LIGHT_STOPS: Record<string, readonly (readonly [number, string])[]> = {
  "w-silver": [[0, "#1c1b1b"], [1, "#4a4948"]],
  "w-gold": [[0, "#8a6224"], [1, "#b58a3f"]],
};

/**
 * The full lockup: the $ mark followed by "ETTU".
 *
 * The mark here is the same geometry as SettuMark, placed at the letters'
 * scale — not a second tracing — so the two can never drift apart.
 */
export function SettuLogo({
  className = "h-7 w-auto",
  decorative = false,
  variant = "dark",
  festive = false,
}: SettuLogoProps) {
  const prefix = useLogoPrefix();
  const letterGradients =
    variant === "light"
      ? LETTERS.gradients.map((g) => ({ ...g, stops: LIGHT_STOPS[g.id] ?? g.stops }))
      : LETTERS.gradients;
  return (
    <svg
      viewBox={LOCKUP.viewBox}
      // An <svg> clips to its viewBox by default, which is what cut the hat
      // in half. Only opened up when festive, so the plain lockup keeps its
      // guarantee of never painting outside the box it is given.
      className={`${className}${festive ? " overflow-visible" : ""}`}
      {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": "Settu" })}
    >
      <defs>
        <Gradients gradients={MARK.gradients} prefix={prefix} />
        <Gradients gradients={letterGradients} prefix={prefix} />
      </defs>
      <g transform={LOCKUP.markTransform}>
        <Shapes shapes={MARK.shapes} prefix={prefix} />
      </g>
      <Shapes shapes={LETTERS.shapes} prefix={prefix} />
      {festive && <SantaHat />}
    </svg>
  );
}
