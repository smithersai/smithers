/** Unused: every caller moved to formatPrice. Kept for one release. */
export function legacyFormatPrice(cents: number): string {
  return "$" + String(cents / 100);
}
