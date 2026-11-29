import test from "node:test";
import assert from "node:assert/strict";
import { reconcileDirectOnramp } from "./reconcile-direct";

function deps(paycrest: { status: string; txHash?: string; amount?: string } | Error) {
  const delivered: any[] = [];
  const updates: any[] = [];
  return {
    delivered,
    updates,
    d: {
      fetchStatus: async () => {
        if (paycrest instanceof Error) throw paycrest;
        return paycrest;
      },
      markDelivered: async (id: string, opts: any) => {
        delivered.push({ id, ...opts });
      },
      updateStatus: async (id: string, status: string) => {
        updates.push({ id, status });
      },
    },
  };
}

const direct = { orderId: "o1", deliveryChain: "base" as const, status: "pending" as const };

test("Paycrest settled on a direct order means delivered, with its tx and amount", async () => {
  const { d, delivered } = deps({ status: "settled", txHash: "0xabc", amount: "20.5" });
  assert.equal(await reconcileDirectOnramp(direct, d), "delivered");
  assert.deepEqual(delivered, [{ id: "o1", deliveryTxHash: "0xabc", deliveredUsdc: "20.5" }]);
});

test("refunded and expired are copied across so the user isn't left waiting", async () => {
  for (const status of ["refunded", "expired"] as const) {
    const { d, updates, delivered } = deps({ status });
    assert.equal(await reconcileDirectOnramp(direct, d), status);
    assert.deepEqual(updates, [{ id: "o1", status }]);
    assert.equal(delivered.length, 0);
  }
});

test("in-between statuses move the record forward without delivering", async () => {
  const { d, updates, delivered } = deps({ status: "validated" });
  assert.equal(await reconcileDirectOnramp(direct, d), "validated");
  assert.deepEqual(updates, [{ id: "o1", status: "validated" }]);
  assert.equal(delivered.length, 0);
});

test("a Stellar order is never touched — its delivery is the bridge's job", async () => {
  for (const rec of [
    { orderId: "s1", status: "pending" as const },
    { orderId: "s2", deliveryChain: "stellar" as const, status: "settled" as const },
  ]) {
    const { d, updates, delivered } = deps({ status: "settled", txHash: "0x1" });
    assert.equal(await reconcileDirectOnramp(rec, d), null);
    assert.equal(updates.length + delivered.length, 0);
  }
});

test("an already-finished order is left alone", async () => {
  const { d, updates, delivered } = deps({ status: "settled" });
  assert.equal(await reconcileDirectOnramp({ ...direct, status: "delivered" }, d), null);
  assert.equal(updates.length + delivered.length, 0);
});

test("a failed or unrecognised Paycrest lookup changes nothing", async () => {
  for (const p of [new Error("down"), { status: "something-new" }]) {
    const { d, updates, delivered } = deps(p as any);
    assert.equal(await reconcileDirectOnramp(direct, d), null);
    assert.equal(updates.length + delivered.length, 0);
  }
});
