import assert from "node:assert/strict";
import { test } from "node:test";
import { buildIndex, formatSerial, parseCatalog, parseExpiry } from "../web/js/catalog.js";
import { buildCount, describeQuantity, exportRows, mergeCounts, mustRecount, pendingRecheck, planUpdate, summarize, toQuantityCount, zeroCount } from "../web/js/counting.js";
import { parseBackup } from "../web/js/store.js";
import { draftFrom, putUnlisted, unlistedRows } from "../web/js/unlisted.js";
import { readSheet, writeStockTake, writeTextTable } from "../web/js/xlsx.js";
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
  assert.equal(row.diff, -2);
});

test("export leaves out uncounted products and gives a quantity when no lot remains", () => {
  const count = { code: "SP9", at: 1, qty: null, lots: [{ name: "X", exp: 48000, qty: 0 }] };
  assert.deepEqual(exportRows(products, new Map([["SP9", count]])), [{ code: "SP9", qty: 0, lots: [], diff: 0, barcode: null }]);
});

test("written file reads back exactly, with escaped lot names, diff, and barcode columns", () => {
  const rows = readSheet(writeStockTake([
    { code: "SP3", qty: 7, lots: [], diff: 0, barcode: "0123456789012" },
    { code: "P2", qty: null, lots: ["A&<\"1", "007", "C"].map((name, i) => ({ name, exp: 47515 + i, qty: i })), diff: -4, barcode: null },
  ]));
  assert.equal(rows[0].length, 13);
  assert.equal(rows[0][11], "Chênh lệch");
  assert.equal(rows[0][12], "Mã vạch");
  assert.deepEqual(rows[1].slice(0, 3), ["SP3", 7, ""]);
  assert.equal(rows[1][11], 0);
  assert.equal(rows[1][12], "0123456789012");
  assert.deepEqual(rows[2], ["P2", "", "A&<\"1", 47515, 0, "007", 47516, 1, "C", 47517, 2, -4, ""]);
});

test("parses catalogs without lot columns", () => {
  const plainRows = [
    ["Mã hàng", "Mã vạch", "Tên hàng", "Giá vốn", "Tồn kho", "ĐVT", "Mã ĐVT Cơ bản", "Quy đổi"],
    ["SP1", "111", "Hàng Mẫu", 1000, 5, "Hộp", "", 1],
  ];
  const parsed = parseCatalog(plainRows);
  assert.equal(parsed.length, 1);
  assert.deepEqual(parsed[0].lots, []);
  assert.equal(parsed[0].stock, 5);
});

test("filters search results before applying the limit", () => {
  const withStock = index.search("mau", 1, (p) => p.stock !== 0);
  assert.deepEqual(withStock.map((p) => p.code), ["P2"]);
  assert.deepEqual(index.search("gac", 5, (p) => p.stock !== 0), []);
});

test("supports quantity-only zero counts and rejects mixing qty and lot passes", () => {
  const p2 = get("P2");
  assert.deepEqual(zeroCount(p2, 42, "qty"), { code: "P2", at: 42, qty: 0, lots: [] });
  assert.throws(() => mergeCounts({ code: "P2", at: 1, qty: 0, lots: [] }, zeroCount(p2, 2, "lot")), /Đếm lại/);
  assert.throws(() => mergeCounts(zeroCount(p2, 1, "lot"), { code: "P2", at: 2, qty: 3, lots: [] }), /Đếm lại/);
});

test("converts lot-based counts into quantity-only counts while keeping totals", () => {
  const lotCount = { code: "P2", at: 99, qty: null, lots: [{ name: "A", exp: 47100, qty: 2 }, { name: "B", exp: 47200, qty: 5 }] };
  assert.deepEqual(toQuantityCount(lotCount), { code: "P2", at: 99, qty: 7, lots: [] });
});

test("summary matches quantity-only counts by total even for multi-lot products", () => {
  const s = summarize(products, new Map([["P2", { code: "P2", at: 1, qty: 7, lots: [] }]]));
  assert.deepEqual(s.different, []);
});

test("quantity-only export writes total to column B, diff in column I, and added barcodes in column J", () => {
  const rows = readSheet(writeStockTake(exportRows(products, new Map([
    ["P1", { code: "P1", at: 1, qty: 180, lots: [] }],
    ["P2", { code: "P2", at: 1, qty: 7, lots: [] }],
    ["SP3", { code: "SP3", at: 1, qty: 10, lots: [] }],
  ]), { "8931234567890": "SP3", "8931234567891": "SP3" })));
  assert.equal(rows[0].length, 10);
  assert.equal(rows[0][8], "Chênh lệch");
  assert.equal(rows[0][9], "Mã vạch");
  assert.deepEqual(rows[1], ["P1", 180, "", "", "", "", "", "", -12, ""]);
  assert.deepEqual(rows[2], ["P2", 7, "", "", "", "", "", "", 0, ""]);
  assert.deepEqual(rows[3], ["SP3", 10, "", "", "", "", "", "", 3, "8931234567890, 8931234567891"]);
});

test("an update keeps counts and lists those whose stock, lots or units changed", () => {
  const catalog = { fileName: "a", importedAt: 5, products };
  const qty = (code) => [code, { code, at: 10, qty: 1, lots: [] }];
  const counts = new Map([qty("P1"), qty("P2"), qty("SP3"), qty("SP9"), ["P7", zeroCount(get("P7"), 10)]]);
  const rows = sampleRows();
  rows[3][7] = 50; // P1: a box now holds 50
  rows[4][9] = 3; // P2: same total, other lot stock, but counted without lots
  rows[4][15] = 4;
  rows[7][12] = 47009; // P7: a lot counted by lot changed its expiry
  rows[5][4] = 6; // SP3: sold one
  const plan = planUpdate(catalog, parseCatalog([...rows.filter((r) => r[0] !== "SP9"), ["MOI", "", "Hàng Mới", 1, 2, "Hộp", "", 1]]), counts);
  assert.deepEqual(plan, { added: 1, removed: 1, recheck: ["P1", "SP3", "P7"], recount: ["P1"], missing: ["SP9"] });

  const next = { ...catalog, importedAt: 20, recheck: plan.recheck };
  counts.set("P1", { code: "P1", at: 30, qty: 2, lots: [] });
  assert.deepEqual(pendingRecheck(next, counts), ["SP3", "P7"]);
  // Another update with the same data must not lose what still waits.
  assert.deepEqual(planUpdate(next, products, new Map([qty("SP3")])).recheck, ["SP3"]);
});

test("a count cannot be confirmed when units changed or a lot in stock was not counted", () => {
  const p2 = get("P2");
  const byLot = { code: "P2", at: 1, qty: null, lots: [{ name: "b", exp: 47200, qty: 4 }] };
  assert.equal(mustRecount(null, p2, byLot), true); // lot C holds 3
  assert.equal(mustRecount(null, p2, { ...byLot, lots: [...byLot.lots, { name: "C", exp: 47300, qty: 0 }] }), false);
  assert.equal(mustRecount(null, p2, toQuantityCount(byLot)), false);

  const old = { code: "P1", at: 1, qty: 96, lots: [] };
  const catalog = { fileName: "a", importedAt: 5, products, recheck: ["P1"], recount: ["P1"] };
  assert.equal(mustRecount(catalog, get("P1"), old), true);
  // A later update without changes keeps the reason until the product is counted again.
  assert.deepEqual(planUpdate(catalog, products, new Map([["P1", old]])).recount, ["P1"]);
  assert.deepEqual(planUpdate(catalog, products, new Map([["P1", { ...old, at: 9 }]])).recount, []);
});

test("adding stock leaves a blank lot uncounted instead of zero", () => {
  const p2 = get("P2");
  const before = { code: "P2", at: 1, qty: null, lots: [{ name: "B", exp: 47200, qty: 4 }] };
  const add = (c) => mergeCounts(before, buildCount(p2, input(p2, p2.lots.map((l) => [{ B: "1", C: c }[l.name] ?? ""]), "add"), 2).count);
  assert.deepEqual(add("").lots, [{ name: "B", exp: 47200, qty: 5 }]);
  assert.equal(mustRecount(null, p2, add("")), true);
  assert.equal(mustRecount(null, p2, add("0")), false);
});

test("unlisted products are kept once each and export as text", () => {
  const entry = (name, barcode = "", note = "") => ({ name, barcode, note, at: 1 });
  const { list } = putUnlisted([], entry(" Kem & <Mẫu> ", "0000000000017", "3 hộp"), null);
  assert.match(putUnlisted(list, entry("Tên khác", list[0].barcode), null).error, /đã được lưu/);
  assert.match(putUnlisted(list, entry(" "), null).error, /Hãy nhập/);
  const two = putUnlisted(list, entry("Dầu Gió Mẫu"), null).list;
  assert.match(putUnlisted(two, entry("dau gio mau"), null).error, /đã được lưu/);
  const edited = putUnlisted(two, { ...two[1], note: "kệ 2" }, two[1]).list;
  assert.deepEqual(edited.map((e) => e.note), ["3 hộp", "kệ 2"]);
  const rows = readSheet(writeTextTable(unlistedRows(edited)));
  assert.deepEqual(rows.map((r) => r.slice(0, 3)), [
    ["Tên sản phẩm", "Mã vạch", "Số lượng, ghi chú"], ["Kem & <Mẫu>", list[0].barcode, "3 hộp"], ["Dầu Gió Mẫu", "", "kệ 2"],
  ]);
  assert.deepEqual([draftFrom(" 2000000000053 "), draftFrom("dầu gió")], [{ barcode: "2000000000053", name: "" }, { barcode: "", name: "dầu gió" }]);
});

test("rejects files that are not xlsx or not a backup", () => {
  assert.throws(() => readSheet(new Uint8Array([1, 2, 3])), /không phải Excel/);
  assert.throws(() => parseBackup("{"), /sao lưu/);
  assert.throws(() => parseBackup('{"app":"kiem-ke","version":1}'), /sao lưu/);
  const base = { app: "kiem-ke", version: 1, savedAt: 1, aliases: { 1: "P1" }, counts: [zeroCount(get("P2"), 1)], catalog: { fileName: "a", importedAt: 1, products } };
  assert.deepEqual(parseBackup(JSON.stringify(base)), base);
  const extended = { ...base, countMode: "lot", hideZeroStock: true, unlisted: [{ barcode: "", name: "Dầu Gió Mẫu", note: "", at: 1 }] };
  assert.deepEqual(parseBackup(JSON.stringify(extended)), extended);
  assert.throws(() => parseBackup(JSON.stringify({ ...base, countMode: "invalid" })), /sao lưu/);
  assert.throws(() => parseBackup(JSON.stringify({ ...base, hideZeroStock: "yes" })), /sao lưu/);
  assert.throws(() => parseBackup(JSON.stringify({ ...base, unlisted: [{ name: "x" }] })), /sao lưu/);
  assert.throws(() => parseBackup(JSON.stringify({ ...base, catalog: { ...base.catalog, recount: [1] } })), /sao lưu/);
});
