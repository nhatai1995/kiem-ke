import { buildIndex, normalizeId, parseCatalog } from "./catalog.js";
import { openCountForm } from "./count-form.js";
import { MAX_TESTED_LOTS, exportRows, mustRecount, pendingRecheck, planUpdate, summarize, toQuantityCount, totalOf, zeroCount } from "./counting.js";
import { $, $dialog, $input, formatNumber, h, messageOf, signed, toast } from "./dom.js";
import { setPaused, setupScanner, startOneShotScan, unlockAudio } from "./scanner.js";
import * as store from "./store.js";
import { draftFrom, putUnlisted, unlistedRows } from "./unlisted.js";
import { readSheet, writeStockTake, writeTextTable } from "./xlsx.js";

/** @typedef {import("./types").Product} Product */
/** @typedef {import("./types").Count} Count */
/** @typedef {import("./types").CountMode} CountMode */
/** @typedef {import("./types").Unlisted} Unlisted */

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
const allProducts = () => state.catalog?.products ?? [];
/** A counted product stays, because an update can bring its stock to 0 and it must still be found and exported. @param {Product} p */
const isActive = (p) => !state.hideZeroStock || p.stock !== 0 || state.counts.has(p.code);
const activeProducts = () => allProducts().filter(isActive);
const waitingProducts = () => pendingRecheck(state.catalog, state.counts).flatMap((code) => index.byCode.get(code) ?? []);
/** Products whose count cannot be exported before they are counted again. */
const blockedProducts = () => waitingProducts().filter((p) => mustRecount(state.catalog, p, /** @type {Count} */ (state.counts.get(p.code))));
/** Counts by lot that may become totals; converting a blocked one would hide the lot that was never counted. */
function lotCounts() {
  const blocked = new Set(blockedProducts().map((p) => p.code));
  return [...state.counts.values()].filter((c) => c.qty === null && !blocked.has(c.code));
}
/** @param {string} code */
const barcodesOf = (code) => Object.entries(state.aliases).filter(([, c]) => c === code).map(([id]) => id);
/** @param {Product} p */
const hasCatalogBarcode = (p) => p.ids.some((id) => id !== normalizeId(p.code) && /^\d{6,}$/.test(id));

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
    isWaiting: pendingRecheck(state.catalog, state.counts).includes(product.code),
    defaultCountMode: state.countMode,
    hasCatalogBarcode: hasCatalogBarcode(product),
    getBarcodes: () => barcodesOf(product.code),
    onScanBarcode: () => scanBarcodeFor(product),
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

const barcodeDialog = $dialog("barcode-dialog");
/** @type {(() => void) | null} */
let stopBarcodeScan = null;
$("barcode-close").onclick = () => barcodeDialog.close();
barcodeDialog.addEventListener("close", () => {
  stopBarcodeScan?.();
  stopBarcodeScan = null;
});

/** Opens the camera modal to scan and automatically assign a barcode to a product. @param {Product} product */
async function scanBarcodeFor(product) {
  unlockAudio();
  $("barcode-product").textContent = product.name;
  barcodeDialog.showModal();
  /** @type {string | null} */
  const scanned = await new Promise((resolve) => {
    /** @type {(value: string | null) => void} */
    const finish = (value) => {
      stopBarcodeScan?.();
      stopBarcodeScan = null;
      barcodeDialog.removeEventListener("close", onClose);
      if (barcodeDialog.open) barcodeDialog.close();
      resolve(value);
    };
    const onClose = () => finish(null);
    barcodeDialog.addEventListener("close", onClose, { once: true });
    stopBarcodeScan = startOneShotScan({
      video: /** @type {HTMLVideoElement} */ ($("barcode-video")),
      preview: /** @type {HTMLCanvasElement} */ ($("barcode-preview")),
      onCode: (code) => finish(code),
      onError: (error) => {
        const isBlocked = error instanceof DOMException && error.name === "NotAllowedError";
        alert(isBlocked ? "Camera đang bị chặn. Mở lại app và chọn Cho phép khi được hỏi." : `Không mở được camera: ${messageOf(error)}`);
        finish(null);
      },
    });
  });
  if (!scanned) return;
  const id = normalizeId(scanned);
  const existing = index.find(id, state.aliases);
  if (existing) {
    if (existing.code === product.code) {
      toast(state.aliases[id] === product.code ? `Mã vạch ${id} đã được gán cho sản phẩm này` : `Sản phẩm này đã có mã vạch ${id}`);
      return;
    }
    if (state.aliases[id] !== existing.code) {
      alert(`Mã vạch ${id} đã thuộc sản phẩm "${existing.name}" (${existing.code}) trong danh sách.`);
      return;
    }
    if (!confirm(`Mã vạch ${id} đang gán cho "${existing.name}". Đổi sang "${product.name}"?`)) return;
  }
  await store.setAlias(id, product.code, state.sinceBackup + 1);
  state.sinceBackup += 1;
  state.aliases[id] = product.code;
  render();
  toast(`Đã thêm mã vạch ${id}`);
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
  $("assign-hidden").hidden = true;
  const saved = findUnlisted(unknownId);
  $("assign-unlisted").textContent = saved ? `Đã lưu để kiểm tra${saved.name ? `: ${saved.name}` : ""}. Bấm để sửa` : "Không tìm thấy? Lưu lại để kiểm tra sau";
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
  const found = index.search($input("assign-search").value, SEARCH_LIMIT, isActive);
  $("assign-results").replaceChildren(...found.map((p) => productRow(p, stockText(p), () => void report(assign(p)))));
  const hidden = found.length ? 0 : countHidden($input("assign-search").value);
  $("assign-hidden").hidden = !hidden;
  $("assign-hidden").textContent = hiddenText(hidden);
};
$("assign-unlisted").onclick = () => {
  const saved = findUnlisted(unknownId);
  const name = $input("assign-search").value;
  assignDialog.close();
  openUnlisted(saved ?? { barcode: unknownId, name }, saved);
};

/** Matches that the zero-stock filter hides; they are in the list, so they must not be saved as unknown. @param {string} query */
const countHidden = (query) => (state.hideZeroStock ? index.search(query, SEARCH_LIMIT, (p) => !isActive(p)).length : 0);
/** @param {number} n */
const hiddenText = (n) => `Có ${n} sản phẩm khớp nhưng đang ẩn vì tồn = 0. Hãy bỏ chọn "Chỉ kiểm kê hàng có tồn kho" để thấy.`;

const unlistedDialog = $dialog("unlisted-dialog");
/** @type {Unlisted | null} */
let editedUnlisted = null;
/** @param {string} barcode */
const findUnlisted = (barcode) => state.unlisted.find((u) => u.barcode !== "" && u.barcode === barcode) ?? null;

/** @param {{ barcode: string, name: string, note?: string }} draft @param {Unlisted | null} [edited] the saved entry to change */
function openUnlisted(draft, edited = null) {
  setPaused(true);
  editedUnlisted = edited;
  $input("unlisted-name").value = draft.name;
  $input("unlisted-barcode").value = draft.barcode;
  $input("unlisted-note").value = draft.note ?? "";
  $("unlisted-error").textContent = "";
  unlistedDialog.showModal();
}

/** @param {Unlisted[]} list */
async function storeUnlisted(list) {
  await store.saveUnlisted(list, state.sinceBackup + 1);
  state.sinceBackup += 1;
  state.unlisted = list;
  render();
}

async function saveUnlisted() {
  const entry = {
    name: $input("unlisted-name").value,
    barcode: $input("unlisted-barcode").value,
    note: $input("unlisted-note").value,
    at: editedUnlisted?.at ?? Date.now(),
  };
  // An entry whose barcode has since joined the product list must stay editable.
  const isNewBarcode = normalizeId(entry.barcode) !== (editedUnlisted?.barcode ?? "");
  const known = entry.barcode.trim() && isNewBarcode && index.find(entry.barcode, state.aliases);
  const outcome = known ? { error: `Mã vạch này đã có trong danh sách: ${known.name}.` } : putUnlisted(state.unlisted, entry, editedUnlisted);
  if ("error" in outcome) {
    $("unlisted-error").textContent = outcome.error;
    return;
  }
  $("unlisted-save").toggleAttribute("disabled", true);
  try {
    await storeUnlisted(outcome.list);
    $input("search").value = "";
    render();
    unlistedDialog.close();
    toast("Đã lưu để kiểm tra sau, xem ở tab File");
  } catch (error) {
    $("unlisted-error").textContent = `CHƯA LƯU ĐƯỢC: ${messageOf(error)}`;
  } finally {
    $("unlisted-save").toggleAttribute("disabled", false);
  }
}
unlistedDialog.addEventListener("close", syncCamera);
$("unlisted-close").onclick = () => unlistedDialog.close();
$("unlisted-save").onclick = () => void saveUnlisted();

/** @param {Unlisted} entry */
async function removeUnlisted(entry) {
  if (!confirm(`Xóa "${entry.name || entry.barcode}" khỏi danh sách cần kiểm tra?`)) return;
  await storeUnlisted(state.unlisted.filter((u) => u !== entry));
}

const exportUnlisted = () =>
  deliver(new File([/** @type {BlobPart} */ (writeTextTable(unlistedRows(state.unlisted)))], `HangChuaCo-${stamp()}.xlsx`, { type: XLSX_TYPE }));

function renderUnlisted() {
  $("unlisted-section").hidden = !state.unlisted.length;
  $("unlisted-title").textContent = `Hàng chưa có trong danh sách (${state.unlisted.length})`;
  $("unlisted-list").replaceChildren(...state.unlisted.map((u) => {
    const listed = u.barcode ? index.find(u.barcode, state.aliases) : undefined;
    const detail = [u.name && u.barcode, u.note, listed && `Nay đã có: ${listed.name}`].filter(Boolean).join(" · ");
    return h("li", {}, h("button.item", { type: "button", onclick: () => openUnlisted(u, u) }, h("strong", {}, u.name || u.barcode), h("span.muted", {}, detail)),
      h("button.small", { type: "button", onclick: () => void report(removeUnlisted(u)) }, "Xóa"));
  }));
}

setupScanner((code) => {
  if (!state.catalog || document.querySelector("dialog[open]")) return;
  const product = index.find(code, state.aliases);
  if (product) {
    if (!isActive(product)) {
      toast(`"${product.name}" có tồn kho = 0 (đang lọc)`);
      return;
    }
    openProduct(product);
  } else openAssign(code);
});

function renderCount() {
  $input("hide-zero-stock").checked = state.hideZeroStock;
  const zeros = allProducts().filter((p) => p.stock === 0 && !state.counts.has(p.code)).length;
  $("hide-zero-label").textContent = zeros
    ? `Chỉ kiểm kê hàng có tồn kho (ẩn ${formatNumber(zeros)} mã tồn = 0)`
    : "Chỉ kiểm kê hàng có tồn kho (không có mã tồn = 0)";
  const query = $input("search").value;
  const isSearching = query.trim() !== "";
  $("camera").hidden = isSearching;
  $("search-clear").hidden = !isSearching;
  const found = index.search(query, SEARCH_LIMIT, isActive);
  const recent = [...state.counts.values()]
    .sort((a, b) => b.at - a.at)
    .flatMap((c) => index.byCode.get(c.code) ?? [])
    .slice(0, RECENT_LIMIT);
  const shown = isSearching ? found : recent;
  $("results-title").textContent = isSearching ? (found.length ? "Kết quả tìm" : "Không tìm thấy sản phẩm") : recent.length ? "Vừa đếm" : "";
  $("results").replaceChildren(...shown.map((p) => {
    const count = state.counts.get(p.code);
    return productRow(p, count ? countedText(p, count) : stockText(p), () => openProduct(p));
  }));
  if (!isSearching) return;
  const hidden = found.length ? 0 : countHidden(query);
  if (hidden) $("results").append(h("li", {}, h("p.notice", {}, hiddenText(hidden))));
  else $("results").append(h("li", {}, h("button.item", { type: "button", onclick: () => openUnlisted(draftFrom(query)) },
    h("strong", {}, `+ Lưu "${query.trim()}" để kiểm tra sau`), h("span.muted", {}, "Dùng khi hàng có trên kệ mà không có trong danh sách"))));
}

/** @param {Product} p */
async function markEmpty(p) {
  if (!confirm(`Xác nhận "${p.name}" đã hết hàng, số lượng thực tế là 0?`)) return;
  await saveCount(zeroCount(p, Date.now(), state.countMode));
}

/** The count was checked again and needs no change. @param {Product} p @param {Count} count */
const keepCount = (p, count) =>
  confirm(`Số đã đếm của "${p.name}" vẫn đúng với hàng thực tế trên kệ?`) ? saveCount({ ...count, at: Date.now() }) : undefined;

/** @param {Product} p @param {Count} count */
function recheckRow(p, count) {
  if (mustRecount(state.catalog, p, count)) {
    return productRow(p, `${countedText(p, count)}. Có lô mới hoặc đổi đơn vị.`, () => openProduct(p),
      h("button.small", { type: "button", onclick: () => openProduct(p) }, "Đếm lại"));
  }
  return productRow(p, countedText(p, count), () => openProduct(p),
    h("button.small", { type: "button", onclick: () => void report(keepCount(p, count)) }, "Vẫn đúng"));
}

function renderSummary() {
  const s = summarize(activeProducts(), state.counts);
  const waiting = new Set(pendingRecheck(state.catalog, state.counts));
  const recheck = s.counted.filter((c) => waiting.has(c.product.code));
  if (listView === "recheck" && !recheck.length) listView = "counted";
  const countedInStock = s.inStock - s.uncounted.length;
  $("progress-text").textContent = `Đã đếm ${countedInStock}/${s.inStock} sản phẩm còn tồn`;
  const bar = /** @type {HTMLProgressElement} */ ($("progress"));
  bar.max = Math.max(1, s.inStock);
  bar.value = countedInStock;
  $("stats").replaceChildren(...[
    ["Giá trị thừa", `${signed(s.surplus)} đ`],
    ["Giá trị thiếu", `${signed(s.shortage)} đ`],
  ].flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));
  const tabs = { ...(recheck.length ? { recheck: `Cần xem lại (${recheck.length})` } : {}), uncounted: `Chưa đếm (${s.uncounted.length})`, different: `Lệch (${s.different.length})`, counted: `Đã đếm (${s.counted.length})` };
  $("list-tabs").replaceChildren(...Object.entries(tabs).map(([key, label]) =>
    h("button", { type: "button", "aria-pressed": String(key === listView), onclick: () => { listView = key; renderSummary(); } }, label)));
  const byName = (/** @type {Product} */ a, /** @type {Product} */ b) => a.name.localeCompare(b.name, "vi");
  const rows = listView === "uncounted"
    ? [...s.uncounted].sort(byName).map((p) => productRow(p, stockText(p), () => openProduct(p),
      h("button.small", { type: "button", onclick: () => void report(markEmpty(p)) }, "Hết hàng")))
    : ({ different: s.different, recheck }[listView] ?? s.counted).sort((a, b) => byName(a.product, b.product))
      .map(({ product, count }) => (listView === "recheck" ? recheckRow(product, count) : productRow(product, countedText(product, count), () => openProduct(product))));
  $("summary-list").replaceChildren(...rows);
}

function renderFiles() {
  const c = state.catalog;
  const inStockCount = c ? c.products.filter((p) => p.stock !== 0).length : 0;
  $("catalog-info").textContent = c
    ? `${c.fileName}: ${c.products.length} sản phẩm (${inStockCount} có tồn kho), nạp lúc ${new Date(c.importedAt).toLocaleString("vi-VN")}.`
    : "Chưa có danh sách sản phẩm.";
  const missing = [...state.counts.keys()].filter((code) => !index.byCode.has(code));
  $("missing-info").hidden = !missing.length;
  $("missing-info").textContent = `${missing.length} sản phẩm đã đếm không có trong danh sách này nên sẽ không được xuất: ${missing.join(", ")}.`;
  $("export-button").toggleAttribute("disabled", !exportRows(activeProducts(), state.counts).length);
  const byLot = lotCounts();
  const convertBtn = $("convert-lots-button");
  convertBtn.hidden = !byLot.length;
  if (byLot.length) convertBtn.textContent = `Chuyển ${formatNumber(byLot.length)} sản phẩm đã đếm theo lô sang chỉ theo số lượng`;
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
  for (const btn of document.querySelectorAll("[data-count-mode]")) {
    btn.setAttribute("aria-pressed", String(btn.getAttribute("data-count-mode") === state.countMode));
  }
  renderCount();
  renderSummary();
  renderFiles();
  renderUnlisted();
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
  // Counts are gone, but some of the kept barcodes and unlisted products may not be in any backup yet.
  const sinceBackup = Math.min(state.sinceBackup, Object.keys(state.aliases).length + state.unlisted.length);
  await store.replaceCatalog(catalog, sinceBackup);
  Object.assign(state, { catalog, counts: new Map(), sinceBackup });
  index = buildIndex(parsed);
  void navigator.storage?.persist?.();
  render();
  showTab("count");
  toast(`Đã nạp ${parsed.length} sản phẩm`);
}

/** Replaces the product list but keeps the counts. @param {File} file */
async function updateCatalog(file) {
  const current = state.catalog;
  if (!current) return importCatalog(file);
  const parsed = parseCatalog(readSheet(new Uint8Array(await file.arrayBuffer())));
  const { added, removed, recheck, recount, missing } = planUpdate(current, parsed, state.counts);
  const lines = [
    `Cập nhật danh sách từ ${current.products.length} thành ${parsed.length} sản phẩm (thêm ${added}, bỏ ${removed})?`,
    `Giữ nguyên ${state.counts.size} sản phẩm đã đếm.`,
  ];
  if (recheck.length) lines.push(`${recheck.length} sản phẩm đã đếm có tồn kho, lô hoặc đơn vị thay đổi, cần xem lại.`);
  if (missing.length) lines.push(`CHÚ Ý: ${missing.length} sản phẩm đã đếm không có trong file mới nên sẽ không được xuất. Hãy kiểm tra xem file có đủ sản phẩm không.`);
  if (!confirm(lines.join("\n\n"))) return;
  const catalog = { fileName: file.name, importedAt: Date.now(), products: parsed, recheck, recount };
  await store.updateCatalog(catalog, state.sinceBackup + 1);
  Object.assign(state, { catalog, sinceBackup: state.sinceBackup + 1 });
  index = buildIndex(parsed);
  if (pendingRecheck(catalog, state.counts).length) listView = "recheck";
  render();
  showTab(listView === "recheck" ? "summary" : "count");
  toast(`Đã cập nhật ${parsed.length} sản phẩm`);
}

async function convertLotCounts() {
  const byLot = lotCounts();
  if (!byLot.length) return;
  if (!confirm(`Chuyển ${byLot.length} sản phẩm đã đếm theo lô sang chỉ theo số lượng? Tổng số lượng đã đếm được giữ nguyên, chi tiết từng lô sẽ bị bỏ.`)) return;
  const converted = byLot.map(toQuantityCount);
  await store.saveCounts(converted, state.sinceBackup + converted.length);
  if (state.countMode !== "qty") {
    await store.setCountMode("qty");
    state.countMode = "qty";
  }
  state.sinceBackup += converted.length;
  for (const c of converted) state.counts.set(c.code, c);
  render();
  toast(`Đã chuyển ${converted.length} sản phẩm sang chỉ theo số lượng`);
}

async function exportForKiotViet() {
  const rows = exportRows(activeProducts(), state.counts, state.aliases);
  const { uncounted } = summarize(activeProducts(), state.counts);
  if (uncounted.length && !confirm(`Còn ${uncounted.length} sản phẩm có tồn nhưng chưa đếm. File sẽ không có các sản phẩm này. Vẫn xuất?`)) return;
  const waiting = waitingProducts();
  const blocked = blockedProducts();
  if (blocked.length) {
    alert(`Chưa xuất được. ${blocked.length} sản phẩm có lô mới hoặc đổi đơn vị sau khi đếm, nếu xuất thì KiotViet sẽ tính sai: ${blocked.map((p) => p.name).join(", ")}. Hãy mở Tổng kết, mục Cần xem lại, rồi đếm lại các sản phẩm này.`);
    return;
  }
  if (waiting.length && !confirm(`Còn ${waiting.length} sản phẩm cần xem lại vì tồn kho, lô hoặc đơn vị đã đổi sau khi đếm (xem ở Tổng kết). Vẫn xuất?`)) return;
  const crowded = rows.filter((r) => r.lots.length > MAX_TESTED_LOTS);
  if (crowded.length) alert(`${crowded.length} sản phẩm có hơn ${MAX_TESTED_LOTS} lô (${crowded.map((r) => r.code).join(", ")}). Hãy kiểm tra kỹ các mã này trên phiếu KiotViet.`);
  await deliver(new File([/** @type {BlobPart} */ (writeStockTake(rows))], `KiemKho-${stamp()}.xlsx`, { type: XLSX_TYPE }));
}

async function backup() {
  if (!state.catalog) return;
  const data = {
    app: "kiem-ke",
    version: 1,
    savedAt: Date.now(),
    catalog: state.catalog,
    counts: [...state.counts.values()],
    aliases: state.aliases,
    countMode: state.countMode,
    hideZeroStock: state.hideZeroStock,
    unlisted: state.unlisted,
  };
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
  if (!confirm(`Khôi phục bản ${when} với ${data.counts.length} sản phẩm đã đếm? Dữ liệu hiện tại (${state.counts.size} đã đếm, ${state.unlisted.length} hàng chưa có trong danh sách) sẽ bị thay thế.`)) return;
  await store.restore(data);
  Object.assign(state, {
    catalog: data.catalog,
    counts: new Map(data.counts.map((c) => [c.code, c])),
    aliases: data.aliases,
    countMode: data.countMode === "lot" ? "lot" : "qty",
    hideZeroStock: Boolean(data.hideZeroStock),
    unlisted: data.unlisted ?? [],
    sinceBackup: 0,
  });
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
for (const btn of document.querySelectorAll("[data-count-mode]")) {
  btn.addEventListener("click", () => {
    const mode = /** @type {CountMode} */ (btn.getAttribute("data-count-mode") === "lot" ? "lot" : "qty");
    state.countMode = mode;
    render();
    void report(store.setCountMode(mode));
  });
}
$input("hide-zero-stock").onchange = () => {
  state.hideZeroStock = $input("hide-zero-stock").checked;
  render();
  void report(store.setHideZeroStock(state.hideZeroStock));
};
for (const id of ["count", "summary", "files"]) $(`nav-${id}`).onclick = () => showTab(id);
onFile("catalog-file", importCatalog);
onFile("update-file", updateCatalog);
onFile("welcome-file", importCatalog);
onFile("restore-file", restoreBackup);
$("export-button").onclick = () => void report(exportForKiotViet());
$("unlisted-export").onclick = () => void report(exportUnlisted());
$("convert-lots-button").onclick = () => void report(convertLotCounts());
$("backup-button").onclick = () => void report(backup());
$("backup-reminder-button").onclick = () => void report(backup());

// Safari and the installed app keep separate data, so installing has to come first.
const isIphone = /iPhone|iPad/.test(navigator.userAgent);
$("install-note").hidden = !isIphone || matchMedia("(display-mode: standalone)").matches;
render();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch((error) => toast(`Chưa dùng offline được: ${messageOf(error)}`));
