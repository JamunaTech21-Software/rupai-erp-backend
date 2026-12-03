import { db } from '../../lib/db.js';

/**
 * RP1-287 the Financial Year master as the budget module reads it: the current year, a year by code, the year
 * holding a date, its months, and why a year cannot take new work (missing or Closed). No import from the budget
 * module, so both sides can use it.
 */
export type Year = {
  code: string;
  name: string;
  startDate: Date;
  endDate: Date;
  status: string;
  isCurrent: boolean;
};
const SELECT = {
  code: true,
  name: true,
  startDate: true,
  endDate: true,
  status: true,
  isCurrent: true,
} as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export const currentYear = (): Promise<Year | null> =>
  db.financialYear.findFirst({ where: { deletedAt: null, isCurrent: true }, select: SELECT });

export const yearByCode = (code: unknown): Promise<Year | null> =>
  typeof code === 'string' && code
    ? db.financialYear.findFirst({ where: { code, deletedAt: null }, select: SELECT })
    : Promise.resolve(null);

/** The year whose start–end holds `date` (YYYY-MM-DD). */
export function yearOfDate(date: string): Promise<Year | null> {
  const day = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(day.getTime())) return Promise.resolve(null);
  return db.financialYear.findFirst({
    where: { deletedAt: null, startDate: { lte: day }, endDate: { gte: day } },
    select: SELECT,
  });
}

export const rangeOf = (y: Year) => ({ from: isoDay(y.startDate), to: isoDay(y.endDate) });

/**
 * Every calendar month the year touches, in order: `key` YYYY-MM, `label` Jan…, `index` the place in a budget
 * line's monthly split (a 12-month split: months past the 12th have no budget).
 */
export function monthsOf(y: Year) {
  const out: { key: string; label: string; index: number; year: number }[] = [];
  let d = new Date(Date.UTC(y.startDate.getUTCFullYear(), y.startDate.getUTCMonth(), 1));
  for (let i = 0; d <= y.endDate; i += 1) {
    out.push({
      key: d.toISOString().slice(0, 7),
      label: MONTHS[d.getUTCMonth()] as string,
      index: i,
      year: d.getUTCFullYear(),
    });
    d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
  }
  return out;
}

/** Why `code` cannot take new or changed budget work; nothing when it is an Open year. */
export async function yearProblem(code: unknown) {
  const y = await yearByCode(code);
  if (!y) return `${String(code)} is not in Master Data → Financial Year. Add it there first.`;
  if (y.status !== 'OPEN')
    return `${y.name} (${y.code}) is Closed: reopen it in Master Data → Financial Year first.`;
  return undefined;
}

/** The same for a document inside an annual budget (department budget, allocation, revision). */
export async function budgetYearProblem(budgetId: unknown) {
  if (typeof budgetId !== 'string' || !budgetId) return undefined;
  const b = await db.budget.findFirst({ where: { id: budgetId }, select: { financialYear: true } });
  return b ? yearProblem(b.financialYear) : undefined;
}
