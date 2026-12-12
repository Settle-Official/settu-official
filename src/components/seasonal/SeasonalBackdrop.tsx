// The seasonal scene, pinned to the viewport for the whole landing page.
//
// Fixed rather than living inside the hero: a snowfall that stops a third of
// the way down the page draws attention to its own edge. The sections above
// it are translucent so it shows through as one continuous scene.
//
// z-0 and fixed, which paints above non-positioned content — so everything
// that should sit in front needs `relative z-[1]`. LandingPage wraps its
// sections in exactly that.

import { Snowfall } from "./Snowfall";
import { WinterScene } from "./WinterScene";

export function SeasonalBackdrop() {
  return (
    <div className="pointer-events-none fixed inset-0 z-0" aria-hidden>
      {/* Sits on the viewport floor, so it stays on the horizon as the page
          scrolls rather than sliding away with the hero. Its own sizing is
          per-breakpoint and lives inside the component. */}
      <WinterScene className="absolute inset-0" />
      <Snowfall />
    </div>
  );
}
