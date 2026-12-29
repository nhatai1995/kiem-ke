/** Expiry dates are Excel serial day numbers, so they round-trip to KiotViet unchanged. */
export interface Lot {
  name: string;
  exp: number;
}
export interface StockLot extends Lot {
  stock: number;
}
export interface CountedLot extends Lot {
  qty: number;
}
export interface Unit {
  name: string;
  factor: number;
}
export interface Product {
  code: string;
  name: string;
  /** Every barcode or item code that identifies this product, including its other units. */
  ids: string[];
  /** Largest unit first; the last one is the base unit with factor 1. */
  units: Unit[];
  stock: number;
  cost: number;
  lots: StockLot[];
}
export interface Catalog {
  fileName: string;
  importedAt: number;
  products: Product[];
  /** Codes whose stock, lots or units changed in an update; settled once counted after `importedAt`. */
  recheck?: string[];
  /** The part of `recheck` whose units changed, so the saved base quantity can no longer be trusted. */
  recount?: string[];
}
export interface Count {
  code: string;
  at: number;
  /** Set only for products counted without lots. */
  qty: number | null;
  lots: CountedLot[];
}
/** A product seen on the shelf that is not in the product list. */
export interface Unlisted {
  /** Empty when the product was typed by name. */
  barcode: string;
  name: string;
  note: string;
  at: number;
}
export type CountMode = "qty" | "lot";
export interface Backup {
  app: "kiem-ke";
  version: 1;
  savedAt: number;
  catalog: Catalog;
  counts: Count[];
  aliases: Record<string, string>;
  countMode?: CountMode;
  hideZeroStock?: boolean;
  unlisted?: Unlisted[];
}
export interface LotInput extends Lot {
  stock: number;
  isNew: boolean;
  values: string[];
}
export type Mode = "first" | "add" | "replace";
export interface FormInput {
  mode: Mode;
  lots: LotInput[];
  /** Quantities per unit for a product counted without lots. */
  plain: string[];
}
export type CellValue = string | number;
