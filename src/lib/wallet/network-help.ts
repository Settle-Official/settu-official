// What to tell someone whose connection can't reach WalletConnect.
//
// Confirmed 2026-11-12: on some Nigerian mobile networks the carrier's DNS
// fails to resolve WalletConnect's relay, for the wallet app as well as for
// us. Switching the phone to Cloudflare's resolver fixed it on mobile data
// (the 1.1.1.1 app in plain DNS mode was enough), and so does Wi-Fi.
export const BLOCKED_NETWORK_HELP =
  "Some mobile networks block wallet connections. Download and turn on the free " +
  "Cloudflare 1.1.1.1 app on iOS (on Android you can instead set Private DNS to " +
  "one.one.one.one), or switch to Wi-Fi, then try again.";

// A pairing request has its own lifetime, separate from our approval timeout.
// Once it lapses the wallet's approval has nothing to land on, so the only
// honest thing to say is "start again" — retrying is cheap and always works.
export const PROPOSAL_EXPIRED_HELP =
  "The connection request expired before your wallet replied. Tap connect " +
  "again — approving quickly, and without leaving your wallet open too long, " +
  "usually does it.";

/** True for WalletConnect's own wording when a pairing proposal lapses. */
export function isProposalExpired(error: unknown): boolean {
  const message =
    typeof error === "string" ? error : (error as Error)?.message ?? "";
  return /proposal expired|no matching key.*proposal/i.test(message);
}
