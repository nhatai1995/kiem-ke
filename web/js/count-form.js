// The full-screen form for counting one product.
import { formatSerial, parseExpiry } from "./catalog.js";
import { buildCount, describeQuantity, isBlank, mergeCounts, toBase, totalOf } from "./counting.js";
import { $dialog, formatNumber, h, messageOf, signed } from "./dom.js";

/** @typedef {import("./types").Product} Product */
/** @typedef {import("./types").Count} Count */
/** @typedef {import("./types").CountMode} CountMode */
/** @typedef {import("./types").LotInput} LotInput */
/** @typedef {import("./types").Mode} Mode */
/**
 * @typedef {object} FormOptions
 * @property {Product} product
 * @property {Count | undefined} before
 * @property {boolean} isWaiting whether the earlier count still needs another look
 * @property {CountMode} defaultCountMode
 * @property {boolean} hasCatalogBarcode
 * @property {() => string[]} getBarcodes
 * @property {() => Promise<void>} onScanBarcode
 * @property {(count: Count) => Promise<void>} onSave
 * @property {() => Promise<void>} onDelete
 */

const dialog = $dialog("count-dialog");
let isDirty = false;
/** Whether a new lot was typed but not added yet. */
let hasPendingLot = () => false;

function close() {
  isDirty = false;
  dialog.close();
}

function askClose() {
  if (!(isDirty || hasPendingLot()) || confirm("Bỏ số vừa nhập?")) close();
}

dialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  askClose();
});

/** @param {Product} product @param {string} subtitle */
function header(product, subtitle) {
  return h("header.sheet-head", {},
    h("div", {}, h("h2", {}, product.name), h("p.muted", {}, subtitle)),
    h("button.icon", { type: "button", "aria-label": "Đóng", onclick: askClose }, "✕"));
}

/** @param {number} total @param {Product} product */
const quantityText = (total, product) => {
  const base = `${formatNumber(total)} ${product.units[product.units.length - 1].name}`;
  return product.units.length > 1 && total ? `${base} (${describeQuantity(total, product.units)})` : base;
};

/** @param {FormOptions} options */
export function openCountForm(options) {
  hasPendingLot = () => false;
  if (options.before) askMode(options, options.before);
  else showForm(options, "first");
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}

/** @param {FormOptions} options */
function barcodeBar(options) {
  const info = h("span.muted");
  const button = h("button.small", { type: "button" });
  const sync = () => {
    const added = options.getBarcodes();
    info.textContent = added.length
      ? `Mã vạch đã thêm: ${added.join(", ")}`
      : options.hasCatalogBarcode
        ? "Đã có mã vạch"
        : "Chưa có mã vạch";
    button.textContent = added.length || options.hasCatalogBarcode ? "Quét thêm mã" : "Quét mã vạch";
  };
  button.addEventListener("click", () => {
    void options.onScanBarcode().then(sync).catch((error) => alert(messageOf(error)));
  });
  sync();
  return h("div.barcode-bar", {}, info, button);
}

/** @param {FormOptions} options @param {Count} before */
function askMode(options, before) {
  const { product } = options;
  const remove = async () => {
    if (!confirm("Xóa kết quả đếm của sản phẩm này?")) return;
    try {
      await options.onDelete();
      close();
    } catch (error) {
      alert(`Chưa xóa được: ${messageOf(error)}`);
    }
  };
  dialog.replaceChildren(
    header(product, product.code),
    barcodeBar(options),
    h("div.notice", {}, h("strong", {}, `Đã đếm ${quantityText(totalOf(before), product)}`),
      ...before.lots.map((l) => h("div", {}, `Lô ${l.name}: ${formatNumber(l.qty)}`))),
    h("div.stack", {},
      h("button.primary", { type: "button", onclick: () => showForm(options, "add") }, "Cộng thêm (hàng ở chỗ khác)"),
      h("button", { type: "button", onclick: () => showForm(options, "replace") }, "Đếm lại từ đầu"),
      h("button.danger", { type: "button", onclick: remove }, "Xóa kết quả đếm")));
}

/** @param {FormOptions} options @param {Mode} mode */
function showForm(options, mode) {
  const { product, before } = options;
  /** @type {LotInput[]} */
  const lots = product.lots.map((l) => ({ ...l, isNew: false, values: product.units.map(() => "") }));
  if (mode === "add") {
    for (const l of before?.lots ?? []) {
      const isKnown = product.lots.some((k) => k.name === l.name && k.exp === l.exp);
      if (!isKnown) lots.push({ name: l.name, exp: l.exp, stock: 0, isNew: false, values: product.units.map(() => "") });
    }
  }
  const canUseLots = product.lots.length > 0 || (before?.lots.length ?? 0) > 0 || product.stock === 0;
  /** @type {CountMode} */
  let activeMode = mode === "add" && before ? (before.qty === null ? "lot" : "qty") : canUseLots ? options.defaultCountMode : "qty";
  const activeLots = () => (activeMode === "lot" ? lots : []);
  const plain = product.units.map(() => "");
  const summary = h("p.total", { "aria-live": "polite" });
  const error = h("p.error", { role: "alert" });
  const list = h("div.stack");
  const qtyButton = h("button", { type: "button", "aria-pressed": "false", onclick: () => { activeMode = "qty"; render(); } }, "Chỉ theo số lượng");
  const lotButton = h("button", { type: "button", "aria-pressed": "false", onclick: () => { activeMode = "lot"; render(); } }, "Theo lô");
  const modeSwitch = mode !== "add" && canUseLots ? h("div.segments", { role: "group", "aria-label": "Cách đếm sản phẩm này" }, qtyButton, lotButton) : null;

  const refresh = () => {
    const currentLots = activeLots();
    const total = currentLots.length ? currentLots.reduce((s, l) => s + toBase(l.values, product.units), 0) : toBase(plain, product.units);
    const hasInput = currentLots.length ? currentLots.some((l) => !isBlank(l.values)) : !isBlank(plain);
    isDirty = hasInput || (activeMode === "lot" && lots.some((l) => l.isNew));
    error.textContent = "";
    const all = total + (mode === "add" && before ? totalOf(before) : 0);
    summary.textContent = hasInput ? `Tổng ${quantityText(all, product)}, lệch ${signed(all - product.stock)}` : `Tồn hệ thống ${quantityText(product.stock, product)}`;
  };

  /** @param {string[]} values @param {string} label */
  const quantityInputs = (values, label) =>
    h("div.units", {}, ...product.units.map((u, i) => {
      const input = /** @type {HTMLInputElement} */ (h("input", { type: "text", inputmode: "numeric", autocomplete: "off", maxlength: "7", "aria-label": `${label}, ${u.name}`, placeholder: "–" }));
      input.value = values[i];
      input.addEventListener("input", () => {
        input.value = input.value.replace(/\D/g, "");
        values[i] = input.value;
        refresh();
      });
      return h("label", {}, input, h("span", {}, u.name));
    }));

  /** Fills a quantity as the largest units first. @param {string[]} values @param {number} total */
  const fill = (values, total) => {
    let rest = total;
    product.units.forEach((u, i) => {
      const n = Math.floor(rest / u.factor);
      rest -= n * u.factor;
      values[i] = n || u.factor === 1 ? String(n) : "";
    });
  };

  let isShowingEmpty = mode !== "first" || lots.every((l) => l.stock === 0);
  /** @param {LotInput} lot */
  const lotCard = (lot) => {
    const matches = h("button.small", { type: "button", onclick: () => { fill(lot.values, lot.stock); render(); } }, `Đúng ${formatNumber(lot.stock)}`);
    const remove = h("button.small", { type: "button", onclick: () => { lots.splice(lots.indexOf(lot), 1); render(); } }, "Bỏ lô");
    const canMatch = mode !== "add" && lot.stock >= 0;
    return h("section.lot", {},
      h("div.lot-head", {},
        h("div", {}, h("strong", {}, `Lô ${lot.name}`), h("div.muted", {}, `HSD ${formatSerial(lot.exp)}`)),
        lot.isNew ? remove : canMatch ? matches : null),
      quantityInputs(lot.values, `Lô ${lot.name}`));
  };

  // Stock without any lot means KiotViet does not track lots for this product.
  const canAddLot = canUseLots && !(mode === "add" && before && before.qty !== null);
  const newLotSection = canAddLot ? newLotForm(product, (lot) => { lots.push(lot); render(); }) : null;

  const render = () => {
    qtyButton.setAttribute("aria-pressed", String(activeMode === "qty"));
    lotButton.setAttribute("aria-pressed", String(activeMode === "lot"));
    if (newLotSection) newLotSection.hidden = activeMode !== "lot";
    if (activeMode === "qty") {
      const matches = h("button.small", { type: "button", onclick: () => { fill(plain, product.stock); render(); } }, `Đúng ${formatNumber(product.stock)}`);
      list.replaceChildren(h("section.lot", {},
        h("div.lot-head", {}, h("strong", {}, "Số lượng"), mode !== "add" && product.stock >= 0 ? matches : null),
        quantityInputs(plain, "Số lượng")));
      refresh();
      return;
    }
    const hidden = isShowingEmpty ? [] : lots.filter((l) => !l.isNew && l.stock === 0 && isBlank(l.values));
    list.replaceChildren(...lots.filter((l) => !hidden.includes(l)).map(lotCard));
    if (!lots.length) {
      const matches = h("button.small", { type: "button", onclick: () => { fill(plain, product.stock); render(); } }, `Đúng ${formatNumber(product.stock)}`);
      list.append(h("section.lot", {},
        h("div.lot-head", {}, h("strong", {}, "Số lượng (không theo lô)"), mode !== "add" && product.stock >= 0 ? matches : null),
        quantityInputs(plain, "Số lượng")));
    }
    if (hidden.length) {
      list.append(h("button", { type: "button", onclick: () => { isShowingEmpty = true; render(); } },
        `Hiện ${hidden.length} lô đang tồn 0 (để ẩn sẽ tính là 0)`));
    }
    refresh();
  };

  const save = async () => {
    if (activeMode === "lot" && hasPendingLot()) {
      error.textContent = "Lô mới chưa được thêm. Bấm “Thêm lô này” hoặc xóa chữ trong ô lô mới.";
      return;
    }
    const outcome = buildCount(product, { mode, lots: activeLots(), plain }, Date.now());
    if ("error" in outcome) {
      error.textContent = outcome.error;
      return;
    }
    saveButton.toggleAttribute("disabled", true);
    try {
      const count = mode === "add" && before ? mergeCounts(before, outcome.count) : outcome.count;
      // Adding more does not check the earlier part, so the old time keeps it in the recheck list.
      await options.onSave(mode === "add" && before && options.isWaiting ? { ...count, at: before.at } : count);
      close();
    } catch (e) {
      error.textContent = `CHƯA LƯU ĐƯỢC: ${messageOf(e)}`;
      saveButton.toggleAttribute("disabled", false);
    }
  };
  const saveButton = h("button.primary", { type: "button", onclick: save }, mode === "add" ? "Cộng thêm" : "Lưu");

  const subtitle = `${product.code} · ${{ first: "Đếm mới", add: "Cộng thêm vào số đã đếm", replace: "Đếm lại từ đầu" }[mode]}`;
  dialog.replaceChildren(header(product, subtitle), barcodeBar(options), ...(modeSwitch ? [modeSwitch] : []), list,
    ...(newLotSection ? [newLotSection] : []),
    h("footer.sheet-foot", {}, summary, error, saveButton));
  render();
}

/** @param {Product} product @param {(lot: LotInput) => void} onAdd */
function newLotForm(product, onAdd) {
  const name = /** @type {HTMLInputElement} */ (h("input", { type: "text", autocomplete: "off", autocapitalize: "characters", autocorrect: "off", spellcheck: "false", id: "new-lot-name" }));
  const expiry = /** @type {HTMLInputElement} */ (h("input", { type: "text", inputmode: "numeric", autocomplete: "off", id: "new-lot-exp", placeholder: "311230 hoặc 1230" }));
  const preview = h("p.muted", { "aria-live": "polite" }, "Hạn chỉ có tháng/năm sẽ lấy ngày 01.");
  expiry.addEventListener("input", () => {
    const exp = parseExpiry(expiry.value);
    preview.textContent = exp ? `Hạn sử dụng: ${formatSerial(exp)}` : "Nhập ngày tháng năm (311230) hoặc tháng năm (1230).";
  });
  hasPendingLot = () => Boolean(name.value.trim() || expiry.value.trim());
  const add = () => {
    const exp = parseExpiry(expiry.value);
    if (!name.value.trim() || !exp) {
      preview.textContent = name.value.trim() ? "Hạn sử dụng chưa đúng." : "Chưa nhập số lô.";
      return;
    }
    onAdd({ name: name.value.trim(), exp, stock: 0, isNew: true, values: product.units.map(() => "") });
    name.value = "";
    expiry.value = "";
    details.removeAttribute("open");
  };
  const details = h("details", {}, h("summary", {}, "+ Thêm lô mới"),
    h("label.field", {}, "Số lô", name),
    h("label.field", {}, "Hạn sử dụng", expiry),
    preview,
    h("button", { type: "button", onclick: add }, "Thêm lô này"));
  return details;
}

