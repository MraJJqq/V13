export function normalizeBitgetCardTicker(contract, row) {
  const last = Number(row?.lastPr);
  if (typeof contract !== "string" || !contract || !Number.isFinite(last) || last <= 0) return null;
  const rawOpen = row?.open24h == null ? NaN : Number(row.open24h);
  const open = Number.isFinite(rawOpen) && rawOpen > 0 ? rawOpen : null;
  return Object.freeze({ contract, last, open });
}
