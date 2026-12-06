// Helpers for entering import containers quickly: parsing rows pasted from Excel,
// matching line names to existing items, and converting counted units to pieces.

import { ContainerLine, LineCountUnit, StockItem, StockItemUnit } from '../types';
import { normalizeItemName } from './firebaseUtils';

export const newLineId = (): string =>
  `l_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

export const emptyLine = (): ContainerLine => ({
  id: newLineId(),
  itemId: null,
  name: '',
  countIn: 'PIECE',
  expectedQty: null,
  receivedQty: null
});

const parseNumber = (raw: string): number | null => {
  // Accept "1,200", "1 200", "1200.5"
  const cleaned = raw.replace(/[\s,](?=\d{3}\b)/g, '').replace(',', '.').trim();
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  return Number(cleaned);
};

const parseCountIn = (raw: string): LineCountUnit | null => {
  const v = raw.trim().toLowerCase();
  if (/^(ctn|ctns|carton|cartons|cs|case|cases)$/.test(v)) return 'CARTON';
  if (/^(box|boxes|bx)$/.test(v)) return 'BOX';
  if (/^(pc|pcs|piece|pieces|unit|units|ea|each)$/.test(v)) return 'PIECE';
  return null;
};

// "Total", "TOTAL:", "Grand total", "Subtotal", "Sub-total" rows from a supplier sheet are sums, not items
// (only when the whole cell is the label, so an item like "Total Clean Spray" is kept)
const isTotalLabel = (name: string): boolean => /^(grand\s+)?(sub[\s-]?)?totals?\s*:?$/i.test(name.trim());

export interface ParsedRow {
  name: string;
  quantity: number;
  countIn: LineCountUnit;
}

/**
 * Parse rows copied from Excel / Google Sheets (tab separated) or typed as CSV.
 * Expected columns: item name, quantity, and optionally a unit word (pcs / cartons / boxes).
 * Header rows, total rows and rows without a usable quantity are skipped and reported.
 */
export const parsePastedRows = (text: string): { rows: ParsedRow[]; skipped: string[] } => {
  const rows: ParsedRow[] = [];
  const skipped: string[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    // Excel/Sheets paste uses tabs; otherwise accept ";" or "," separated text
    const separator = line.includes('\t') ? '\t' : line.includes(';') ? ';' : ',';
    const cells = line.split(separator).map(c => c.replace(/^"|"$/g, '').trim());

    // Single cell like "New Mop 3 pcs" (typed, or copied from a PDF): name, then quantity, then unit
    if (cells.length === 1) {
      const m = line.match(/^(.*?[^\d\s].*?)\s+(\d[\d,.]*)\s*([a-zA-Z]+)?$/);
      const quantity = m ? parseNumber(m[2]) : null;
      if (m && quantity !== null && quantity > 0 && (!m[3] || parseCountIn(m[3])) && !isTotalLabel(m[1])) {
        rows.push({ name: m[1].trim(), quantity, countIn: m[3] ? (parseCountIn(m[3]) as LineCountUnit) : 'PIECE' });
      } else {
        skipped.push(line);
      }
      continue;
    }

    const nameIndex = cells.findIndex(c => c && parseNumber(c) === null && !parseCountIn(c));
    if (nameIndex === -1 || isTotalLabel(cells[nameIndex])) { skipped.push(line); continue; }
    const name = cells[nameIndex];

    let quantity: number | null = null;
    let countIn: LineCountUnit = 'PIECE';
    for (const cell of cells.slice(nameIndex + 1)) {
      const n = parseNumber(cell);
      if (quantity === null && n !== null) { quantity = n; continue; }
      const unit = parseCountIn(cell);
      if (unit) countIn = unit;
    }
    // "200 ctn" in one cell
    if (quantity === null) {
      const m = cells.slice(nameIndex + 1).join(' ').match(/(\d[\d,.\s]*)\s*([a-zA-Z]+)?/);
      if (m) {
        quantity = parseNumber(m[1]);
        if (m[2] && parseCountIn(m[2])) countIn = parseCountIn(m[2]) as LineCountUnit;
      }
    }

    if (quantity === null || quantity <= 0) { skipped.push(line); continue; }
    rows.push({ name, quantity, countIn });
  }
  return { rows, skipped };
};

// ---------- matching ----------

const levenshtein = (a: string, b: string): number => {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
};

/** Exact match on normalized name ("  Latex  Gloves" == "latex gloves") among active items */
export const findExactItem = (name: string, items: StockItem[]): StockItem | undefined => {
  const wanted = normalizeItemName(name);
  return wanted ? items.find(i => !i.archived && normalizeItemName(i.name) === wanted) : undefined;
};

/** Close-but-not-exact matches, to catch typos before a duplicate item is created */
export const suggestSimilarItems = (name: string, items: StockItem[], max = 3): StockItem[] => {
  const wanted = normalizeItemName(name);
  if (wanted.length < 3) return [];
  return items
    .filter(i => !i.archived)
    .map(i => {
      const n = normalizeItemName(i.name);
      const contains = n.includes(wanted) || wanted.includes(n);
      const distance = levenshtein(wanted, n);
      const close = distance <= Math.max(1, Math.floor(Math.min(wanted.length, n.length) / 4));
      return { item: i, score: contains ? 0 : close ? distance : Infinity };
    })
    .filter(x => x.score !== Infinity && normalizeItemName(x.item.name) !== wanted)
    .sort((a, b) => a.score - b.score)
    .slice(0, max)
    .map(x => x.item);
};

// ---------- units ----------

const sizeOf = (h: StockItem['unitHierarchy'], name: 'carton' | 'box') => h?.find(u => u.name === name)?.size || 0;

/** Carton/box sizes for a line: from the existing item, or the sizes entered for a new item */
export const lineSizes = (line: ContainerLine, item?: StockItem): { carton: number; box: number } =>
  item
    ? { carton: sizeOf(item.unitHierarchy, 'carton'), box: sizeOf(item.unitHierarchy, 'box') }
    : { carton: line.cartonSize || 0, box: line.boxSize || 0 };

/** Convert a quantity counted in the line's unit to pieces. Returns null if the unit has no size set. */
export const toPieces = (qty: number | null, line: ContainerLine, item?: StockItem): number | null => {
  if (qty === null || qty === undefined) return null;
  if (line.countIn === 'PIECE') return qty;
  const sizes = lineSizes(line, item);
  const size = line.countIn === 'CARTON' ? sizes.carton : sizes.box;
  return size > 0 ? qty * size : null;
};

export const COUNT_IN_LABEL: Record<LineCountUnit, string> = { PIECE: 'pcs', BOX: 'boxes', CARTON: 'cartons' };

/** Build lines from parsed rows, linking to existing items where the name matches exactly */
export const rowsToLines = (rows: ParsedRow[], items: StockItem[]): ContainerLine[] =>
  rows.map(row => {
    const match = findExactItem(row.name, items);
    return {
      ...emptyLine(),
      itemId: match?.id ?? null,
      name: match?.name ?? row.name.trim(),
      unit: match ? undefined : StockItemUnit.PCS,
      packingPerUnit: match ? undefined : 1,
      countIn: row.countIn,
      expectedQty: row.quantity
    };
  });

export const discrepancyOf = (line: ContainerLine): number | null =>
  line.expectedQty === null || line.receivedQty === null ? null : line.receivedQty - line.expectedQty;
