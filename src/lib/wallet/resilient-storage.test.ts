import test from "node:test";
import assert from "node:assert/strict";
import {
  ResilientStorage,
  STORAGE_LOST_MESSAGE,
  isLostConnectionError,
  type KeyValueStore,
} from "./resilient-storage";

const LOST = Object.assign(
  new Error("Connection to Indexed Database server lost. Refresh the page to try again"),
  { name: "UnknownError" },
);

// A store backed by a shared map (the "database"), whose connection can die.
function makeFactory(data: Map<string, unknown>, deadCount: number) {
  let created = 0;
  const factory = (): KeyValueStore => {
    const dead = created++ < deadCount;
    const guard = async () => {
      if (dead) throw LOST;
    };
    return {
      getKeys: async () => (await guard(), [...data.keys()]),
      getEntries: async <T>() => (await guard(), [...data.entries()] as [string, T][]),
      getItem: async <T>(k: string) => (await guard(), data.get(k) as T | undefined),
      setItem: async (k: string, v: unknown) => {
        await guard();
        data.set(k, v);
      },
      removeItem: async (k: string) => {
        await guard();
        data.delete(k);
      },
    };
  };
  return { factory, created: () => created };
}

test("recognises the lost-connection errors and nothing else", () => {
  assert.equal(isLostConnectionError(LOST), true);
  assert.equal(
    isLostConnectionError({
      name: "InvalidStateError",
      message: "Failed to execute 'transaction' on 'IDBDatabase': The database connection is closing.",
    }),
    true,
  );
  assert.equal(isLostConnectionError(new Error("User rejected the request")), false);
  assert.equal(isLostConnectionError(undefined), false);
});

test("reopens and retries once when the connection was lost", async () => {
  const data = new Map<string, unknown>([["session", "abc"]]);
  const { factory, created } = makeFactory(data, 1);
  const storage = new ResilientStorage(factory);

  assert.equal(await storage.getItem("session"), "abc");
  await storage.setItem("k", 1);
  assert.equal(data.get("k"), 1);
  assert.equal(created(), 2, "one fresh store, reused afterwards");
});

test("a second loss surfaces a readable message", async () => {
  const { factory } = makeFactory(new Map(), 2);
  const storage = new ResilientStorage(factory);
  await assert.rejects(storage.getKeys(), { message: STORAGE_LOST_MESSAGE });
});

test("other errors pass through without reopening", async () => {
  let created = 0;
  const storage = new ResilientStorage(() => {
    created++;
    return {
      getKeys: async () => {
        throw new Error("quota exceeded");
      },
    } as unknown as KeyValueStore;
  });
  await assert.rejects(storage.getKeys(), { message: "quota exceeded" });
  assert.equal(created, 1);
});

test("concurrent failures open only one replacement", async () => {
  const { factory, created } = makeFactory(new Map([["a", 1]]), 1);
  const storage = new ResilientStorage(factory);
  await Promise.all([storage.getItem("a"), storage.getItem("a"), storage.getKeys()]);
  assert.equal(created(), 2);
});
