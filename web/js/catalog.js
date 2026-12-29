// Turns KiotViet's product export into products, and finds products by code or name.
/** @typedef {import("./types").Product} Product */
/** @typedef {import("./types").CellValue} CellValue */

const REQUIRED = ["Mã hàng", "Mã vạch", "Tên hàng", "Giá vốn", "Tồn kho", "ĐVT", "Mã ĐVT Cơ bản", "Quy đổi"];
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
const DAY_MS = 86400000;

/** @param {number} d @param {number} m @param {number} y @returns {number | null} */
export function toSerial(d, m, y) {
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCDate() !== d || date.getUTCMonth() !== m - 1) return null;
  return Math.round((date.getTime() - EXCEL_EPOCH) / DAY_MS);
}

/** @param {number} serial */
export function formatSerial(serial) {
  const date = new Date(EXCEL_EPOCH + Math.floor(serial) * DAY_MS);
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}`;
}

/**
 * Accepts 31/12/2030, 311230, 31122030, or month and year only (12/30, 1230, 12/2030) meaning the 1st.
 * @param {string} text @returns {number | null}
 */
export function parseExpiry(text) {
  const parts = text.trim().split(/[^\d]+/).filter(Boolean);
  const digits = parts.join("");
  let fields = parts;
  if (parts.length === 1) {
    if (digits.length === 4) fields = [digits.slice(0, 2), digits.slice(2)];
    else if (digits.length === 6 || digits.length === 8) fields = [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)];
    else return null;
  }
  if (fields.length === 2) fields = ["1", ...fields];
  if (fields.length !== 3) return null;
  const [d, m, y] = fields.map(Number);
  const year = y < 100 ? 2000 + y : y;
  if (year < 2000 || year > 2099) return null;
  return toSerial(d, m, year);
}

/** UPC-A and EAN-13 with a leading zero are the same barcode. @param {string} id */
export function normalizeId(id) {
  const text = id.trim().toUpperCase();
  return /^0\d{12}$/.test(text) ? text.slice(1) : text;
}

/** @param {CellValue[][]} rows @returns {Product[]} */
export function parseCatalog(rows) {
  const head = (rows[0] ?? []).map((h) => String(h ?? "").trim());
  const missing = REQUIRED.filter((h) => !head.includes(h));
  if (missing.length) throw new Error(`File thiếu cột: ${missing.join(", ")}. Hãy dùng file xuất danh sách sản phẩm từ KiotViet.`);
  const at = (/** @type {CellValue[]} */ row, /** @type {string} */ name) => row[head.indexOf(name)] ?? "";
  const text = (/** @type {CellValue[]} */ row, /** @type {string} */ name) => String(at(row, name)).trim();
  /** @param {CellValue[]} row @param {number} line @param {string} name */
  const number = (row, line, name) => {
    const value = Number(at(row, name) || 0);
    if (!Number.isFinite(value)) throw new Error(`Dòng ${line}: cột "${name}" không phải là số.`);
    return value;
  };
  const lotSlots = head.map((h) => /^Lô (\d+)$/.exec(h)?.[1]).filter((n) => n !== undefined);
  /** @type {Map<string, Product>} */
  const products = new Map();
  /** @type {{ line: number, row: CellValue[] }[]} */
  const otherUnits = [];

  rows.slice(1).forEach((row, i) => {
    const line = i + 2;
    const code = text(row, "Mã hàng");
    if (!code) return;
    if (text(row, "Mã ĐVT Cơ bản")) {
      otherUnits.push({ line, row });
      return;
    }
    if (products.has(code)) throw new Error(`Dòng ${line}: mã hàng ${code} bị trùng.`);
    const lots = lotSlots.filter((n) => text(row, `Lô ${n}`)).map((n) => {
      const raw = at(row, `Hạn sử dụng ${n}`);
      const exp = typeof raw === "number" ? raw : parseExpiry(raw);
      if (!exp) throw new Error(`Dòng ${line}: hạn sử dụng của lô ${text(row, `Lô ${n}`)} không đọc được.`);
      return { name: text(row, `Lô ${n}`), exp, stock: number(row, line, `Tồn ${n}`) };
    });
    products.set(code, {
      code,
      name: text(row, "Tên hàng"),
      ids: [text(row, "Mã vạch"), code].filter(Boolean).map(normalizeId),
      units: [{ name: text(row, "ĐVT") || "Cái", factor: 1 }],
      stock: number(row, line, "Tồn kho"),
      cost: number(row, line, "Giá vốn"),
      lots: lots.sort((a, b) => a.exp - b.exp),
    });
  });
  for (const { line, row } of otherUnits) {
    const base = products.get(text(row, "Mã ĐVT Cơ bản"));
    if (!base) throw new Error(`Dòng ${line}: không tìm thấy đơn vị cơ bản ${text(row, "Mã ĐVT Cơ bản")}.`);
    base.ids.push(...[text(row, "Mã vạch"), text(row, "Mã hàng")].filter(Boolean).map(normalizeId));
    const factor = number(row, line, "Quy đổi");
    if (factor > 1) base.units.push({ name: text(row, "ĐVT"), factor });
    base.units.sort((a, b) => b.factor - a.factor);
  }
  if (!products.size) throw new Error("File không có sản phẩm nào.");
  return [...products.values()];
}

/** @param {string} text */
export function plainText(text) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase();
}

/** @param {Product[]} products */
export function buildIndex(products) {
  /** @type {Map<string, Product>} */
  const byCode = new Map(products.map((p) => [p.code, p]));
  /** @type {Map<string, Product>} */
  const byId = new Map();
  for (const p of products) for (const id of p.ids) if (!byId.has(id)) byId.set(id, p);
  const searchable = products.map((p) => ({ product: p, name: plainText(p.name), all: plainText(`${p.name} ${p.ids.join(" ")}`) }));
  return {
    byCode,
    /** @param {string} id @param {Record<string, string>} aliases */
    find(id, aliases) {
      const key = normalizeId(id);
      return byId.get(key) ?? byCode.get(aliases[key] ?? "");
    },
    /** @param {string} query @param {number} limit @param {(p: Product) => boolean} [predicate] */
    search(query, limit, predicate) {
      const words = plainText(query).split(/\s+/).filter(Boolean);
      if (!words.length) return [];
      const phrase = words.join(" ");
      const rank = (/** @type {string} */ name) => (name.startsWith(phrase) ? 0 : name.includes(phrase) ? 1 : 2);
      return searchable
        .filter((s) => (!predicate || predicate(s.product)) && words.every((w) => s.all.includes(w)))
        .sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
        .slice(0, limit)
        .map((s) => s.product);
    },
  };
}
