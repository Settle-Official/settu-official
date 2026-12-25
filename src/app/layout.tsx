import type { Metadata, Viewport } from "next";
import { ibmPlexMono, sora, spaceGrotesk } from "@/lib/fonts";
import "./globals.css";
import "lenis/dist/lenis.css";
import { SmoothScroll } from "@/components/SmoothScroll";
import { RELAY_SOCKET_SHIM } from "@/lib/wallet/relay-proxy";
import { WcDebugOverlay } from "@/components/WcDebugOverlay";


export const metadata: Metadata = {
  title: "Settu - Swift & Seamless",
  description: "Wallet-first Web3 offramp flow for Stellar Blockchain",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Settu",
  },
  // Favicons and the Apple touch icon come from Next's file conventions:
  // app/favicon.ico, app/icon.svg and app/apple-icon.png.
};

export const viewport: Viewport = {
  themeColor: "#C9A962",
  // Required for env(safe-area-inset-*) to report anything but 0 — the app
  // shell sits flush to the bottom edge on phones.
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={sora.variable}>
      <head>
        {/* First thing on the page: WalletConnect keeps whichever
            window.WebSocket exists when it loads. See relay-proxy.ts. */}
        <script dangerouslySetInnerHTML={{ __html: RELAY_SOCKET_SHIM }} />
      </head>
      <body
        className={`${ibmPlexMono.className} ${ibmPlexMono.variable} ${spaceGrotesk.variable}`}
      >
        {children}
        <SmoothScroll />
        <WcDebugOverlay />
        <script
          dangerouslySetInnerHTML={{
            // Production only. Dev rebuilds change chunk filenames constantly,
            // so a cached shell ends up pointing at chunks that no longer
            // exist — "Loading chunk … failed". In dev, actively tear down any
            // worker a previous run left behind and drop its caches, otherwise
            // it keeps serving that stale shell long after this change.
            __html:
              process.env.NODE_ENV === "production"
                ? `if ('serviceWorker' in navigator) { window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js')); }`
                : `if ('serviceWorker' in navigator) { navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())); if (window.caches) { caches.keys().then((ks) => ks.forEach((k) => caches.delete(k))); } }`,
          }}
        />
      </body>
    </html>
  );
}
