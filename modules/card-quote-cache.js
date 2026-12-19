const DB_NAME = "vegas-v13-card-quotes";
const DB_VERSION = 1;
const STORE = "quotes";

let databasePromise = null;

function openDatabase() {
  if (!("indexedDB" in globalThis)) return Promise.reject(new Error("IndexedDB unavailable"));
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "contract" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Card quote database open failed"));
    request.onblocked = () => reject(new Error("Card quote database upgrade blocked"));
  }).catch(error => {
    databasePromise = null;
    throw error;
  });
  return databasePromise;
}

export async function readCardQuoteCache() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const request = tx.objectStore(STORE).getAll();
    request.onsuccess = () => resolve(request.result.filter(row =>
      row && typeof row.contract === "string" &&
      Number.isFinite(Number(row.last)) && Number(row.last) > 0 &&
      Number.isFinite(Number(row.updatedAt))
    ));
    request.onerror = () => reject(request.error || new Error("Card quote cache read failed"));
    tx.onabort = () => reject(tx.error || new Error("Card quote cache read aborted"));
  });
}

export async function writeCardQuoteCache(contract, last, open) {
  if (typeof contract !== "string" || !(Number(last) > 0) || !Number.isFinite(Number(last))) return false;
  const row = {
    contract,
    last: Number(last),
    open: Number.isFinite(Number(open)) && Number(open) > 0 ? Number(open) : null,
    updatedAt: Date.now()
  };
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(row);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error || new Error("Card quote cache write failed"));
    tx.onabort = () => reject(tx.error || new Error("Card quote cache write aborted"));
  });
}
