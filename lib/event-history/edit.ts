// Which history fields can be edited, and how. Sheet rows take figures; snapshot rows only category and notes.
import { CATEGORIES, ptDaysFromCost } from './rules';

const ALWAYS = ['category', 'notes'] as const;
const SHEET_FIGURES = ['sales', 'days', 'rental', 'pt_cost', 'ft_cost', 'delivery'] as const;

export function editableFields(source: 'sheet' | 'xcms'): readonly string[] {
  return source === 'sheet' ? [...ALWAYS, ...SHEET_FIGURES] : [...ALWAYS];
}

export function parseEdit(
  source: 'sheet' | 'xcms',
  field: string,
  raw: unknown,
): { ok: true; column: string; value: string | number | null; extra?: Record<string, number> } | { ok: false; error: string } {
  if (!editableFields(source).includes(field)) return { ok: false, error: `${field} cannot be edited on ${source} rows` };
  if (field === 'category') {
    if (typeof raw !== 'string' || !(CATEGORIES as readonly string[]).includes(raw)) return { ok: false, error: 'Unknown category' };
    return { ok: true, column: 'category', value: raw };
  }
  if (field === 'notes') {
    if (raw !== null && typeof raw !== 'string') return { ok: false, error: 'Notes must be text' };
    return { ok: true, column: 'notes', value: raw && (raw as string).trim() ? (raw as string).trim() : null };
  }
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n) || n < 0) return { ok: false, error: `${field} must be a number of 0 or more` };
  if (field === 'days' && (!Number.isInteger(n) || n < 1)) return { ok: false, error: 'days must be a whole number of 1 or more' };
  if (field === 'pt_cost') {
    return { ok: true, column: 'pt_cost', value: n, extra: { pt_days: ptDaysFromCost(n) } };
  }
  return { ok: true, column: field, value: n };
}
