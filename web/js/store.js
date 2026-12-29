// IndexedDB storage. Every write resolves only after the transaction has committed.
/** @typedef {import("./types").Catalog} Catalog */
/** @typedef {import("./types").Count} Count */
/** @typedef {import("./types").CountMode} CountMode */
/** @typedef {import("./types").Backup} Backup */
/** @typedef {import("./types").Unlisted} Unlisted */

/** @type {Promise<IDBDatabase> | null} */
let opening = null;

function openDb() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("kiem-ke", 1);
    request.onupgradeneeded = () => {
      for (const name of ["meta", "counts", "aliases"]) request.result.createObjectStore(name);
    };
    request.onsuccess = () => {
      // iOS may drop the connection while the app sleeps; reopen on the next call.
      request.result.onclose = () => (opening = null);
      resolve(request.result);
    };
    request.onerror = () => {
      opening = null;
      reject(request.error);
    };
  });
  return opening;
}

/** @param {(stores: (name: string) => IDBObjectStore) => void} work */
async function write(work) {
  const run = async () => {
    const tx = (await openDb()).transaction(["meta", "counts", "aliases"], "readwrite");
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error("Không lưu được dữ liệu."));
    });
    work((name) => tx.objectStore(name));
    await done;
  };
  try {
    await run();
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== "InvalidStateError") throw error;
    opening = null;
    await run();
  }
}

/** @template T @param {IDBRequest<T>} request @returns {Promise<T>} */
const result = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

export async function loadAll() {
  const tx = (await openDb()).transaction(["meta", "counts", "aliases"]);
  const [catalog, sinceBackup, countMode, hideZeroStock, unlisted, counts, aliasKeys, aliasCodes] = await Promise.all([
    result(tx.objectStore("meta").get("catalog")),
    result(tx.objectStore("meta").get("sinceBackup")),
    result(tx.objectStore("meta").get("countMode")),
    result(tx.objectStore("meta").get("hideZeroStock")),
    result(tx.objectStore("meta").get("unlisted")),
    result(tx.objectStore("counts").getAll()),
    result(tx.objectStore("aliases").getAllKeys()),
    result(tx.objectStore("aliases").getAll()),
  ]);
  return {
    catalog: /** @type {Catalog | null} */ (catalog ?? null),
    sinceBackup: Number(sinceBackup ?? 0),
    countMode: /** @type {CountMode} */ (countMode === "lot" ? "lot" : "qty"),
    hideZeroStock: Boolean(hideZeroStock),
    unlisted: /** @type {Unlisted[]} */ (unlisted ?? []),
    counts: new Map(/** @type {Count[]} */ (counts).map((c) => [c.code, c])),
    aliases: /** @type {Record<string, string>} */ (Object.fromEntries(aliasKeys.map((k, i) => [String(k), aliasCodes[i]]))),
  };
}

/** @param {Count} count @param {number} sinceBackup */
export const saveCount = (count, sinceBackup) =>
  write((store) => {
    store("counts").put(count, count.code);
    store("meta").put(sinceBackup, "sinceBackup");
  });

/** @param {Count[]} counts @param {number} sinceBackup */
export const saveCounts = (counts, sinceBackup) =>
  write((store) => {
    for (const count of counts) store("counts").put(count, count.code);
    store("meta").put(sinceBackup, "sinceBackup");
  });

/** @param {string} code @param {number} sinceBackup */
export const deleteCount = (code, sinceBackup) =>
  write((store) => {
    store("counts").delete(code);
    store("meta").put(sinceBackup, "sinceBackup");
  });

/** @param {string} id @param {string | null} code null removes the assignment @param {number} sinceBackup */
export const setAlias = (id, code, sinceBackup) =>
  write((store) => {
    if (code === null) store("aliases").delete(id);
    else store("aliases").put(code, id);
    store("meta").put(sinceBackup, "sinceBackup");
  });

/** @param {Unlisted[]} list @param {number} sinceBackup */
export const saveUnlisted = (list, sinceBackup) =>
  write((store) => {
    store("meta").put(list, "unlisted");
    store("meta").put(sinceBackup, "sinceBackup");
  });

export const markBackedUp = () => write((store) => store("meta").put(0, "sinceBackup"));

/** @param {CountMode} mode */
export const setCountMode = (mode) => write((store) => store("meta").put(mode, "countMode"));

/** @param {boolean} value */
export const setHideZeroStock = (value) => write((store) => store("meta").put(value, "hideZeroStock"));

/** Starts a new session: replaces the catalog and clears counts, but keeps assigned barcodes. @param {Catalog} catalog @param {number} sinceBackup */
export const replaceCatalog = (catalog, sinceBackup) =>
  write((store) => {
    store("counts").clear();
    store("meta").put(catalog, "catalog");
    store("meta").put(sinceBackup, "sinceBackup");
  });

/** Updates the product list of the running session; counts and assigned barcodes stay. @param {Catalog} catalog @param {number} sinceBackup */
export const updateCatalog = (catalog, sinceBackup) =>
  write((store) => {
    store("meta").put(catalog, "catalog");
    store("meta").put(sinceBackup, "sinceBackup");
  });

/** @param {Backup} backup */
export const restore = (backup) =>
  write((store) => {
    store("counts").clear();
    store("aliases").clear();
    store("meta").put(backup.catalog, "catalog");
    store("meta").put(0, "sinceBackup");
    store("meta").put(backup.countMode === "lot" ? "lot" : "qty", "countMode");
    store("meta").put(Boolean(backup.hideZeroStock), "hideZeroStock");
    store("meta").put(backup.unlisted ?? [], "unlisted");
    for (const c of backup.counts) store("counts").put(c, c.code);
    for (const [id, code] of Object.entries(backup.aliases)) store("aliases").put(code, id);
  });

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (/** @type {unknown} */ v) => typeof v === "string";
const isNumber = (/** @type {unknown} */ v) => typeof v === "number" && Number.isFinite(v);
/** @param {unknown} v @param {(item: Record<string, unknown>) => boolean} check */
const isListOf = (v, check) => Array.isArray(v) && v.every((item) => isObject(item) && check(item));

/** @param {string} text @returns {Backup} */
export function parseBackup(text) {
  const bad = new Error("Đây không phải file sao lưu của app kiểm kê, hoặc file đã hỏng.");
  /** @type {unknown} */
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw bad;
  }
  const isGood =
    isObject(data) && data.app === "kiem-ke" && data.version === 1 && isNumber(data.savedAt) &&
    (data.countMode === undefined || data.countMode === "qty" || data.countMode === "lot") &&
    (data.hideZeroStock === undefined || typeof data.hideZeroStock === "boolean") &&
    (data.unlisted === undefined || isListOf(data.unlisted, (u) => isText(u.barcode) && isText(u.name) && isText(u.note) && isNumber(u.at))) &&
    isObject(data.aliases) && Object.values(data.aliases).every(isText) &&
    isListOf(data.counts, (c) =>
      isText(c.code) && isNumber(c.at) && (c.qty === null || isNumber(c.qty)) &&
      isListOf(c.lots, (l) => isText(l.name) && isNumber(l.exp) && isNumber(l.qty))) &&
    isObject(data.catalog) && isText(data.catalog.fileName) && isNumber(data.catalog.importedAt) &&
    [data.catalog.recheck, data.catalog.recount].every((v) => v === undefined || (Array.isArray(v) && v.every(isText))) &&
    isListOf(data.catalog.products, (p) =>
      isText(p.code) && isText(p.name) && isNumber(p.stock) && isNumber(p.cost) &&
      Array.isArray(p.ids) && p.ids.every(isText) &&
      Array.isArray(p.units) && p.units.length > 0 && isListOf(p.units, (u) => isText(u.name) && isNumber(u.factor)) &&
      isListOf(p.lots, (l) => isText(l.name) && isNumber(l.exp) && isNumber(l.stock)));
  if (!isGood) throw bad;
  return /** @type {Backup} */ (/** @type {unknown} */ (data));
}
