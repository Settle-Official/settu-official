"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { isOnrampChainEnabled } from "@/lib/onramp/delivery-chains";
import { CloseIcon } from "./app/icons";

/**
 * A one-time product announcement, shown on the landing page and in /app.
 *
 * "Once" is per browser, not per page: seeing it on settu.xyz counts for
 * /app too, so the key is shared. Change ANNOUNCEMENT.id for the next
 * announcement and everyone sees that one once as well; set ANNOUNCEMENT to
 * null to retire it.
 *
 * Closes on the close button, a tap anywhere outside the card, or Escape.
 */
const ANNOUNCEMENT = {
  // New id, so people who closed the Base/Arbitrum one see this once too.
  id: "onramp-solana-2026-12",
  // Only announce what's actually switched on in this deploy, so the popup
  // can ship before the env flag flips without announcing a dead feature.
  isLive: () => isOnrampChainEnabled("solana"),
} as const;

const SEEN_KEY = "settu:announcement-seen";
/** Fired on close so NoticeModal can wait its turn instead of stacking. */
export const ANNOUNCEMENT_CLOSED_EVENT = "settu:announcement-closed";

/** True while the announcement is due and hasn't been seen in this browser. */
export function announcementPending(): boolean {
  if (!ANNOUNCEMENT || !ANNOUNCEMENT.isLive()) return false;
  try {
    return localStorage.getItem(SEEN_KEY) !== ANNOUNCEMENT.id;
  } catch {
    return false;
  }
}

export function AnnouncementModal() {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    if (announcementPending()) setOpen(true);
  }, []);

  const close = () => {
    setOpen(false);
    try {
      localStorage.setItem(SEEN_KEY, ANNOUNCEMENT.id);
    } catch {
      // Storage blocked: it just can't be remembered.
    }
    window.dispatchEvent(new Event(ANNOUNCEMENT_CLOSED_EVENT));
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  if (!open) return null;

  const onOnrampScreen = pathname?.startsWith("/app/onramp");

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="announcement-title"
      className="fixed inset-0 z-[80] flex items-center justify-center p-[16px] font-[family-name:var(--font-sora)]"
    >
      <button
        type="button"
        aria-label="Close announcement"
        tabIndex={-1}
        onClick={close}
        style={{ backgroundColor: "rgba(0,0,0,0.7)" }}
        className="absolute inset-0 backdrop-blur-sm"
      />
      <div className="relative z-10 flex w-full max-w-[440px] flex-col gap-[18px] rounded-[20px] border border-white/10 bg-[#232222] px-[24px] pb-[24px] pt-[24px] max-[720px]:rounded-[16px] max-[720px]:px-[20px] max-[720px]:pb-[20px]">
        <div className="flex items-start justify-between gap-[12px]">
          <span
            style={{ backgroundColor: "rgba(236,197,111,0.14)" }}
            className="rounded-full px-[12px] py-[5px] text-[12px] font-semibold uppercase tracking-[0.08em] text-[#ecc56f]"
          >
            New
          </span>
          <button
            type="button"
            aria-label="Close"
            onClick={close}
            className="-m-[6px] flex size-[36px] shrink-0 items-center justify-center rounded-full text-[#bdbcbc] transition-colors hover:text-white"
          >
            <CloseIcon size={20} />
          </button>
        </div>

        <div className="flex items-center gap-[10px]">
          {/* The Solana mark is black on transparent: give it a white disc like the others. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/landing/chain-logo-6-solana.png" alt="" style={{ backgroundColor: "#ffffff" }} className="size-[44px] rounded-full p-[9px]" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/landing/chain-logo-3-base.png" alt="" className="-ml-[18px] size-[44px] rounded-full ring-[3px] ring-[#232222]" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/landing/chain-logo-4-arbitrum.png" alt="" className="-ml-[18px] size-[44px] rounded-full ring-[3px] ring-[#232222]" />
        </div>

        <div className="flex flex-col gap-[8px]">
          <h2
            id="announcement-title"
            className="font-fraunces text-[26px] leading-[32px] text-white max-[720px]:text-[22px] max-[720px]:leading-[28px]"
          >
            Buy USDC on Solana
          </h2>
          <p className="text-[15px] leading-[24px] text-[#d6d2d2] max-[720px]:text-[14px] max-[720px]:leading-[22px]">
            Onramp is now live on Solana, alongside Base and Arbitrum. Pay in
            naira by bank transfer and get USDC straight to your wallet, no
            bridging needed.
          </p>
        </div>

        {onOnrampScreen ? (
          <button
            type="button"
            onClick={close}
            style={{ backgroundColor: "#ecc56f" }}
            className="flex h-[52px] w-full items-center justify-center rounded-[40px] text-[16px] font-semibold text-[#111010] transition-[filter] hover:brightness-105"
          >
            Got it
          </button>
        ) : (
          <Link
            href="/app/onramp"
            onClick={close}
            style={{ backgroundColor: "#ecc56f" }}
            className="flex h-[52px] w-full items-center justify-center rounded-[40px] text-[16px] font-semibold text-[#111010] transition-[filter] hover:brightness-105"
          >
            Buy USDC
          </Link>
        )}
      </div>
    </div>
  );
}
