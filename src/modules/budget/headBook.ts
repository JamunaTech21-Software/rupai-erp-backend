import { db } from '../../lib/db.js';
import { CATEGORY_LABELS, labelIn, BUDGET_DEPARTMENTS } from './heads.js';

/**
 * RP1-295 the Budget Heads of one estate + financial year (Master Data → Budget Head, RP1-294), as the budget
 * module reads them: labels for answers (deleted and Inactive heads too, so old records keep their names) and the
 * checks of a form line (an Active head of the record's estate and year, allowed for its department, with an
 * Active sub head). Replaces the fixed list of RP1-242.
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
  estate: string;
  financialYear: string;
  /** Live heads in sort order (Active and Inactive). */
  heads: BookHead[];
  head: (code: unknown) => BookHead | null;
  sub: (head: unknown, code: unknown) => BookSub | null;
  label: (code: unknown) => string;
  subLabel: (head: unknown, code: unknown) => string | null;
};

const keyOf = (estate: string, financialYear: string) => `${estate}|${financialYear}`;
const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');

function build(estate: string, financialYear: string, rows: Row[]): HeadBook {
  // A live head wins over a deleted one of the same code (codes are unique per estate + year anyway).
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
  const byCode = new Map<string, (typeof all)[number]>();
  for (const h of all) if (!byCode.has(h.value) || !h.deleted) byCode.set(h.value, h);
  const head = (code: unknown) => (typeof code === 'string' ? (byCode.get(code) ?? null) : null);
  const sub = (h: unknown, code: unknown) => head(h)?.subHeads.find((s) => s.value === code) ?? null;
  return {
    estate,
    financialYear,
    heads: all
      .filter((h) => !h.deleted)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.value.localeCompare(b.value)),
    head,
    sub,
    label: (code) => head(code)?.label ?? text(code),
    subLabel: (h, code) => (code ? (sub(h, code)?.label ?? text(code)) : null),
  };
}

type Row = Awaited<ReturnType<typeof load>>[number];
const load = (pairs: { estate: string; financialYear: string }[]) =>
  db.budgetHead.findMany({
    where: { OR: pairs.map((p) => ({ estate: p.estate, financialYear: p.financialYear })) },
    include: { subHeads: { orderBy: { position: 'asc' } } },
    orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
  });

/** The heads of one estate + year. */
export async function headBook(estate: unknown, financialYear: unknown): Promise<HeadBook> {
  const e = typeof estate === 'string' ? estate : '';
  const fy = typeof financialYear === 'string' ? financialYear : '';
  return build(e, fy, e && fy ? await load([{ estate: e, financialYear: fy }]) : []);
}

/** Books for several estate + year pairs at once (lists), by `estate|year`; `of(estate, year)` always answers. */
export async function headBooks(pairs: { estate: string; financialYear: string }[]) {
  const unique = [...new Map(pairs.map((p) => [keyOf(p.estate, p.financialYear), p])).values()];
  const rows = unique.length ? await load(unique) : [];
  const books = new Map(
    unique.map((p) => [
      keyOf(p.estate, p.financialYear),
      build(
        p.estate,
        p.financialYear,
        rows.filter((r) => r.estate === p.estate && r.financialYear === p.financialYear),
      ),
    ]),
  );
  return {
    of: (estate: unknown, financialYear: unknown) =>
      books.get(keyOf(String(estate), String(financialYear))) ??
      build(String(estate), String(financialYear), []),
  };
}

/** The book of the annual budget a document belongs to. */
export async function bookOfBudget(budgetId: unknown) {
  const b =
    typeof budgetId === 'string' && budgetId
      ? await db.budget.findFirst({ where: { id: budgetId }, select: { estate: true, financialYear: true } })
      : null;
  return headBook(b?.estate, b?.financialYear);
}

/**
 * Why `code` cannot be used on a line: not a head of the estate's year, Inactive (unless the record already held
 * it: `kept`), or not allowed for `department`. Nothing when it is fine.
 */
export function headProblem(book: HeadBook, code: unknown, department?: unknown, kept?: Set<string>) {
  const h = book.head(code);
  if (!h || !book.heads.some((x) => x.value === h.value))
    return `${String(code)} is not a budget head of this estate for ${book.financialYear}. Add it in Master Data → Budget Head.`;
  if (!h.active && !kept?.has(h.value)) return `${h.label} is Inactive in Master Data → Budget Head.`;
  if (typeof department === 'string' && department && !h.departments.includes(department))
    return `${h.label} is not used by ${labelIn(BUDGET_DEPARTMENTS, department) ?? department} (Master Data → Budget Head).`;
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

/**
 * Every live head of any estate and year, one per code (first by sort order): only to read names in a file
 * before the record's estate and year are known (its save checks the real book).
 */
export async function anyHeadBook(): Promise<HeadBook> {
  const rows = await db.budgetHead.findMany({
    where: { deletedAt: null },
    include: { subHeads: { orderBy: { position: 'asc' } } },
    orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }, { financialYear: 'desc' }],
  });
  const seen = new Set<string>();
  return build(
    '',
    '',
    rows.filter((r) => (seen.has(r.code) ? false : (seen.add(r.code), true))),
  );
}
