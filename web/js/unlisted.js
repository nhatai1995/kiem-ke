// Products found on the shelf that the product list does not have, kept to look into later.
import { normalizeId, plainText } from "./catalog.js";

/** @typedef {import("./types").Unlisted} Unlisted */

/** One entry per barcode, or per name when there is no barcode. @param {Unlisted} entry */
export const unlistedKey = (entry) => (entry.barcode ? `#${entry.barcode}` : plainText(entry.name).trim());

/**
 * Adds an entry, or replaces the one being edited.
 * @param {Unlisted[]} list @param {Unlisted} entry @param {Unlisted | null} edited
 * @returns {{ list: Unlisted[] } | { error: string }}
 */
export function putUnlisted(list, entry, edited) {
  const clean = { ...entry, barcode: normalizeId(entry.barcode), name: entry.name.trim(), note: entry.note.trim() };
  if (!clean.name && !clean.barcode) return { error: "Hãy nhập tên hoặc mã vạch." };
  const others = list.filter((e) => e !== edited);
  const twin = others.find((e) => unlistedKey(e) === unlistedKey(clean));
  if (twin) return { error: `"${twin.name || twin.barcode}" đã được lưu trước đó. Hãy sửa dòng đó ở tab File.` };
  return { list: edited ? list.map((e) => (e === edited ? clean : e)) : [...list, clean] };
}

/** Fills the form from what was typed in the search box: a long number is a barcode. @param {string} query */
export function draftFrom(query) {
  const text = query.trim();
  return /^\d{6,}$/.test(text) ? { barcode: text, name: "" } : { barcode: "", name: text };
}

/** @param {Unlisted[]} list */
export const unlistedRows = (list) => [
  ["Tên sản phẩm", "Mã vạch", "Số lượng, ghi chú", "Lúc lưu"],
  ...list.map((e) => [e.name, e.barcode, e.note, new Date(e.at).toLocaleString("vi-VN")]),
];
