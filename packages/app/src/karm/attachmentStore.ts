/**
 * Attachment bytes for unsent messages that don't fit in localStorage.
 * IndexedDB keeps them on the device until the computer confirms the message,
 * so closing the app while offline doesn't lose a large file.
 */
const DB_NAME = "karm-outbox";
const STORE = "attachments";
const memory = new Map<string, string>();
let opening: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  if (opening) return opening;
  opening = new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, 1);
    } catch {
      return resolve(null);
    }
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  return opening;
}

export async function putAttachmentData(id: string, data: string): Promise<void> {
  memory.set(id, data);
  const db = await open();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(data, id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getAttachmentData(id: string): Promise<string | undefined> {
  const kept = memory.get(id);
  if (kept !== undefined) return kept;
  const db = await open();
  if (!db) return undefined;
  const value = await new Promise<string | undefined>((resolve) => {
    try {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(id);
      req.onsuccess = () => resolve(typeof req.result === "string" ? req.result : undefined);
      req.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
  if (value !== undefined) memory.set(id, value);
  return value;
}

export async function removeAttachmentData(ids: string[]): Promise<void> {
  if (!ids.length) return;
  for (const id of ids) memory.delete(id);
  const db = await open();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, "readwrite");
      for (const id of ids) tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}
