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
 * Drawn in the lockup's own viewBox so it scales with the logo and needs no
 * sizing of its own. That viewBox is "63 96 523 133" and the mark starts at
 * y=96 — its top edge IS the top of the frame — so anything drawn above the
 * mark is clipped away. The hat therefore sits *over* the mark's upper-left
 * shoulder rather than floating above it, tilted so it reads as worn.
 */
function SantaHat() {
  return (
    <g transform="rotate(-14 100 120)" aria-hidden>
      {/* Cone, drooping to the right. */}
      <path
        d="M72 130 C78 106, 104 98, 119 108 C125 112, 128 120, 130 129 Z"
        fill="#c0392f"
      />
      {/* Brim: one rounded band across the base. */}
      <rect x="67" y="125" width="68" height="13" rx="6.5" fill="#fdfdfd" />
      {/* Bobble at the drooping tip. */}
      <circle cx="122" cy="106" r="8.5" fill="#fdfdfd" />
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
      className={className}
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
