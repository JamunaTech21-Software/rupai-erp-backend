import { db } from '../../lib/db.js';
import { AppError } from '../../lib/errors.js';
import { round2 } from './budgets.js';
import { headBook } from './headBook.js';
import { BUDGET_DEPARTMENTS, OTHER_COST_CENTERS, labelIn } from './heads.js';
import { budgetSettings, defaultYearFor, fyLabel } from './settings.js';
import { monthsOf, rangeOf, yearByCode } from '../master/yearLookup.js';
import { todayDhaka } from '../weather/entries.js';
import { statusLabel } from './workflow.js';

/**
 * RP1-267 shared core of the budget reports (Dashboard, Budget vs Actual, Utilization, Expense Forecast).
 * Filters: estate (required), financialYear (default Settings), department, division (a division id or a cost
 * center), category ALL | OPEX | CAPEX, period `from` / `to` (YYYY-MM inside the year; default the whole year).
 * Budget = the estate's Approved annual budget for the year, months of the period (`monthAmounts`); Actual and
 * Commitment = Expense Entry rows dated in the period. Utilization = (actual + commitment when Settings "Include
 * commitment" is on) / budget; Remaining = budget - actual - commitment.
 * RP1-287: the year and its months come from Master Data → Financial Year (start to end date); a budget line's
 * 12-month split fills the first 12 months.
 */
const VALIDATION = 'Please correct the highlighted fields.';
export const pct = (a: number, b: number) => (b ? round2((a / b) * 100) : 0);
export const sum = (l: number[]) => round2(l.reduce((s, v) => s + v, 0));

export interface Fig {
  budget: number;
  actual: number;
  commitment: number;
}
export interface Month {
  key: string;
  label: string;
  /** Index in the budget lines' 12 months. */
  index: number;
}

export async function loadReport(query: Record<string, unknown>) {
  const q = (k: string) => (typeof query[k] === 'string' ? query[k].trim() : '');
  const settings = await budgetSettings();
  const fields: Record<string, string> = {};
  const estate = q('estate')
    ? await db.estate.findFirst({
        where: { id: q('estate'), deletedAt: null },
        select: { id: true, estateName: true },
      })
    : null;
  if (!estate) fields.estate = 'Select an estate.';
  // RP1-291: the estate's own year (its current one by default).
  const fy = q('financialYear') || (estate ? await defaultYearFor(estate.id) : settings.defaultFinancialYear);
  const year = estate ? await yearByCode(estate.id, fy) : null;
  if (estate ? !year : !(await db.financialYear.count({ where: { code: fy, deletedAt: null } })))
    fields.financialYear = estate
      ? 'Select a financial year of this estate from the list.'
      : 'Select a financial year from the list.';
  const department = q('department') === 'ALL' ? '' : q('department');
  if (department && !BUDGET_DEPARTMENTS.some((d) => d.value === department))
    fields.department = 'Select a value from the list.';
  const division = q('division') === 'ALL' ? '' : q('division');
  const category = (q('category') || 'ALL').toUpperCase();
  if (!['ALL', 'OPEX', 'CAPEX'].includes(category)) fields.category = 'Select a value from the list.';
  if (Object.keys(fields).length || !estate || !year) throw new AppError('VALIDATION', VALIDATION, fields);
  if (division && !OTHER_COST_CENTERS.some((o) => o.value === division)) {
    const d = await db.division.findFirst({
      where: { id: division, estate: estate.id, deletedAt: null },
      select: { id: true },
    });
    if (!d) throw new AppError('VALIDATION', VALIDATION, { division: 'Select a division of this estate.' });
  }
  const all: Month[] = monthsOf(year).map(({ key, label, index }) => ({ key, label, index }));
  const lastMonth = all[all.length - 1] as Month;
  const from = q('from') || (all[0] as Month).key;
  const to = q('to') || lastMonth.key;
  const months = all.filter((m) => m.key >= from && m.key <= to);
  if (
    !/^\d{4}-\d{2}$/.test(from) ||
    !/^\d{4}-\d{2}$/.test(to) ||
    !months.length ||
    from > to ||
    !all.some((m) => m.key === from) ||
    !all.some((m) => m.key === to)
  )
    throw new AppError('VALIDATION', VALIDATION, {
      period: `Pick months inside ${fyLabel(fy)} (from ${(all[0] as Month).key} to ${lastMonth.key}).`,
    });

  const budgets = await db.budget.findMany({
    where: { estate: estate.id, financialYear: fy, deletedAt: null },
    orderBy: { updatedAt: 'desc' },
    include: { lines: true },
  });
  const budget = budgets.find((b) => b.status === 'APPROVED') ?? null;
  const book = await headBook(estate.id, fy);
  const latest = budgets[0] ?? null;
  const inFilter = (r: { department: string; costCenter: string; category: string }) =>
    (!department || r.department === department) &&
    (!division || r.costCenter === division) &&
    (category === 'ALL' || r.category === category);
  const lines = (budget?.lines ?? []).filter(inFilter).map((l) => ({
    ...l,
    annualAmount: Number(l.annualAmount),
    months: (l.monthAmounts as number[]).map(Number),
  }));
  const firstDay = new Date(`${(months[0] as Month).key}-01T00:00:00.000Z`);
  const last = months[months.length - 1] as Month;
  const afterLast = new Date(Date.UTC(Number(last.key.slice(0, 4)), Number(last.key.slice(5, 7)), 1));
  const expenses = (
    await db.budgetExpense.findMany({
      where: {
        estate: estate.id,
        financialYear: fy,
        deletedAt: null,
        expenseDate: { gte: firstDay, lt: afterLast },
      },
      select: {
        department: true,
        costCenter: true,
        category: true,
        head: true,
        type: true,
        amount: true,
        expenseDate: true,
      },
    })
  )
    .filter(inFilter)
    .map((e) => ({ ...e, amount: Number(e.amount), month: e.expenseDate.toISOString().slice(0, 7) }));
  const include = settings.includeCommitment;

  /** Budget (period months), actual and commitment of lines / expenses matching `pick`. */
  const fig = (
    pick: (r: { department: string; head: string; category: string; costCenter: string }) => boolean,
    only?: Month[],
  ): Fig => {
    const ms = only ?? months;
    return {
      budget: sum(lines.filter(pick).flatMap((l) => ms.map((m) => l.months[m.index] ?? 0))),
      actual: sum(
        expenses
          .filter((e) => pick(e) && e.type === 'ACTUAL' && ms.some((m) => m.key === e.month))
          .map((e) => e.amount),
      ),
      commitment: sum(
        expenses
          .filter((e) => pick(e) && e.type === 'COMMITMENT' && ms.some((m) => m.key === e.month))
          .map((e) => e.amount),
      ),
    };
  };
  const used = (f: Fig) => round2(f.actual + (include ? f.commitment : 0));
  const view = (f: Fig) => ({
    ...f,
    remaining: round2(f.budget - f.actual - f.commitment),
    utilization: pct(used(f), f.budget),
    level: levelOf(pct(used(f), f.budget), f.budget),
  });
  const levelOf = (u: number, b: number) =>
    !b
      ? 'NO_BUDGET'
      : u > settings.overBudgetThreshold
        ? 'OVER_BUDGET'
        : u >= settings.criticalThreshold
          ? 'CRITICAL'
          : u >= settings.warningThreshold
            ? 'WARNING'
            : 'OK';
  const heads = [...new Set([...lines.map((l) => l.head), ...expenses.map((e) => e.head)])];
  const departments = BUDGET_DEPARTMENTS.filter(
    (d) => lines.some((l) => l.department === d.value) || expenses.some((e) => e.department === d.value),
  );
  return {
    settings,
    estate,
    fy,
    filters: {
      estate: estate.id,
      estateName: estate.estateName,
      financialYear: fy,
      financialYearLabel: fyLabel(fy),
      department: department || null,
      departmentLabel: labelIn(BUDGET_DEPARTMENTS, department),
      division: division || null,
      category,
      from,
      to,
      periodLabel: `${(months[0] as Month).label} ${from.slice(0, 4)} – ${last.label} ${to.slice(0, 4)}`,
      includeCommitment: include,
    },
    budget: budget
      ? {
          id: budget.id,
          budgetCode: budget.budgetCode,
          budgetName: budget.budgetName,
          status: budget.status,
          statusLabel: statusLabel(budget.status),
        }
      : null,
    notApproved:
      !budget && latest
        ? { budgetCode: latest.budgetCode, status: latest.status, statusLabel: statusLabel(latest.status) }
        : null,
    allMonths: all,
    months,
    lines,
    expenses,
    heads,
    departments,
    fig,
    view,
    used,
    levelOf,
    headLabel: (h: string) => book.label(h),
  };
}
export type Report = Awaited<ReturnType<typeof loadReport>>;
export const LEVEL_LABELS: Record<string, string> = {
  OK: 'Within Budget',
  WARNING: 'Warning',
  CRITICAL: 'Critical',
  OVER_BUDGET: 'Over Budget',
  NO_BUDGET: 'No Budget',
};

/** Period default of Budget vs Actual and Budget Utilization: year to date (start of the year to this month), or the
 * whole year when today is outside it. A period the page sends is kept. */
export async function withYtd(query: Record<string, unknown>) {
  if (query.from || query.to) return query;
  const fy =
    typeof query.financialYear === 'string' && query.financialYear
      ? query.financialYear
      : await defaultYearFor(query.estate);
  const year = await yearByCode(query.estate, fy);
  if (!year) return query;
  const { from, to } = rangeOf(year);
  const now = todayDhaka().slice(0, 7);
  return now >= from.slice(0, 7) && now <= to.slice(0, 7)
    ? { ...query, from: from.slice(0, 7), to: now }
    : query;
}
