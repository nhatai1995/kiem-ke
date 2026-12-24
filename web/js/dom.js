/** @param {string} id @returns {HTMLElement} */
export function $(id) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el;
}

/** @param {string} id */
export const $input = (id) => /** @type {HTMLInputElement} */ ($(id));
/** @param {string} id */
export const $dialog = (id) => /** @type {HTMLDialogElement} */ ($(id));

/**
 * Builds an element. Text always goes in as text, never as HTML.
 * @param {string} spec "tag" or "tag.class.class"
 * @param {Record<string, string | boolean | ((e: Event) => void)>} [props]
 * @param {(Node | string | null)[]} children
 */
export function h(spec, props = {}, ...children) {
  const [tag, ...classes] = spec.split(".");
  const el = document.createElement(tag);
  if (classes.length) el.className = classes.join(" ");
  for (const [name, value] of Object.entries(props)) {
    if (typeof value === "function") el.addEventListener(name.slice(2), value);
    else if (typeof value === "boolean") el.toggleAttribute(name, value);
    else el.setAttribute(name, value);
  }
  el.append(...children.filter((c) => c !== null));
  return el;
}

let toastTimer = 0;
/** @param {string} text */
export function toast(text) {
  const el = $("toast");
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), 2500);
}

/** @param {unknown} error */
export const messageOf = (error) => (error instanceof Error ? error.message : String(error));

/** @param {number} n */
export const formatNumber = (n) => Math.round(n).toLocaleString("vi-VN");
/** @param {number} n */
export const signed = (n) => (n > 0 ? "+" : "") + formatNumber(n);
