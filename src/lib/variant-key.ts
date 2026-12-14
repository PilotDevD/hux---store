// Single source of truth for identifying a product variant by its physical
// attributes (size + color). Duplicate variants with the same (size,color) are
// the #1 cause of stock desync — the store card sums all of them (looks
// available) while a sale binds to just one (often the empty twin). Every write
// path dedupes on this key; reads merge on it.

/** Normalized key for a variant within a product: UPPER(size) | lower(color). */
export function variantKey(size: string, color: string): string {
  return `${(size || "").toUpperCase().trim()}|${(color || "").toLowerCase().trim()}`;
}
