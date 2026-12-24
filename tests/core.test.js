import assert from "node:assert/strict";
import { test } from "node:test";
import { buildIndex, formatSerial, parseCatalog, parseExpiry } from "../web/js/catalog.js";
import { buildCount, describeQuantity, exportRows, mergeCounts, summarize, zeroCount } from "../web/js/counting.js";
import { parseBackup } from "../web/js/store.js";
import { readSheet, writeStockTake } from "../web/js/xlsx.js";
import { sampleRows } from "./sample.js";

const products = parseCatalog(sampleRows());
const index = buildIndex(products);
const get = (code) => index.byCode.get(code);
const input = (p, values, mode = "first") => ({
  mode,
  plain: ["", "", ""].slice(0, p.units.length),
  lots: p.lots.map((l, i) => ({ ...l, isNew: false, values: values[i] })),
});

test("groups other units under the base product, largest first", () => {
  assert.equal(products.length, 5);
  assert.deepEqual(get("P1").units.map((u) => u.factor), [48, 12, 1]);
  assert.equal(index.find("P1-2", {}), get("P1"));
});

test("reports missing columns and unreadable expiry instead of guessing", () => {
  assert.throws(() => parseCatalog([["Mã hàng"]]), /thiếu cột/);
  const rows = sampleRows();
  rows[1][rows[0].indexOf("Hạn sử dụng 1")] = "không rõ";
  assert.throws(() => parseCatalog(rows), /Dòng 2: hạn sử dụng/);
});

test("finds by barcode, leading-zero variant, assigned barcode and accentless name", () => {
  assert.equal(index.find("0123456789012", {}), get("P2"));
  assert.equal(index.find("123456789012", {}), get("P2"));
  assert.equal(index.find("999", { 999: "SP3" }), get("SP3"));
  assert.equal(index.find("999", {}), undefined);
  assert.deepEqual(index.search("bang dinh", 5), [get("SP3")]);
  assert.deepEqual(index.search("DINH bang", 5), [get("SP3")]);
  assert.deepEqual(index.search("  ", 5), []);
});

test("parses the expiry formats printed on boxes", () => {
  const show = (t) => (parseExpiry(t) ? formatSerial(parseExpiry(t)) : null);
  assert.equal(parseExpiry("01/02/2030"), 47515);
  assert.equal(show("311230"), "31/12/2030");
  assert.equal(show("31122030"), "31/12/2030");
  assert.equal(show("1230"), "01/12/2030");
  assert.equal(show("12/2030"), "01/12/2030");
  for (const bad of ["", "310230", "1330", "5", "01/01/1999"]) assert.equal(show(bad), null, bad);
});

test("converts mixed units to the base unit", () => {
  const { count } = buildCount(get("P1"), input(get("P1"), [["3", "2", "5"]]), 1);
  assert.equal(count.lots[0].qty, 173);
  assert.equal(describeQuantity(173, get("P1").units), "3 Hộp + 2 Vỉ + 5 Viên");
  assert.equal(describeQuantity(-12, get("P1").units), "-1 Vỉ");
  assert.equal(describeQuantity(0, get("P1").units), "0 Viên");
});

test("refuses to save while a lot with stock is blank", () => {
  const p = get("P2");
  assert.match(buildCount(p, input(p, [[""], ["4"], [""]]), 1).error, /Chưa nhập lô C/);
  assert.match(buildCount(p, input(p, [[""], [""], [""]]), 1).error, /Chưa nhập/);
  assert.match(buildCount(p, input(p, [[""], ["1.5"], ["2"]]), 1).error, /số nguyên/);
  assert.deepEqual(buildCount(p, input(p, [[""], ["0"], ["2"]]), 1).count.lots.map((l) => l.qty), [0, 0, 2]);
});

test("rejects a new lot that duplicates name and expiry but allows a different expiry", () => {
  const p = get("P2");
  const withLot = (exp) => {
    const f = input(p, [["0"], ["1"], ["2"]]);
    f.lots.push({ name: " a ", exp, stock: 0, isNew: true, values: ["1"] });
    return buildCount(p, f, 1);
  };
  assert.match(withLot(p.lots.find((l) => l.name === "A").exp).error, /trùng/);
  assert.equal(withLot(48000).count.lots.length, 4);
});

test("adding a second pass sums per lot and allows untouched lots", () => {
  const p = get("P2");
  const first = buildCount(p, input(p, [["0"], ["1"], ["2"]]), 1).count;
  const more = buildCount(p, input(p, [[""], ["5"], [""]], "add"), 2).count;
  assert.deepEqual(mergeCounts(first, more).lots.map((l) => l.qty), [0, 6, 2]);
  const plain = (qty) => ({ code: "SP3", at: 1, qty, lots: [] });
  assert.equal(mergeCounts(plain(2), plain(3)).qty, 5);
});

test("summary flags uncounted stock and lot swaps with an equal total", () => {
  const p = get("P2");
  const swapped = buildCount(p, input(p, [["0"], ["3"], ["4"]]), 1).count;
  const s = summarize(products, new Map([["P2", swapped], ["SP3", { code: "SP3", at: 1, qty: 5, lots: [] }]]));
  assert.deepEqual(s.uncounted.map((x) => x.code), ["P1", "P7"]);
  assert.deepEqual(s.different.map((x) => x.product.code), ["P2", "SP3"]);
  assert.equal(s.shortage, -2 * 1000);
});

test("export keeps every lot that has stock, even when more than six lots", () => {
  const p7 = get("P7");
  const count = zeroCount(p7, 1);
  count.lots.push({ name: "NEW", exp: 48000, qty: 3 }, { name: "EMPTY", exp: 48001, qty: 0 });
  const [row] = exportRows(products, new Map([["P7", count]]));
  assert.deepEqual(row.lots.map((l) => l.name), ["L2", "L3", "L4", "L5", "L6", "NEW"]);
  assert.equal(row.qty, null);
});

test("export leaves out uncounted products and gives a quantity when no lot remains", () => {
  const count = { code: "SP9", at: 1, qty: null, lots: [{ name: "X", exp: 48000, qty: 0 }] };
  assert.deepEqual(exportRows(products, new Map([["SP9", count]])), [{ code: "SP9", qty: 0, lots: [] }]);
});

test("written file reads back exactly, with escaped lot names", () => {
  const rows = readSheet(writeStockTake([
    { code: "SP3", qty: 7, lots: [] },
    { code: "P2", qty: null, lots: ["A&<\"1", "007", "C"].map((name, i) => ({ name, exp: 47515 + i, qty: i })) },
  ]));
  assert.equal(rows[0].length, 11);
  assert.deepEqual(rows[1].slice(0, 3), ["SP3", 7, ""]);
  assert.deepEqual(rows[2], ["P2", "", "A&<\"1", 47515, 0, "007", 47516, 1, "C", 47517, 2]);
});

test("rejects files that are not xlsx or not a backup", () => {
  assert.throws(() => readSheet(new Uint8Array([1, 2, 3])), /không phải Excel/);
  assert.throws(() => parseBackup("{"), /sao lưu/);
  assert.throws(() => parseBackup('{"app":"kiem-ke","version":1}'), /sao lưu/);
  const good = { app: "kiem-ke", version: 1, savedAt: 1, aliases: { 1: "P1" }, counts: [zeroCount(get("P2"), 1)], catalog: { fileName: "a", importedAt: 1, products } };
  assert.deepEqual(parseBackup(JSON.stringify(good)), good);
});
