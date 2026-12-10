import { Fraunces, Sora, Inter } from "next/font/google";
import { Hero } from "./Hero";
import { Nav } from "./Nav";
import { StatsStrip } from "./StatsStrip";
import { MarketsTicker } from "./MarketsTicker";
import { HowItWorks } from "./HowItWorks";
import { TrustSection } from "./TrustSection";
import { Faq } from "./Faq";
import { Footer } from "./Footer";
import { LandingScale } from "./LandingScale";
import { SeasonalBackdrop } from "@/components/seasonal/SeasonalBackdrop";
import { isFestive } from "@/lib/season";
import "./landing.css";
import { AnnouncementModal } from "@/components/AnnouncementModal";

const fraunces = Fraunces({
  subsets: ["latin"],
  axes: ["SOFT", "WONK"],
  variable: "--font-fraunces",
  display: "swap",
});
const sora = Sora({
  subsets: ["latin"],
  weight: ["400", "600"],
  variable: "--font-sora",
  display: "swap",
});
const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-inter",
  display: "swap",
});

// The page ground must match the sections painted on it: every landing
// section is #121212, and this wrapper was #131212. One point of red is
// enough to draw a visible seam at each section boundary — most obviously
// across the hero's horizon glow, where it cut straight through the arc.
export function LandingPage() {
  const festive = isFestive();

  return (
    <>
      {/* The page ground, lifted off <main> so the scene can sit between the
          two. Fixed so it covers the viewport whatever the content height. */}
      <div className="fixed inset-0 -z-10 bg-[#121212]" aria-hidden />

      {/* Deliberately OUTSIDE #landing-root: LandingScale sets `zoom` on that
          element between 720px and the design width, and zoom scales lengths
          for everything inside it — a fixed inset-0 child would then cover
          only `zoom` of the viewport instead of all of it. */}
      {festive && <SeasonalBackdrop />}

      <main
        id="landing-root"
        className={`${fraunces.variable} ${sora.variable} ${inter.variable} relative z-[1] min-h-screen text-white font-[family-name:var(--font-sora)]`}
      >
        <LandingScale targetId="landing-root" />
        <Nav />
        <Hero />
        <StatsStrip />
        <MarketsTicker />
        <HowItWorks />
        <TrustSection />
        <Faq />
        <Footer />
        <AnnouncementModal />
      </main>
    </>
  );
}
