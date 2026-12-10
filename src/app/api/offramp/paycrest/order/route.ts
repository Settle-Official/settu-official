import { NextRequest, NextResponse } from "next/server";
import { PaycrestAdapter } from "@/lib/offramp/adapters/paycrest-adapter";
import { setOrderMeta } from "@/lib/offramp/order-meta-store";
import { alertOfframpEvent } from "@/lib/notify/telegram";
import { selectTopProviders } from "@/lib/offramp/provider-routing";
import { blockedProviderIds, isProviderBlocked } from "@/lib/offramp/provider-blocklist";
import { PLATFORM_FEE_RATE, providerFillAmount } from "@/lib/offramp/fiat-conversion";
import { marketRateFromToleranceError } from "@/lib/offramp/paycrest-order-errors";
import { capToPaycrestMarket } from "@/lib/offramp/paycrest-rate-cap";
import {
  isPayableAccountIdentifier,
  normalizeAccountIdentifier,
} from "@/lib/offramp/utils/validation";

// How far the live book rate may fall below the rate the client was quoted
// before we refuse to place the order. The quote's own 5-minute validUntil is
// never enforced, so without this a stale quote can silently reprice the user.
const RATE_DRIFT_TOLERANCE = 0.005;

export async function POST(request: NextRequest) {
  try {
    const apiKey = process.env.PAYCREST_API_KEY;
    if (!apiKey) {
      throw new Error("PAYCREST_API_KEY not configured");
    }

    const body = await request.json();
    const amount = Number(body?.amount);
    const rate = Number(body?.rate);
    const token = String(body?.token || "").toUpperCase();
    const network = String(body?.network || "base").toLowerCase();
    // Where the user's USDC is coming from — for webhook alert enrichment.
    const sourceChain = body?.sourceChain
      ? String(body.sourceChain).trim().toLowerCase()
      : undefined;
    // The wallet the user will burn from — persisted so the burn-backstop
    // sweep can find a burn whose client-side registration was lost.
    const senderAddress = body?.senderAddress
      ? String(body.senderAddress).trim()
      : undefined;
    const reference = String(body?.reference || "");
    const returnAddress = String(body?.returnAddress || "");
    const providerId = body?.recipient?.providerId
      ? String(body.recipient.providerId).trim()
      : "";
    // A pinned provider that's on the blocklist is ignored: route from the book instead.
    const pinnedProviderBlocked = isProviderBlocked(providerId);

    const recipient = {
      institution: String(body?.recipient?.institution || "").trim(),
      accountIdentifier: normalizeAccountIdentifier(
        String(body?.recipient?.institution || ""),
        String(body?.recipient?.accountIdentifier || ""),
      ),
      accountName: String(body?.recipient?.accountName || "").trim(),
      memo: body?.recipient?.memo
        ? String(body.recipient.memo).trim()
        : "Settu offramp",
      metadata: body?.recipient?.metadata ?? {},
      currency: String(body?.recipient?.currency || "").toUpperCase(),
    };

    if (
      !Number.isFinite(amount) ||
      amount <= 0 ||
      !Number.isFinite(rate) ||
      rate <= 0 ||
      !token ||
      !returnAddress ||
      !recipient.institution ||
      !recipient.accountIdentifier ||
      !recipient.accountName ||
      !recipient.currency
    ) {
      return NextResponse.json(
        {
          error: "Invalid order payload",
          message: "One or more required fields are missing/invalid",
          details: {
            amount,
            rate,
            token,
            network,
            hasReturnAddress: Boolean(returnAddress),
            recipient,
          },
        },
        { status: 400 }
      );
    }

    // Refuse here, before the user burns: an order Paycrest accepts with a
    // number its providers can't pay is refunded only after the USDC moved.
    if (!isPayableAccountIdentifier(recipient.institution, recipient.accountIdentifier)) {
      return NextResponse.json(
        {
          error: "Invalid account number",
          message: "Nigerian account numbers are 10 digits — please check the account number.",
        },
        { status: 400 }
      );
    }

    const paycrest = new PaycrestAdapter(apiKey);

    // Select the provider queue here rather than trusting the client: the quote
    // prices the bridge-quote's receiveAmount, while this route is handed an
    // amount derived from a *second* bridge quote. Tier bands are exact, so a
    // drifted amount can qualify for a different band than the quote saw.
    let providerIds: string[] = providerId && !pinnedProviderBlocked ? [providerId] : [];
    let rateSource: "book" | "client" = "client";
    let finalRate = rate;

    if (!providerId || pinnedProviderBlocked) {
      try {
        const book = await paycrest.getMarketBook({
          side: "sell",
          fiat: recipient.currency,
          token,
          network,
        });
        // Bands and the market rate are keyed on what the provider fills —
        // the order amount after Paycrest's fees — not on what we send.
        const fillAmount = providerFillAmount(amount);
        const selection = selectTopProviders(book, {
          excludeProviderIds: blockedProviderIds(),
          amount: fillAmount,
          side: "sell",
          fiat: recipient.currency,
          token,
          network,
        });

        if (selection.providerIds.length > 0) {
          // Place at the same capped figure the quote showed: a book rate beyond
          // Paycrest's tolerance of its market rate is rejected outright.
          let placeableRate = selection.rate;
          try {
            const marketRate = await paycrest.getRate(
              token,
              String(fillAmount),
              recipient.currency,
              { network },
            );
            placeableRate = capToPaycrestMarket(selection.rate, marketRate);
          } catch {
            // No market rate — place at the book rate; the tolerance-error
            // retry below still covers a rejection.
          }

          // Never silently pay the user less than they were quoted. Drift beyond
          // the tolerance means the book moved under a stale quote — surface it
          // so the client can re-quote instead of repricing behind their back.
          if (placeableRate < rate * (1 - RATE_DRIFT_TOLERANCE)) {
            console.warn("[offramp/order] RATE_MOVED (book)", {
              quotedRate: rate,
              bookRate: selection.rate,
              availableRate: placeableRate,
              amount,
              currency: recipient.currency,
              network,
            });
            return NextResponse.json(
              {
                code: "RATE_MOVED",
                error: "Rate moved since the quote was issued",
                message:
                  "The best available rate has dropped since you were quoted. Please refresh and try again.",
                details: { quotedRate: rate, availableRate: placeableRate },
              },
              { status: 409 },
            );
          }

          providerIds = selection.providerIds;
          rateSource = "book";
          finalRate = placeableRate;
        }
      } catch {
        // Markets unavailable — fall through with no providerIds, which is
        // exactly today's behaviour: Paycrest picks the provider itself.
      }
    }

    const placeOrder = (orderRate: number) =>
      paycrest.createOfframpOrderV2({
        amount,
        token,
        network,
        rate: orderRate,
        currency: recipient.currency,
        recipient,
        refundAddress: returnAddress,
        reference: reference || undefined,
        ...(providerIds.length ? { providerIds } : {}),
      });

    let order: Awaited<ReturnType<typeof placeOrder>>;
    try {
      order = await placeOrder(finalRate);
    } catch (error) {
      // Paycrest only accepts a rate within a small tolerance of its own
      // market rate, and the provider book we price from can sit outside it.
      // Its rejection names that market rate: place the order at it once, as
      // long as that doesn't pay the user meaningfully less than their quote.
      const marketRate = marketRateFromToleranceError(error);
      if (marketRate === null) throw error;
      if (marketRate < rate * (1 - RATE_DRIFT_TOLERANCE)) {
        console.warn("[offramp/order] RATE_MOVED (tolerance)", {
          quotedRate: rate,
          placedRate: finalRate,
          availableRate: marketRate,
          amount,
          currency: recipient.currency,
          network,
        });
        return NextResponse.json(
          {
            code: "RATE_MOVED",
            error: "Rate moved since the quote was issued",
            message:
              "The best available rate has dropped since you were quoted. Please refresh and try again.",
            details: { quotedRate: rate, availableRate: marketRate },
          },
          { status: 409 },
        );
      }
      finalRate = marketRate;
      order = await placeOrder(finalRate);
    }

    const orderId: string | undefined = (order as any)?.id;
    // Net of the 0.3% Paycrest deducts account-side, so this matches both the
    // quote the user saw and what actually lands in their bank. Also persisted
    // to OrderMeta, so later webhook alerts inherit the corrected figure.
    const payoutValue = Number(
      (amount * finalRate * (1 - PLATFORM_FEE_RATE)).toFixed(2),
    );

    // Persist metadata (bank details, rate, payout value) so webhook alerts —
    // whose payload lacks these — can be enriched later. Best-effort.
    if (orderId) {
      void setOrderMeta(orderId, {
        institution: recipient.institution,
        accountIdentifier: recipient.accountIdentifier,
        accountName: recipient.accountName,
        currency: recipient.currency,
        amountUsdc: amount,
        rate: finalRate,
        payoutValue,
        reference: reference || undefined,
        network,
        sourceChain,
        senderAddress,
        receiveAddress: (order as any)?.receiveAddress || undefined,
        providerIds,
        rateSource,
      }).catch(() => {});
    }

    // Guaranteed per-transaction alert — fires even if webhooks aren't wired up.
    void alertOfframpEvent({
      orderId: orderId ?? "(no id)",
      status: "created",
      accountName: recipient.accountName,
      accountNumber: recipient.accountIdentifier,
      bank: recipient.institution,
      currency: recipient.currency,
      amountUsdc: amount,
      rate: finalRate,
      payoutValue,
      sourceChain,
      reference: reference || undefined,
    });

    return NextResponse.json({ data: order, providerIds, rateSource });
  } catch (error: any) {
    const statusCode =
      typeof error?.status === "number" && error.status >= 400
        ? error.status
        : 500;

    
    return NextResponse.json(
      { 
        error: error.message || "Failed to create Paycrest order",
        message: error.message,
        details: error?.details || null,
      },
      { status: statusCode }
    );
  }
}
