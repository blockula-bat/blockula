/**
 * 👻 The wallet's Ghost Mode note store in the browser: IndexedDB behind the SDK's `GhostNoteStore`
 * (`load`, `save`), one record per chain instance and owner digest, so two chains (or a relaunched
 * one) and two keys never read each other's notes. It runs in the ghost worker (lib/ghost/worker.ts).
 *
 * What's in it: the commitment tree's leaves scanned so far and, for each of this key's notes, its
 * position, value, memo, nullifier and ciphertext from the chain. No key and no note `rseed`: a
 * note is decrypted again inside the WebAssembly when it's spent. It's still private data (amounts
 * and memos), readable by anything that can read this origin's storage; a file's mode 600 has no
 * equivalent here. It's a cache: clearing it loses nothing, and the next sync rebuilds it.
 */
import type { GhostNoteState, GhostNoteStore } from "@blockula/sdk/ghost";

const DB = "blockula-ghost";
const NOTES = "notes";

const keyOf = (instance: string, owner: string) => `${instance} ${owner}`;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(NOTES)) req.result.createObjectStore(NOTES);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB wouldn't open"));
    req.onblocked = () => reject(new Error("IndexedDB is blocked by another tab"));
  });
}

function request<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(NOTES, mode);
        const req = run(tx.objectStore(NOTES));
        tx.oncomplete = () => (db.close(), resolve(req.result));
        tx.onerror = tx.onabort = () => (db.close(), reject(tx.error ?? new Error("IndexedDB refused the write")));
      }),
  );
}

/** Notes in IndexedDB, by chain instance and owner. A browser without it (private windows of some) keeps them for the session only. */
export class IndexedDbNoteStore implements GhostNoteStore {
  private readonly session = new Map<string, GhostNoteState>();

  async load(instance: string, owner: string): Promise<GhostNoteState | null> {
    const key = keyOf(instance, owner);
    try {
      const found = await request<GhostNoteState | undefined>("readonly", (s) => s.get(key));
      // The SDK checks every note opens the leaf it names before it trusts a record; this only checks whose it is.
      return found && found.instance === instance && found.owner === owner ? found : null;
    } catch {
      return this.session.get(key) ?? null;
    }
  }

  async save(state: GhostNoteState): Promise<void> {
    const key = keyOf(state.instance, state.owner);
    this.session.set(key, state);
    try {
      await request("readwrite", (s) => s.put(state, key));
    } catch {
      // No IndexedDB: the session's copy is all there is, and the next visit scans again.
    }
  }
}

/** Forgets every stored note of this origin (Forget this wallet). The chain still has them. */
export function clearGhostNotes(): Promise<void> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(DB);
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}
