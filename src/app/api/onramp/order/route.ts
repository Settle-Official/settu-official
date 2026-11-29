import { NextRequest, NextResponse } from "next/server";
import { PaycrestAdapter } from "@/lib/offramp/adapters/paycrest-adapter";
import { createOnrampOrder } from "@/lib/onramp/onramp-store";
import { validateAddress, validateAmount } from "@/lib/offramp/utils/validation";
import { alertRampEvent } from "@/lib/notify/telegram";
import { buildOnrampKyc, describePaycrestRejection } from "@/lib/onramp/kyc";
import {
  deliveryChainLabel,
  isDirectDelivery,
  isOnrampChainEnabled,
  isValidDeliveryAddress,
  parseDeliveryChain,
  paycrestNetworkFor,
} from "@/lib/onramp/delivery-chains";
import { checkSolanaUsdcAccount } from "@/lib/onramp/solana-usdc-account";
import { SOLANA_CONFIG } from "@/lib/solana/config";

/**
 * Create an onramp order.
 *
 * The user pays fiat into the returned virtual account. Where the USDC goes
 * depends on the delivery chain (see delivery-chains.ts):
 *  - Stellar: Paycrest settles to the PLATFORM Base hot wallet (it has no
 *    Stellar support), and the `settled` webhook bridges Base→Stellar to the
 *    user's address, which is persisted here keyed by order id.
 *  - Every other chain: Paycrest settles straight to the user's own wallet on
 *    that network. Nothing custodial; `settled` is delivery.
 */
export async function POST(request: NextRequest) {
  try {
    const apiKey = process.env.PAYCREST_API_KEY;
    if (!apiKey) {
      throw new Error("PAYCREST_API_KEY not configured");
    }

    const body = await request.json();

    // Absent means Stellar: the agent and any older client only ever send
    // `userStellarAddress`.
    const deliveryChain = parseDeliveryChain(body?.deliveryChain ?? "stellar");
    if (!deliveryChain || !isOnrampChainEnabled(deliveryChain)) {
      return NextResponse.json(
        { error: "Buying USDC on that network isn't available" },
        { status: 400 },
      );
    }
    const direct = isDirectDelivery(deliveryChain);

    let hotWallet: string | undefined;
    if (!direct) {
      hotWallet = process.env.ONRAMP_HOT_WALLET_ADDRESS;
      if (!hotWallet || !validateAddress(hotWallet, "base")) {
        // Config error — don't expose specifics to the client.
        throw new Error("Onramp hot wallet not configured");
      }
    }

    const fiatAmount = String(body?.fiatAmount ?? "");
    const currency = String(body?.currency ?? "").toUpperCase();
    const recipientAddress = String(
      body?.recipientAddress ?? body?.userStellarAddress ?? "",
    ).trim();
    const country = body?.country ? String(body.country).trim() : undefined;
    const rate = body?.rate ? Number(body.rate) : undefined;
    const reference = body?.reference ? String(body.reference) : undefined;

    const refundAccount = {
      institution: String(body?.refundAccount?.institution ?? "").trim(),
      accountIdentifier: String(
        body?.refundAccount?.accountIdentifier ?? "",
      ).trim(),
      accountName: String(body?.refundAccount?.accountName ?? "").trim(),
    };

    // Validation
    if (!validateAmount(fiatAmount)) {
      return NextResponse.json({ error: "Invalid amount" }, { status: 400 });
    }
    if (!currency) {
      return NextResponse.json({ error: "Missing currency" }, { status: 400 });
    }
    if (!isValidDeliveryAddress(deliveryChain, recipientAddress)) {
      return NextResponse.json(
        { error: `Invalid ${deliveryChainLabel(deliveryChain)} recipient address` },
        { status: 400 },
      );
    }
    if (
      !refundAccount.institution ||
      !refundAccount.accountIdentifier ||
      !refundAccount.accountName
    ) {
      return NextResponse.json(
        { error: "Refund account details are required" },
        { status: 400 },
      );
    }

    // The payer's identity, which Paycrest requires on every onramp. Built
    // here, handed to Paycrest below, and nowhere else: it must not reach the
    // order store, the alert or a log line.
    const kyc = buildOnrampKyc(body?.kyc, refundAccount.accountName);
    if (!kyc.ok) {
      return NextResponse.json({ error: kyc.error }, { status: 400 });
    }

    // Paycrest can only settle on Solana into an existing USDC token account;
    // without one the user would pay and the USDC could not land. Checked
    // before the order exists, so nothing has been taken yet.
    if (deliveryChain === "solana") {
      const rpcUrl = process.env.SOLANA_RPC_URL;
      const state = rpcUrl
        ? await checkSolanaUsdcAccount(recipientAddress, {
            rpcUrl,
            mint: SOLANA_CONFIG.usdcMint,
          })
        : "unknown";
      if (state === "missing") {
        return NextResponse.json(
          {
            error:
              "This Solana wallet has no USDC account yet. Add USDC in your wallet app (or receive any amount of USDC once), then try again.",
          },
          { status: 400 },
        );
      }
      if (state === "unknown") {
        return NextResponse.json(
          { error: "We couldn't check your Solana wallet right now. Please try again in a moment." },
          { status: 503 },
        );
      }
    }

    const paycrest = new PaycrestAdapter(apiKey);
    const order = await paycrest.createOnrampOrder({
      fiatAmount,
      currency,
      country,
      // Direct: the user's own wallet. Stellar: the platform Base hot wallet.
      recipientAddress: direct ? recipientAddress : hotWallet!,
      network: paycrestNetworkFor(deliveryChain),
      cryptoCurrency: "USDC",
      refundAccount,
      kyc: kyc.kyc,
      rate,
      reference,
    });

    // Persist the order → user Stellar address mapping so the webhook can bridge
    // to the right wallet later. Also stash refund-account + rate for alert
    // enrichment (the webhook payload lacks them).
    await createOnrampOrder({
      orderId: order.id,
      deliveryChain,
      ...(direct ? { recipientAddress } : { userStellarAddress: recipientAddress }),
      fiatAmount,
      currency,
      status: "pending",
      refundInstitution: refundAccount.institution,
      refundAccountIdentifier: refundAccount.accountIdentifier,
      refundAccountName: refundAccount.accountName,
      ...(rate ? { rate } : {}),
    });

    // The rate is what lets the caller record how much USDC this order buys.
    // Paycrest does not always echo one back, and a caller (Agent Mode) may
    // not have sent one, so fall back to the public rate for this corridor —
    // best-effort: a missing rate costs a history figure, never the order.
    let resolvedRate = order.rate ?? (rate ? String(rate) : undefined);
    if (!resolvedRate) {
      resolvedRate = await paycrest
        .getRate("USDC", "1", currency)
        .then((r) => String(r))
        .catch(() => undefined);
    }

    // Guaranteed per-transaction alert — fires even if webhooks aren't wired up.
    void alertRampEvent({
      direction: "onramp",
      orderId: order.id,
      status: "created",
      accountName: refundAccount.accountName,
      accountNumber: refundAccount.accountIdentifier,
      bank: refundAccount.institution,
      currency,
      amountIn: fiatAmount,
      amountInUnit: currency,
      rate,
      payoutUnit: "USDC",
      stellarAddress: recipientAddress,
      deliveryChainLabel: deliveryChainLabel(deliveryChain),
    });

    return NextResponse.json({
      data: {
        id: order.id,
        status: order.status,
        deliveryChain,
        providerAccount: order.providerAccount,
        // Both are needed by the caller to record how much USDC the order
        // actually buys. Without them the client stored an empty amount,
        // which read back as 0 — the dashboard's Onramp tile sat at $0 and
        // the history row showed no Worth and no Rate.
        // Paycrest's `amount` on an amountIn:"fiat" order is the *crypto*
        // figure, so it is the authoritative USDC amount when present.
        ...(order.amount ? { usdcAmount: order.amount } : {}),
        ...(resolvedRate ? { rate: resolvedRate } : {}),
      },
    });
  } catch (error: any) {
    const statusCode =
      typeof error?.status === "number" && error.status >= 400
        ? error.status
        : 500;

    // Paycrest 5xx means their backend/provider is having trouble (e.g. an
    // upstream rail outage on the virtual-account side) rather than anything
    // wrong with this request. Surface a friendly message instead of their
    // raw error, but keep the original in `details` for debugging/support.
    const isUpstreamOutage = statusCode >= 500;
    // Paycrest's rejection carries a bare "Failed to validate payload" for
    // very different causes: bad identity details, or simply nobody on their
    // side to fill the order. Classified so the user is told the real one
    // (see describePaycrestRejection).
    const rejection = describePaycrestRejection(error?.details);
    const userMessage =
      rejection.kind === "no-provider"
        ? rejection.message
        : isUpstreamOutage
          ? "Deposit provisioning is temporarily unavailable. This is an issue on our payment provider's side — please try again in a few minutes."
          : statusCode === 400
            ? rejection.message
            : error?.message || "Failed to create onramp order";

    return NextResponse.json(
      {
        error: userMessage,
        // Not on a validation failure: Paycrest's payload can quote back
        // the identity details that were sent.
        details: statusCode === 400 ? null : (error?.details ?? null),
      },
      { status: statusCode },
    );
  }
}
