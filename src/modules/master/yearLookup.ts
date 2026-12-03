import { db } from '../../lib/db.js';

/**
 * RP1-287 the Financial Year master as the budget module reads it: the current year, a year by code, the year
 * holding a date, its months, and why a year cannot take new work (missing or Closed). No import from the budget
 * module, so both sides can use it. RP1-291: every year belongs to an estate.
 */
export type Year = {
  estate: string;
  code: string;
  name: string;
  startDate: Date;
  endDate: Date;
  status: string;
  isCurrent: boolean;
};
const SELECT = {
  estate: true,
  code: true,
  name: true,
  startDate: true,
  endDate: true,
  status: true,
  isCurrent: true,
} as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** The estate's current year. */
export const currentYear = (estate: unknown): Promise<Year | null> =>
  str(estate)
    ? db.financialYear.findFirst({
        where: { estate: str(estate), deletedAt: null, isCurrent: true },
        select: SELECT,
      })
    : Promise.resolve(null);

/**
 * The code most estates have as current (latest on a tie): the default of pages before an estate is picked and of
 * Budget Settings. Null when no estate has a current year.
 */
export async function defaultYearCode(): Promise<string | null> {
  const rows = await db.financialYear.findMany({
    where: { deletedAt: null, isCurrent: true, estateRef: { deletedAt: null } },
    select: { code: true },
  });
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.code, (counts.get(r.code) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0]?.[0] ?? null;
}

/** The estate's current year code, else the common default. */
export const defaultYearOf = async (estate: unknown) =>
  (await currentYear(estate))?.code ?? (await defaultYearCode());

export const yearByCode = (estate: unknown, code: unknown): Promise<Year | null> =>
  str(estate) && str(code)
    ? db.financialYear.findFirst({
        where: { estate: str(estate), code: str(code), deletedAt: null },
        select: SELECT,
      })
    : Promise.resolve(null);

/** The estate's year whose start–end holds `date` (YYYY-MM-DD). */
export function yearOfDate(estate: unknown, date: string): Promise<Year | null> {
  const day = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  if (!str(estate) || Number.isNaN(day.getTime())) return Promise.resolve(null);
  return db.financialYear.findFirst({
    where: { estate: str(estate), deletedAt: null, startDate: { lte: day }, endDate: { gte: day } },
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

/** Why the estate's `code` cannot take new or changed budget work; nothing when it is an Open year. */
export async function yearProblem(estate: unknown, code: unknown) {
  if (!str(estate)) return undefined;
  const y = await yearByCode(estate, code);
  if (!y) {
    const e = await db.estate.findFirst({ where: { id: str(estate) }, select: { estateName: true } });
    return `${String(code)} is not set up for ${e?.estateName ?? 'this estate'} in Master Data → Financial Year. Add it there first.`;
  }
  if (y.status !== 'OPEN')
    return `${y.name} (${y.code}) is Closed for this estate: reopen it in Master Data → Financial Year first.`;
  return undefined;
}

/** The same for a document inside an annual budget (department budget, allocation, revision). */
export async function budgetYearProblem(budgetId: unknown) {
  if (typeof budgetId !== 'string' || !budgetId) return undefined;
  const b = await db.budget.findFirst({
    where: { id: budgetId },
    select: { estate: true, financialYear: true },
  });
  return b ? yearProblem(b.estate, b.financialYear) : undefined;
}

/** A year with the common default code (the first estate holding it as current): its dates for Budget Settings. */
export async function defaultYear(): Promise<Year | null> {
  const code = await defaultYearCode();
  return code
    ? db.financialYear.findFirst({
        where: { code, deletedAt: null, isCurrent: true, estateRef: { deletedAt: null } },
        orderBy: { estate: 'asc' },
        select: SELECT,
      })
    : null;
}

/** Each live estate with its current year (null when it has none). */
export async function currentYears() {
  const estates = await db.estate.findMany({
    where: { deletedAt: null },
    orderBy: { estateName: 'asc' },
    select: {
      id: true,
      estateName: true,
      financialYears: { where: { deletedAt: null, isCurrent: true }, select: SELECT, take: 1 },
    },
  });
  return estates.map((e) => {
    const y = e.financialYears[0];
    return {
      estate: e.id,
      estateName: e.estateName,
      financialYear: y
        ? {
            code: y.code,
            name: y.name,
            startDate: isoDay(y.startDate),
            endDate: isoDay(y.endDate),
            status: y.status,
          }
        : null,
    };
  });
}
