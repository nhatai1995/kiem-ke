// Minimal .xlsx reading, plus writing by filling KiotViet's own stock-take template.
import { strFromU8, strToU8, unzipSync, zipSync } from "../vendor/fflate.js";
import { TEMPLATE_PARTS } from "./template.js";

/** @typedef {import("./types").CellValue} CellValue */
/** @typedef {{ code: string, qty: number | null, lots: import("./types").CountedLot[], diff: number, barcode?: string | null }} ExportRow */

const ENTITIES = /** @type {Record<string, string>} */ ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" });

/** @param {string} text */
function unescapeXml(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, body) => {
    if (body[0] !== "#") return ENTITIES[body] ?? all;
    const isHex = body[1].toLowerCase() === "x";
    return String.fromCodePoint(parseInt(body.slice(isHex ? 2 : 1), isHex ? 16 : 10));
  });
}

/** @param {CellValue} value */
function escapeXml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Joins the text runs of a string item, skipping phonetic hints. @param {string} xml */
function textOf(xml) {
  const runs = xml.replace(/<(?:\w+:)?rPh[\s>].*?<\/(?:\w+:)?rPh>/gs, "").matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([^<]*)</g);
  return unescapeXml([...runs].map((m) => m[1]).join(""));
}

/** @param {string} letters */
function columnIndex(letters) {
  return [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
}

/** @param {number} index */
export function columnLetters(index) {
  let out = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  return out;
}

/**
 * @param {string} attrs @param {string} body @param {string[]} shared
 * @returns {CellValue}
 */
function cellValue(attrs, body, shared) {
  const type = /\bt="(\w+)"/.exec(attrs)?.[1] ?? "n";
  if (type === "inlineStr") return textOf(body);
  const raw = /<(?:\w+:)?v(?:\s[^>]*)?>([^<]*)</.exec(body)?.[1];
  if (raw === undefined) return "";
  if (type === "s") return shared[Number(raw)] ?? "";
  if (type === "n") return Number(raw);
  return unescapeXml(raw);
}

/**
 * Reads the first worksheet as rows of cells. Missing cells are holes.
 * @param {Uint8Array} bytes
 * @returns {CellValue[][]}
 */
export function readSheet(bytes) {
  /** @type {Record<string, Uint8Array>} */
  let files;
  try {
    files = unzipSync(bytes, { filter: (f) => /^xl\/(sharedStrings|worksheets\/[^/]+)\.xml$/i.test(f.name) });
  } catch {
    throw new Error("File này không phải Excel (.xlsx) hoặc đã bị hỏng.");
  }
  const sheetName = Object.keys(files).filter((n) => n.includes("worksheets/")).sort()[0];
  if (!sheetName) throw new Error("Không tìm thấy bảng dữ liệu trong file Excel.");
  const sharedXml = files["xl/sharedStrings.xml"] ? strFromU8(files["xl/sharedStrings.xml"]) : "";
  const shared = [...sharedXml.matchAll(/<(?:\w+:)?si(?:\s[^>]*)?>(.*?)<\/(?:\w+:)?si>|<(?:\w+:)?si\s*\/>/gs)].map((m) => textOf(m[1] ?? ""));
  const xml = strFromU8(files[sheetName]);
  /** @type {CellValue[][]} */
  const rows = [];
  for (const row of xml.matchAll(/<(?:\w+:)?row(?:\s[^>]*[^/])?>(.*?)<\/(?:\w+:)?row>/gs)) {
    /** @type {CellValue[]} */
    const cells = [];
    for (const c of row[1].matchAll(/<(?:\w+:)?c(\s[^>]*?)?(?:\/>|>(.*?)<\/(?:\w+:)?c>)/gs)) {
      const attrs = c[1] ?? "";
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs)?.[1];
      cells[ref ? columnIndex(ref) : cells.length] = cellValue(attrs, c[2] ?? "", shared);
    }
    rows.push(cells);
  }
  return rows;
}

// Style ids defined by the template's styles.xml.
const STYLE = { header: 1, number: 7, date: 8 };

/** @param {number} x @param {number} y @param {CellValue | null} value @param {"text" | "date" | "number"} kind */
function templateCell(x, y, value, kind) {
  const style = y === 1 ? STYLE.header : kind === "date" ? STYLE.date : kind === "number" ? STYLE.number : 0;
  const type = y === 1 || kind === "text" ? "str" : "n";
  const open = `<x:c r="${columnLetters(x)}${y}"${style ? ` s="${style}"` : ""} t="${type}"`;
  return value === null ? `${open} />` : `${open}><x:v>${escapeXml(value)}</x:v></x:c>`;
}

/**
 * Builds the file KiotViet's stock-take screen imports.
 * KiotViet rejects the file when the Excel table range does not match the data, so both are written together.
 * @param {ExportRow[]} rows
 * @returns {Uint8Array}
 */
export function writeStockTake(rows) {
  const lotCount = Math.max(2, ...rows.map((r) => r.lots.length));
  const width = 2 + lotCount * 3 + 2;
  const heads = ["Mã hàng", "Số lượng"];
  /** @type {("text" | "date" | "number")[]} */
  const kinds = ["text", "number"];
  for (let i = 1; i <= lotCount; i++) {
    heads.push(`Lô ${i}`, `Hạn sử dụng ${i}`, `Số lượng ${i}`);
    kinds.push("text", "date", "number");
  }
  heads.push("Chênh lệch", "Mã vạch");
  kinds.push("number", "text");
  const lines = rows.map((r) => {
    const lotCells = r.lots.flatMap((l) => [l.name, l.exp, l.qty]);
    const pad = Array(lotCount * 3 - lotCells.length).fill(null);
    return /** @type {(CellValue | null)[]} */ ([r.code, r.qty, ...lotCells, ...pad, r.diff, r.barcode ?? null]);
  });
  const data = [heads, ...lines]
    .map((line, i) => `<x:row r="${i + 1}" spans="1:${width}">${line.map((v, x) => templateCell(x, i + 1, v, kinds[x])).join("")}</x:row>`)
    .join("");
  /** @type {Record<string, string>} */
  const slots = {
    COLS: heads.map((_, i) => `<x:col min="${i + 1}" max="${i + 1}" width="18" bestFit="1" customWidth="1" />`).join(""),
    DATA: data,
    REF: `A1:${columnLetters(width - 1)}${rows.length + 1}`,
    WIDTH: String(width),
    TABLECOLS: heads.map((h, i) => `<x:tableColumn id="${i + 1}" name="${h}" />`).join(""),
  };
  const files = Object.entries(TEMPLATE_PARTS).map(([name, text]) => [name, strToU8(text.replace(/\{\{(\w+)\}\}/g, (_, k) => slots[k]))]);
  return zipSync(Object.fromEntries(files));
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const SHEET_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const SHEET_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml";

/**
 * Writes a plain sheet of text, so barcodes keep their leading zeros. Not for KiotViet's import.
 * @param {string[][]} rows
 * @returns {Uint8Array}
 */
export function writeTextTable(rows) {
  // Control characters are not allowed in XML and would make Excel refuse the file.
  const clean = (/** @type {string} */ text) => escapeXml(text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, ""));
  const cell = (/** @type {string} */ text, /** @type {number} */ x, /** @type {number} */ y) =>
    `<c r="${columnLetters(x)}${y}" t="inlineStr"><is><t xml:space="preserve">${clean(text)}</t></is></c>`;
  const data = rows.map((row, i) => `<row r="${i + 1}">${row.map((v, x) => cell(v, x, i + 1)).join("")}</row>`).join("");
  const parts = {
    "[Content_Types].xml": `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${SHEET_TYPE}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${SHEET_TYPE}.worksheet+xml"/></Types>`,
    "_rels/.rels": `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${SHEET_NS}" xmlns:r="${OFFICE}"><sheets><sheet name="HangChuaCo" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${SHEET_NS}"><cols><col min="1" max="1" width="45" customWidth="1"/><col min="2" max="4" width="24" customWidth="1"/></cols><sheetData>${data}</sheetData></worksheet>`,
  };
  return zipSync(Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, strToU8(XML_HEAD + xml)])));
}
