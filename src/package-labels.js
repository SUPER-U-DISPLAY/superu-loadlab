/** Numeric carton marks written as one list or one inclusive range. The source
 * row remains authoritative: labels expand only when their unique count agrees
 * exactly with the physical package quantity. Row IDs and internal UIDs never
 * depend on this display-only interpretation.
 */
export function parseNumericPackageIds(value, quantity) {
  const qty = Number(quantity);
  if (!Number.isInteger(qty) || qty < 1 || qty > 10000) return null;
  const text = String(value ?? '').trim();
  if (/^\d+$/.test(text)) return qty === 1 ? [text] : null;

  const range = text.match(/^(\d+)\s*(?:--?|–|—|~|～)\s*(\d+)$/);
  if (range) {
    const start = BigInt(range[1]), end = BigInt(range[2]);
    if (end < start || end - start + 1n !== BigInt(qty)) return null;
    // A padded endpoint identifies a padded numbering series (009–11 becomes
    // 009, 010, 011); ordinary ranges do not acquire leading zeroes.
    const padded = /^0\d/.test(range[1]) || /^0\d/.test(range[2]);
    const width = padded ? Math.max(range[1].length, range[2].length) : 0;
    return Array.from({ length: qty }, (_, i) => (start + BigInt(i)).toString().padStart(width, '0'));
  }

  if (!/[,，、]/.test(text)) return null;
  const ids = text.split(/[,，、]/).map(id => id.trim());
  if (ids.length !== qty || !ids.every(id => /^\d+$/.test(id))) return null;
  // Treat 01 and 1 as the same numeric carton mark for ambiguity detection;
  // preserve the source spelling when all marks are distinct.
  if (new Set(ids.map(id => BigInt(id).toString())).size !== ids.length) return null;
  return ids;
}

/** Display label for a physical package; pieceIndex is one-based. */
export function getPieceDisplayId(row, pieceIndex) {
  const id = String(row?.id ?? '').trim();
  const qty = Number(row?.qty == null || row.qty === '' ? 1 : row.qty);
  if (!Number.isInteger(qty) || qty < 1 || qty > 10000 || !Number.isInteger(pieceIndex) || pieceIndex < 1 || pieceIndex > qty) {
    throw new RangeError('Physical package label requires a valid quantity and one-based piece index.');
  }
  const ids = parseNumericPackageIds(id, qty);
  return ids?.[pieceIndex - 1] ?? (qty > 1 ? `${id}-${pieceIndex}` : id);
}
