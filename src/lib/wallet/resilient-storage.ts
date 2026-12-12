// WalletConnect storage that survives Safari dropping its IndexedDB connection.
//
// WalletConnect keeps sessions in IndexedDB through idb-keyval, which opens one
// connection and reuses it until the browser fires `close` on it. iOS Safari
// can kill that connection without firing `close` — typically while the page is
// in the background because the user switched to their wallet app to sign. From
// then on every read and write rejects with "Connection to Indexed Database
// server lost. Refresh the page to try again", so the signature never lands
// and reconnecting fails the same way until a reload.
//
// A fresh storage instance opens a fresh connection, which works, so on that
// error we replace the inner storage and retry the call once. It is the same
// database, so existing sessions are kept.

export interface KeyValueStore {
  getKeys(): Promise<string[]>;
  getEntries<T = unknown>(): Promise<[string, T][]>;
  getItem<T = unknown>(key: string): Promise<T | undefined>;
  setItem<T = unknown>(key: string, value: T): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/** True for the errors a stale IndexedDB connection produces. */
export function isLostConnectionError(error: unknown): boolean {
  const name = (error as { name?: unknown })?.name;
  const message = String((error as { message?: unknown })?.message ?? error ?? "");
  return (
    // WebKit: "UnknownError: Connection to Indexed Database server lost."
    /indexed ?database server lost/i.test(message) ||
    // Chromium/WebKit when the handle was closed under us.
    /database connection is clos/i.test(message) ||
    (name === "InvalidStateError" && /transaction/i.test(message))
  );
}

/** Message shown to the user if a retry still can't reach storage. */
export const STORAGE_LOST_MESSAGE =
  "Your browser lost access to its saved wallet connection. Close this tab, reopen settu.xyz and try again — nothing was sent.";

export class ResilientStorage implements KeyValueStore {
  private inner: KeyValueStore;
  private readonly create: () => KeyValueStore;

  constructor(create: () => KeyValueStore) {
    this.create = create;
    this.inner = create();
  }

  private async run<T>(call: (store: KeyValueStore) => Promise<T>): Promise<T> {
    const store = this.inner;
    try {
      return await call(store);
    } catch (error) {
      if (!isLostConnectionError(error)) throw error;
      // Another call may already have swapped it; only swap a store that failed.
      if (this.inner === store) this.inner = this.create();
      try {
        return await call(this.inner);
      } catch (retryError) {
        if (isLostConnectionError(retryError)) throw new Error(STORAGE_LOST_MESSAGE);
        throw retryError;
      }
    }
  }

  getKeys() {
    return this.run((s) => s.getKeys());
  }
  getEntries<T = unknown>() {
    return this.run((s) => s.getEntries<T>());
  }
  getItem<T = unknown>(key: string) {
    return this.run((s) => s.getItem<T>(key));
  }
  setItem<T = unknown>(key: string, value: T) {
    return this.run((s) => s.setItem<T>(key, value));
  }
  removeItem(key: string) {
    return this.run((s) => s.removeItem(key));
  }
}
