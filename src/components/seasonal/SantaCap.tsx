// A santa cap for anything round — sized by its container, not by the logo's
// lockup, so it can sit on a coin as easily as on the mark.
//
// Its own viewBox, drawn edge to edge, so the caller positions and scales it
// with CSS rather than doing arithmetic in the path.

export function SantaCap({ className = "" }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 100 72" className={className} aria-hidden>
      {/* Cone, drooping right. */}
      <path d="M8 56 C14 18, 56 2, 80 16 C90 22, 95 38, 97 55 Z" fill="#c0392f" />
      {/* Shading down the right, so it has some form against a gold coin. */}
      <path d="M52 8 C72 10, 90 32, 97 55 L62 55 Z" fill="#a52f26" />
      {/* Brim. */}
      <rect x="2" y="50" width="96" height="20" rx="10" fill="#fdfdfd" />
      {/* Bobble at the tip. */}
      <circle cx="85" cy="12" r="11" fill="#fdfdfd" />
    </svg>
  );
}
