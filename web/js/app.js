import { buildIndex, normalizeId, parseCatalog } from "./catalog.js";
import { openCountForm } from "./count-form.js";
import { MAX_TESTED_LOTS, exportRows, summarize, totalOf, zeroCount } from "./counting.js";
import { $, $dialog, $input, formatNumber, h, messageOf, signed, toast } from "./dom.js";
import { setPaused, setupScanner } from "./scanner.js";
import * as store from "./store.js";
import { readSheet, writeStockTake } from "./xlsx.js";

/** @typedef {import("./types").Product} Product */
/** @typedef {import("./types").Count} Count */

const SEARCH_LIMIT = 30;
const RECENT_LIMIT = 8;
const BACKUP_EVERY = 50;
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const state = await store.loadAll().catch((error) => {
  alert(`Không mở được dữ liệu đã lưu: ${messageOf(error)}`);
  throw error;
});
let index = buildIndex(state.catalog?.products ?? []);
let listView = "uncounted";
const products = () => state.catalog?.products ?? [];

/** @param {unknown} promise */
const report = (promise) => Promise.resolve(promise).catch((error) => alert(messageOf(error)));

/** @param {Product} p @param {string} detail @param {() => void} onclick @param {Node | null} [extra] */
const productRow = (p, detail, onclick, extra = null) =>
  h("li", {}, h("button.item", { type: "button", onclick }, h("strong", {}, p.name), h("span.muted", {}, detail)), extra);

/** @param {Product} p */
const stockText = (p) => `${p.code} · tồn ${formatNumber(p.stock)} ${p.units[p.units.length - 1].name}`;

/** @param {Product} p @param {Count} c */
function countedText(p, c) {
  const diff = totalOf(c) - p.stock;
  const isLotOff = diff === 0 && summarize([p], new Map([[p.code, c]])).different.length > 0;
  const result = diff ? `lệch ${signed(diff)}` : isLotOff ? "đủ tổng nhưng lệch lô" : "khớp";
  return `Đếm ${formatNumber(totalOf(c))} / tồn ${formatNumber(p.stock)}, ${result}`;
}

/** @param {Count} count */
async function saveCount(count) {
  await store.saveCount(count, state.sinceBackup + 1);
  state.sinceBackup += 1;
  state.counts.set(count.code, count);
  render();
}

/** @param {Product} product */
function openProduct(product) {
  setPaused(true);
  openCountForm({
    product,
    before: state.counts.get(product.code),
    onSave: async (count) => {
      await saveCount(count);
      $input("search").value = "";
      render();
      toast(`Đã lưu ${product.name}`);
    },
    onDelete: async () => {
      await store.deleteCount(product.code, state.sinceBackup + 1);
      state.sinceBackup += 1;
      state.counts.delete(product.code);
      render();
    },
  });
}

const assignDialog = $dialog("assign-dialog");
/** Runs the camera only while the count tab is in front. */
const syncCamera = () => setPaused(document.querySelector("#tab-count[hidden], dialog[open]") !== null);
$dialog("count-dialog").addEventListener("close", syncCamera);
let unknownId = "";

/** @param {string} id */
function openAssign(id) {
  setPaused(true);
  unknownId = normalizeId(id);
  $("assign-code").textContent = id;
  $input("assign-search").value = "";
  $("assign-results").replaceChildren();
  assignDialog.showModal();
}

/** @param {Product} product */
async function assign(product) {
  if (!confirm(`Gán mã ${unknownId} cho "${product.name}"?`)) return;
  await store.setAlias(unknownId, product.code, state.sinceBackup + 1);
  state.sinceBackup += 1;
  state.aliases[unknownId] = product.code;
  render();
  assignDialog.close();
  openProduct(product);
}

/** @param {string} id @param {string} name */
async function unassign(id, name) {
  if (!confirm(`Bỏ gán mã ${id} khỏi "${name}"? Số đã đếm của sản phẩm này vẫn giữ nguyên.`)) return;
  await store.setAlias(id, null, state.sinceBackup + 1);
  state.sinceBackup += 1;
  delete state.aliases[id];
  render();
}
// "close" fires late, when the count form may already have taken over.
assignDialog.addEventListener("close", syncCamera);
$("assign-close").onclick = () => assignDialog.close();
$input("assign-search").oninput = () => {
  const found = index.search($input("assign-search").value, SEARCH_LIMIT);
  $("assign-results").replaceChildren(...found.map((p) => productRow(p, stockText(p), () => void report(assign(p)))));
};

setupScanner((code) => {
  if (!state.catalog || document.querySelector("dialog[open]")) return;
  const product = index.find(code, state.aliases);
  if (product) openProduct(product);
  else openAssign(code);
});

function renderCount() {
  const query = $input("search").value;
  const isSearching = query.trim() !== "";
  $("camera").hidden = isSearching;
  $("search-clear").hidden = !isSearching;
  const found = index.search(query, SEARCH_LIMIT);
  const recent = [...state.counts.values()].sort((a, b) => b.at - a.at).slice(0, RECENT_LIMIT);
  const shown = isSearching ? found : recent.flatMap((c) => index.byCode.get(c.code) ?? []);
  $("results-title").textContent = isSearching ? (found.length ? "Kết quả tìm" : "Không tìm thấy sản phẩm") : recent.length ? "Vừa đếm" : "";
  $("results").replaceChildren(...shown.map((p) => {
    const count = state.counts.get(p.code);
    return productRow(p, count ? countedText(p, count) : stockText(p), () => openProduct(p));
  }));
}

/** @param {Product} p */
async function markEmpty(p) {
  if (!confirm(`Xác nhận "${p.name}" đã hết hàng, số lượng thực tế là 0?`)) return;
  await saveCount(zeroCount(p, Date.now()));
}

function renderSummary() {
  const s = summarize(products(), state.counts);
  const countedInStock = s.inStock - s.uncounted.length;
  $("progress-text").textContent = `Đã đếm ${countedInStock}/${s.inStock} sản phẩm còn tồn`;
  const bar = /** @type {HTMLProgressElement} */ ($("progress"));
  bar.max = Math.max(1, s.inStock);
  bar.value = countedInStock;
  $("stats").replaceChildren(...[
    ["Giá trị thừa", `${signed(s.surplus)} đ`],
    ["Giá trị thiếu", `${signed(s.shortage)} đ`],
  ].flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));
  const tabs = { uncounted: `Chưa đếm (${s.uncounted.length})`, different: `Lệch (${s.different.length})`, counted: `Đã đếm (${s.counted.length})` };
  $("list-tabs").replaceChildren(...Object.entries(tabs).map(([key, label]) =>
    h("button", { type: "button", "aria-pressed": String(key === listView), onclick: () => { listView = key; renderSummary(); } }, label)));
  const byName = (/** @type {Product} */ a, /** @type {Product} */ b) => a.name.localeCompare(b.name, "vi");
  const rows = listView === "uncounted"
    ? [...s.uncounted].sort(byName).map((p) => productRow(p, stockText(p), () => openProduct(p),
      h("button.small", { type: "button", onclick: () => void report(markEmpty(p)) }, "Hết hàng")))
    : (listView === "different" ? s.different : s.counted).sort((a, b) => byName(a.product, b.product))
      .map(({ product, count }) => productRow(product, countedText(product, count), () => openProduct(product)));
  $("summary-list").replaceChildren(...rows);
}

function renderFiles() {
  const c = state.catalog;
  $("catalog-info").textContent = c
    ? `${c.fileName}: ${c.products.length} sản phẩm, nạp lúc ${new Date(c.importedAt).toLocaleString("vi-VN")}.`
    : "Chưa có danh sách sản phẩm.";
  $("export-button").toggleAttribute("disabled", !state.counts.size);
  $("backup-button").toggleAttribute("disabled", !c);
  $("backup-info").textContent = state.sinceBackup ? `${state.sinceBackup} thay đổi chưa sao lưu.` : "Mọi thứ đã sao lưu.";
  const aliases = Object.entries(state.aliases);
  $("alias-section").hidden = !aliases.length;
  $("alias-list").replaceChildren(...aliases.map(([id, code]) => {
    const name = index.byCode.get(code)?.name ?? code;
    return h("li", {}, h("div.item", {}, h("strong", {}, name), h("span.muted", {}, id)),
      h("button.small", { type: "button", onclick: () => void report(unassign(id, name)) }, "Bỏ gán"));
  }));
}

function render() {
  const hasCatalog = state.catalog !== null;
  $("welcome").hidden = hasCatalog;
  $("counting").hidden = !hasCatalog;
  $("backup-reminder").hidden = state.sinceBackup < BACKUP_EVERY;
  renderCount();
  renderSummary();
  renderFiles();
}

/** @param {string} name */
function showTab(name) {
  for (const id of ["count", "summary", "files"]) {
    $(`tab-${id}`).hidden = id !== name;
    $(`nav-${id}`).setAttribute("aria-current", id === name ? "page" : "false");
  }
  syncCamera();
  scrollTo(0, 0);
}

/** Browsers only open the share sheet right after a tap; ask for a new one when it came too late. */
function waitForTap() {
  const dialog = $dialog("share-dialog");
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener("close", () => resolve(dialog.returnValue === "share"), { once: true }));
}

/** @param {File} file @returns {Promise<boolean>} whether the file was handed over */
async function share(file) {
  try {
    await navigator.share({ files: [file] });
    return true;
  } catch (error) {
    const name = error instanceof DOMException ? error.name : "";
    if (name === "AbortError") return false;
    if (name === "NotAllowedError") return (await waitForTap()) ? share(file) : false;
    throw error;
  }
}

/** Opens the iPhone share sheet, or downloads where sharing files is unsupported. @param {File} file */
async function deliver(file) {
  if (navigator.canShare?.({ files: [file] })) return share(file);
  const url = URL.createObjectURL(file);
  h("a", { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return true;
}

function stamp() {
  const d = new Date();
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

/** @param {File} file */
async function importCatalog(file) {
  const parsed = parseCatalog(readSheet(new Uint8Array(await file.arrayBuffer())));
  if (state.counts.size && !confirm(`Nạp file mới sẽ XÓA ${state.counts.size} sản phẩm đã đếm và bắt đầu đợt kiểm mới. Tiếp tục?`)) return;
  const catalog = { fileName: file.name, importedAt: Date.now(), products: parsed };
  // Counts are gone, but some of the kept barcodes may not be in any backup yet.
  const sinceBackup = Math.min(state.sinceBackup, Object.keys(state.aliases).length);
  await store.replaceCatalog(catalog, sinceBackup);
  Object.assign(state, { catalog, counts: new Map(), sinceBackup });
  index = buildIndex(parsed);
  void navigator.storage?.persist?.();
  render();
  showTab("count");
  toast(`Đã nạp ${parsed.length} sản phẩm`);
}

async function exportForKiotViet() {
  const rows = exportRows(products(), state.counts);
  const { uncounted } = summarize(products(), state.counts);
  if (uncounted.length && !confirm(`Còn ${uncounted.length} sản phẩm có tồn nhưng chưa đếm. File sẽ không có các sản phẩm này. Vẫn xuất?`)) return;
  const crowded = rows.filter((r) => r.lots.length > MAX_TESTED_LOTS);
  if (crowded.length) alert(`${crowded.length} sản phẩm có hơn ${MAX_TESTED_LOTS} lô (${crowded.map((r) => r.code).join(", ")}). Hãy kiểm tra kỹ các mã này trên phiếu KiotViet.`);
  await deliver(new File([/** @type {BlobPart} */ (writeStockTake(rows))], `KiemKho-${stamp()}.xlsx`, { type: XLSX_TYPE }));
}

async function backup() {
  if (!state.catalog) return;
  const data = { app: "kiem-ke", version: 1, savedAt: Date.now(), catalog: state.catalog, counts: [...state.counts.values()], aliases: state.aliases };
  const isDone = await deliver(new File([JSON.stringify(data)], `SaoLuuKiemKe-${stamp()}.json`, { type: "application/json" }));
  if (!isDone) return;
  await store.markBackedUp();
  state.sinceBackup = 0;
  render();
}

/** @param {File} file */
async function restoreBackup(file) {
  const data = store.parseBackup(await file.text());
  const when = new Date(data.savedAt).toLocaleString("vi-VN");
  if (!confirm(`Khôi phục bản ${when} với ${data.counts.length} sản phẩm đã đếm? Dữ liệu hiện tại (${state.counts.size} đã đếm) sẽ bị thay thế.`)) return;
  await store.restore(data);
  Object.assign(state, { catalog: data.catalog, counts: new Map(data.counts.map((c) => [c.code, c])), aliases: data.aliases, sinceBackup: 0 });
  index = buildIndex(data.catalog.products);
  render();
  showTab("summary");
  toast("Đã khôi phục");
}

/** @param {string} id @param {(file: File) => Promise<void>} action */
function onFile(id, action) {
  const input = $input(id);
  input.onchange = () => {
    const file = input.files?.[0];
    if (file) void report(action(file)).then(() => (input.value = ""));
  };
}

$input("search").oninput = renderCount;
$("search-clear").onclick = () => {
  $input("search").value = "";
  renderCount();
};
for (const id of ["count", "summary", "files"]) $(`nav-${id}`).onclick = () => showTab(id);
onFile("catalog-file", importCatalog);
onFile("welcome-file", importCatalog);
onFile("restore-file", restoreBackup);
$("export-button").onclick = () => void report(exportForKiotViet());
$("backup-button").onclick = () => void report(backup());
$("backup-reminder-button").onclick = () => void report(backup());

// Safari and the installed app keep separate data, so installing has to come first.
const isIphone = /iPhone|iPad/.test(navigator.userAgent);
$("install-note").hidden = !isIphone || matchMedia("(display-mode: standalone)").matches;
render();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch((error) => toast(`Chưa dùng offline được: ${messageOf(error)}`));
