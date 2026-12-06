import { db } from '../../lib/db.js';
import { departmentLabel } from './departments.js';
import { CATEGORY_LABELS } from './heads.js';

/**
 * RP1-295 / RP1-299 the Budget Heads (Master Data → Budget Head: one common list for every estate and financial
 * year) as the budget module reads them: labels for answers (deleted and Inactive heads too, so old records keep
 * their names) and the checks of a form line (an Active head allowed for its department, with an Active sub head).
 */
export type BookSub = { value: string; label: string; unit: string | null; active: boolean };
export type BookHead = {
  value: string;
  label: string;
  category: 'OPEX' | 'CAPEX';
  unit: string | null;
  departments: string[];
  sortOrder: number;
  active: boolean;
  subHeads: BookSub[];
};
export type HeadBook = {
  /** Live heads in sort order (Active and Inactive). */
  heads: BookHead[];
  head: (code: unknown) => BookHead | null;
  sub: (head: unknown, code: unknown) => BookSub | null;
  label: (code: unknown) => string;
  subLabel: (head: unknown, code: unknown) => string | null;
};

const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');

/** The common list of heads. */
export async function headBook(): Promise<HeadBook> {
  const rows = await db.budgetHead.findMany({
    include: { subHeads: { orderBy: { position: 'asc' } } },
    orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
  });
  const all = rows.map((r) => ({
    value: r.code,
    label: r.name,
    category: r.category === 'CAPEX' ? ('CAPEX' as const) : ('OPEX' as const),
    unit: r.unit,
    departments: Array.isArray(r.departments) ? (r.departments as string[]) : [],
    sortOrder: r.sortOrder,
    active: r.status === 'ACTIVE' && !r.deletedAt,
    deleted: Boolean(r.deletedAt),
    subHeads: r.subHeads.map((s) => ({
      value: s.code,
      label: s.name,
      unit: s.unit,
      active: s.status === 'ACTIVE',
    })),
  }));
  const byCode = new Map(all.map((h) => [h.value, h]));
  const head = (code: unknown) => (typeof code === 'string' ? (byCode.get(code) ?? null) : null);
  const sub = (h: unknown, code: unknown) => head(h)?.subHeads.find((s) => s.value === code) ?? null;
  return {
    heads: all.filter((h) => !h.deleted),
    head,
    sub,
    label: (code) => head(code)?.label ?? text(code),
    subLabel: (h, code) => (code ? (sub(h, code)?.label ?? text(code)) : null),
  };
}

/**
 * Why `code` cannot be used on a line: not in Master Data → Budget Head (or deleted), Inactive (unless the record
 * already held it: `kept`), or not allowed for `department`. Nothing when it is fine.
 */
export function headProblem(book: HeadBook, code: unknown, department?: unknown, kept?: Set<string>) {
  const h = book.head(code);
  if (!h || !book.heads.some((x) => x.value === h.value))
    return `${text(code)} is not a budget head. Add it in Master Data → Budget Head.`;
  if (!h.active && !kept?.has(h.value)) return `${h.label} is Inactive in Master Data → Budget Head.`;
  if (typeof department === 'string' && department && !h.departments.includes(department))
    return `${h.label} is not used by ${departmentLabel(department) ?? department} (Master Data → Budget Head).`;
  return undefined;
}

/** Why a sub head cannot be used: not a sub head of the head, or Inactive (unless kept). */
export function subHeadProblem(book: HeadBook, head: unknown, code: unknown, kept?: Set<string>) {
  if (code === null || code === undefined || code === '') return undefined;
  const s = book.sub(head, code);
  if (!s) return `Select a sub head of ${book.label(head)}.`;
  if (!s.active && !kept?.has(`${text(head)}|${text(code)}`))
    return `${s.label} is Inactive in Master Data → Budget Head.`;
  return undefined;
}

export const categoryLabelOf = (book: HeadBook, code: unknown) =>
  CATEGORY_LABELS[book.head(code)?.category ?? ''] ?? null;
