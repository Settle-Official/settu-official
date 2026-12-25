// Every font the app uses, self-hosted.
//
// These were next/font/google, which fetches from Google at BUILD time. Six
// families meant six chances for a rate-limited fetch to fail the whole
// deploy, and it did — twice in one afternoon, on builds whose code was fine.
// Vercel builds from shared egress IPs, which is exactly what gets limited.
// Nothing here touches the network, so a build either compiles or doesn't.
//
// Files are the latin subset from Google's own CDN, so the glyphs are the same
// ones that were being served before. All six are OFL; see src/fonts/LICENSE.

import localFont from "next/font/local";

// One variable file per family covers every weight, which is why each of
// these is a single src rather than one entry per weight.
export const fraunces = localFont({
  src: "../fonts/fraunces-100-900.woff2",
  weight: "100 900",
  variable: "--font-fraunces",
  display: "swap",
});

export const sora = localFont({
  src: "../fonts/sora-100-800.woff2",
  weight: "100 800",
  variable: "--font-sora",
  display: "swap",
});

export const inter = localFont({
  src: "../fonts/inter-100-900.woff2",
  weight: "100 900",
  variable: "--font-inter",
  display: "swap",
});

export const geist = localFont({
  src: "../fonts/geist-100-900.woff2",
  weight: "100 900",
  variable: "--font-geist",
  display: "swap",
});

export const spaceGrotesk = localFont({
  src: "../fonts/space-grotesk-300-700.woff2",
  weight: "300 700",
  variable: "--font-space-grotesk",
  display: "swap",
});

// The exception: IBM Plex Mono has no variable cut on Google Fonts, so it
// needs a file per weight and style. This is the body font and the app leans
// on several of its weights, so the set is kept whole.
//
// Written out rather than generated: the font loader requires literals, and
// a .flatMap() over a weights array fails the build with "Font loader values
// must be explicitly written literals".
export const ibmPlexMono = localFont({
  src: [
    { path: "../fonts/ibm-plex-mono-100.woff2", weight: "100", style: "normal" },
    { path: "../fonts/ibm-plex-mono-100-italic.woff2", weight: "100", style: "italic" },
    { path: "../fonts/ibm-plex-mono-200.woff2", weight: "200", style: "normal" },
    { path: "../fonts/ibm-plex-mono-200-italic.woff2", weight: "200", style: "italic" },
    { path: "../fonts/ibm-plex-mono-300.woff2", weight: "300", style: "normal" },
    { path: "../fonts/ibm-plex-mono-300-italic.woff2", weight: "300", style: "italic" },
    { path: "../fonts/ibm-plex-mono-400.woff2", weight: "400", style: "normal" },
    { path: "../fonts/ibm-plex-mono-400-italic.woff2", weight: "400", style: "italic" },
    { path: "../fonts/ibm-plex-mono-500.woff2", weight: "500", style: "normal" },
    { path: "../fonts/ibm-plex-mono-500-italic.woff2", weight: "500", style: "italic" },
    { path: "../fonts/ibm-plex-mono-600.woff2", weight: "600", style: "normal" },
    { path: "../fonts/ibm-plex-mono-600-italic.woff2", weight: "600", style: "italic" },
    { path: "../fonts/ibm-plex-mono-700.woff2", weight: "700", style: "normal" },
    { path: "../fonts/ibm-plex-mono-700-italic.woff2", weight: "700", style: "italic" },
  ],
  variable: "--font-ibm-plex-mono",
  display: "swap",
});
