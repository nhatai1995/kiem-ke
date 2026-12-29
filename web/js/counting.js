// Counting rules. A blank quantity is never silently saved as zero while the system still shows stock.
/** @typedef {import("./types").Product} Product */
/** @typedef {import("./types").Catalog} Catalog */
/** @typedef {import("./types").Count} Count */
/** @typedef {import("./types").CountMode} CountMode */
/** @typedef {import("./types").Unit} Unit */
/** @typedef {import("./types").Lot} Lot */
/** @typedef {import("./types").FormInput} FormInput */

// KiotViet's import was tried with up to six lots per product.
export const MAX_TESTED_LOTS = 6;

/** KiotViet can hold two lots with the same name but different expiry. @param {Lot} lot */
export const lotKey = (lot) => `${lot.name.trim().toUpperCase()}|${Math.floor(lot.exp)}`;

/** @param {string[]} values */
export const isBlank = (values) => values.every((v) => v.trim() === "");

/** @param {string[]} values @param {Unit[]} units */
export function toBase(values, units) {
  return units.reduce((sum, u, i) => sum + Number(values[i] || 0) * u.factor, 0);
}

/** @param {Count} count */
export const totalOf = (count) => (count.qty === null ? count.lots.reduce((s, l) => s + l.qty, 0) : count.qty);

/** Converts a lot-based count into a quantity-only count while keeping its total. @param {Count} count @returns {Count} */
export function toQuantityCount(count) {
  return { code: count.code, at: count.at, qty: totalOf(count), lots: [] };
}

/** @param {number} total @param {Unit[]} units */
export function describeQuantity(total, units) {
  let rest = Math.abs(total);
  const parts = [];
  for (const u of units) {
    const n = u.factor === 1 ? rest : Math.floor(rest / u.factor);
    rest -= n * u.factor;
    if (n) parts.push(`${n.toLocaleString("vi-VN")} ${u.name}`);
  }
  if (!parts.length) return `0 ${units[units.length - 1].name}`;
  return (total < 0 ? "-" : "") + parts.join(" + ");
}

/** @param {string[]} values */
const isValid = (values) => values.every((v) => /^\d{0,7}$/.test(v.trim()));

/**
 * @param {Product} product @param {FormInput} input @param {number} now
 * @returns {{ count: Count } | { error: string }}
 */
export function buildCount(product, input, now) {
  const { lots, plain, mode } = input;
  if (![plain, ...lots.map((l) => l.values)].every(isValid)) return { error: "Số lượng chỉ được nhập số nguyên." };
  if (!lots.length) {
    if (isBlank(plain)) return { error: "Chưa nhập số lượng." };
    return { count: { code: product.code, at: now, qty: toBase(plain, product.units), lots: [] } };
  }
  const seen = new Set();
  for (const lot of lots) {
    if (lot.isNew && !lot.name.trim()) return { error: "Lô mới chưa có số lô." };
    if (seen.has(lotKey(lot))) return { error: `Lô ${lot.name} bị trùng.` };
    seen.add(lotKey(lot));
  }
  if (lots.every((l) => isBlank(l.values))) return { error: "Chưa nhập số lượng lô nào." };
  const forgotten = lots.filter((l) => isBlank(l.values) && (l.isNew || (mode !== "add" && l.stock !== 0)));
  if (forgotten.length) return { error: `Chưa nhập lô ${forgotten.map((l) => l.name).join(", ")}. Nếu đã hết hàng, hãy nhập 0.` };
  // A lot left blank while adding was not looked at, so it must not turn into a counted zero.
  const entered = mode === "add" ? lots.filter((l) => !isBlank(l.values)) : lots;
  const counted = entered.map((l) => ({ name: l.name.trim(), exp: l.exp, qty: toBase(l.values, product.units) }));
  return { count: { code: product.code, at: now, qty: null, lots: counted } };
}

/** Adds a second pass, for stock kept in more than one place. @param {Count} before @param {Count} extra @returns {Count} */
export function mergeCounts(before, extra) {
  if (before.qty !== null && extra.qty !== null) return { ...extra, qty: before.qty + extra.qty };
  if (before.qty !== null) throw new Error("Lần trước đếm không theo lô. Hãy chọn Đếm lại.");
  if (extra.qty !== null) throw new Error("Lần trước đếm theo lô. Hãy chọn Đếm lại.");
  const lots = new Map(before.lots.map((l) => [lotKey(l), l]));
  for (const l of extra.lots) lots.set(lotKey(l), { ...l, qty: l.qty + (lots.get(lotKey(l))?.qty ?? 0) });
  return { ...extra, lots: [...lots.values()] };
}

/** Records a product as sold out: zero total in qty mode, or every known lot set to zero in lot mode. @param {Product} p @param {number} now @param {CountMode} [countMode] @returns {Count} */
export function zeroCount(p, now, countMode = "lot") {
  if (countMode === "qty" || !p.lots.length) return { code: p.code, at: now, qty: 0, lots: [] };
  return { code: p.code, at: now, qty: null, lots: p.lots.map(({ name, exp }) => ({ name, exp, qty: 0 })) };
}

/** @param {Product} before @param {Product} after */
function hasUnitChange(before, after) {
  const baseName = (/** @type {Product} */ p) => p.units[p.units.length - 1].name;
  return baseName(before) !== baseName(after) || before.units.some((u) => after.units.some((n) => n.name === u.name && n.factor !== u.factor));
}

/** Whether a count made against the old product data may be wrong for the new data. @param {Count} count @param {Product} before @param {Product} after */
function isOutdated(count, before, after) {
  if (before.stock !== after.stock || hasUnitChange(before, after)) return true;
  if (count.qty !== null) return false;
  const lots = (/** @type {Product} */ p) => p.lots.filter((l) => l.stock !== 0).map((l) => `${lotKey(l)}|${l.stock}`).sort().join("\n");
  return lots(before) !== lots(after);
}

/** Codes still waiting for a new look since the last update. @param {Catalog | null} catalog @param {Map<string, Count>} counts */
export function pendingRecheck(catalog, counts) {
  return (catalog?.recheck ?? []).filter((code) => (counts.get(code)?.at ?? Infinity) < (catalog?.importedAt ?? 0));
}

/**
 * Whether a waiting count cannot simply be confirmed: its units changed, or a lot in stock was never counted.
 * @param {Catalog | null} catalog @param {Product} product @param {Count} count
 */
export function mustRecount(catalog, product, count) {
  if (catalog?.recount?.includes(product.code)) return true;
  if (count.qty !== null) return false;
  const counted = new Set(count.lots.map(lotKey));
  return product.lots.some((l) => l.stock !== 0 && !counted.has(lotKey(l)));
}

/**
 * Compares the running session with a new product list.
 * @param {Catalog} catalog @param {Product[]} products @param {Map<string, Count>} counts
 */
export function planUpdate(catalog, products, counts) {
  const before = new Map(catalog.products.map((p) => [p.code, p]));
  const after = new Map(products.map((p) => [p.code, p]));
  const waiting = new Set(pendingRecheck(catalog, counts));
  /** @type {string[]} */
  const recheck = [];
  /** @type {string[]} */
  const recount = [];
  /** @type {string[]} */
  const missing = [];
  for (const [code, count] of counts) {
    const [old, now] = [before.get(code), after.get(code)];
    if (!now) missing.push(code);
    // A product that was gone and came back cannot be compared, so it needs a look too.
    if (waiting.has(code) || (now && (!old || isOutdated(count, old, now)))) recheck.push(code);
    if ((waiting.has(code) && catalog.recount?.includes(code)) || (now && (!old || hasUnitChange(old, now)))) recount.push(code);
  }
  return {
    added: products.filter((p) => !before.has(p.code)).length,
    removed: catalog.products.filter((p) => !after.has(p.code)).length,
    recheck,
    recount,
    missing,
  };
}

/** @param {Product[]} products @param {Map<string, Count>} counts */
export function summarize(products, counts) {
  /** @type {{ product: Product, count: Count, diff: number }[]} */
  const counted = [];
  /** @type {Product[]} */
  const uncounted = [];
  let inStock = 0;
  for (const product of products) {
    const count = counts.get(product.code);
    if (product.stock !== 0) inStock++;
    if (count) counted.push({ product, count, diff: totalOf(count) - product.stock });
    else if (product.stock !== 0) uncounted.push(product);
  }
  // Lots can be off even when the total matches.
  const different = counted.filter(({ product, count, diff }) => {
    const stock = new Map(product.lots.map((l) => [lotKey(l), l.stock]));
    return diff !== 0 || count.lots.some((l) => l.qty !== (stock.get(lotKey(l)) ?? 0));
  });
  const value = (/** @type {number} */ sign) =>
    counted.filter((c) => c.diff * sign > 0).reduce((s, c) => s + c.diff * c.product.cost, 0);
  return { counted, uncounted, different, inStock, surplus: value(1), shortage: value(-1) };
}

/**
 * KiotViet treats a lot left out of the file as missing stock, so only lots that are zero on both sides may be dropped.
 * @param {Product[]} products @param {Map<string, Count>} counts @param {Record<string, string>} [aliases]
 */
export function exportRows(products, counts, aliases = {}) {
  /** @type {Map<string, string[]>} */
  const barcodesByCode = new Map();
  for (const [id, code] of Object.entries(aliases)) {
    const list = barcodesByCode.get(code) ?? [];
    list.push(id);
    barcodesByCode.set(code, list);
  }
  return products.flatMap((p) => {
    const count = counts.get(p.code);
    if (!count) return [];
    const stock = new Map(p.lots.map((l) => [lotKey(l), l.stock]));
    let lots = count.lots.filter((l) => l.qty !== 0 || stock.has(lotKey(l)));
    if (lots.length > MAX_TESTED_LOTS) lots = lots.filter((l) => l.qty !== 0 || stock.get(lotKey(l)) !== 0);
    // A product whose only lots were new ones counted as zero still needs a quantity.
    const qty = count.qty ?? (lots.length ? null : 0);
    const diff = totalOf(count) - p.stock;
    const barcode = barcodesByCode.get(p.code)?.join(", ") || null;
    return [{ code: p.code, qty, lots, diff, barcode }];
  });
}
