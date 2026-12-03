import { Router } from 'express';

import { docsPaths } from '../../docs/openapi.js';
import { AppError } from '../../lib/errors.js';
import { exportFormat, sendExport } from '../../lib/export.js';
import { todayDhaka } from '../weather/entries.js';
import { round2 } from './budgets.js';
import { type Month, loadReport, pct, sum } from './reportCore.js';
import { FORECAST_METHODS } from './settings.js';

/**
 * RP1-276 B.14 Expense Forecast (`/budget-expense-forecast`, `images/5.jpeg`): `GET /budget/expense-forecast?estate=
 * &financialYear=&department=&division=&category=&method=TREND|BUDGET|SEASONAL&asOf=YYYY-MM&view=DEPARTMENT|HEAD`
 * (+ `/export`). Read only; Recalculate Forecast = call it again.
 *
 * Forecasted Expense = Actual (YTD) + Commitment + Projected (remaining months).
 * - Actual (YTD): ACTUAL expenses from the start of the year to `asOf` (default the last full month, so the
 *   design's "Actual (Jan – Oct)" with the forecast for Nov – Dec).
 * - Commitment: the year's open commitments (left out of the forecast when Settings "Include commitment in
 *   forecast" is off).
 * - Projected, per department + budget head, by the method (default Settings):
 *   TREND = average monthly actual of the last N months (Settings) × remaining months;
 *   BUDGET = the remaining months of the budget allocation;
 *   SEASONAL = the run rate shaped by the Settings monthly % (actual of the last N months / their % × each
 *   remaining month's %).
 *   With no actual month yet (year not started) TREND and SEASONAL fall back to BUDGET.
 */
export const budgetExpenseForecastRouter = Router();

const VALIDATION = 'Please correct the highlighted fields.';
type Pick = (x: { department: string; head: string; category: string; costCenter: string }) => boolean;

function previousMonth(key: string) {
  const d = new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 2, 1));
  return d.toISOString().slice(0, 7);
}

async function build(query: Record<string, unknown>) {
  const q = (k: string) => (typeof query[k] === 'string' ? query[k].trim() : '');
  const view = (q('view') || 'DEPARTMENT').toUpperCase();
  const fields: Record<string, string> = {};
  if (!['DEPARTMENT', 'HEAD'].includes(view)) fields.view = 'Select a value from the list.';
  const methodIn = q('method').toUpperCase();
  if (methodIn && !FORECAST_METHODS.some((m) => m.value === methodIn))
    fields.method = 'Select a forecast method from the list.';
  if (Object.keys(fields).length) throw new AppError('VALIDATION', VALIDATION, fields);

  const r = await loadReport({ ...query, from: undefined, to: undefined });
  const s = r.settings;
  const method = methodIn || s.forecastMethod;
  const all = r.allMonths;
  const first = all[0] as Month;
  const last = all[all.length - 1] as Month;

  // Last actual month: `asOf`, else the last full month (clamped to the year).
  let asOf = q('asOf');
  if (asOf) {
    if (!/^\d{4}-\d{2}$/.test(asOf) || asOf < previousMonth(first.key) || asOf > last.key)
      throw new AppError('VALIDATION', VALIDATION, {
        asOf: `Pick a month from ${first.key} to ${last.key}.`,
      });
  } else {
    asOf = previousMonth(todayDhaka().slice(0, 7));
    if (asOf > last.key) asOf = last.key;
  }
  const actualMonths = all.filter((m) => m.key <= asOf);
  const remainingMonths = all.filter((m) => m.key > asOf);
  const trendN = Math.min(s.trendMonths, actualMonths.length);
  const trendMonths = actualMonths.slice(actualMonths.length - trendN);
  const used = method !== 'BUDGET' && !trendMonths.length ? 'BUDGET' : method;
  const seasonal = s.seasonalPercents;
  const includeCommitment = s.forecastIncludeCommitment;

  /** Forecast figures of the lines / expenses matching `pick`, with the projection per remaining month. */
  const forecastOf = (pick: Pick) => {
    const budget = r.fig(pick, all).budget;
    const actual = r.fig(pick, actualMonths).actual;
    const commitment = r.fig(pick, all).commitment;
    let monthly: number[];
    if (used === 'BUDGET') monthly = remainingMonths.map((m) => r.fig(pick, [m]).budget);
    else {
      const recent = r.fig(pick, trendMonths).actual;
      if (used === 'TREND') {
        const rate = recent / trendMonths.length;
        monthly = remainingMonths.map(() => rate);
      } else {
        const share = sum(trendMonths.map((m) => seasonal[m.index] ?? 0));
        monthly = remainingMonths.map((m) => (share ? (recent / share) * (seasonal[m.index] ?? 0) : 0));
      }
    }
    monthly = monthly.map(round2);
    const projected = sum(monthly);
    const forecast = round2(actual + (includeCommitment ? commitment : 0) + projected);
    const variance = round2(budget - forecast);
    const utilization = pct(forecast, budget);
    return {
      budget,
      actual,
      commitment,
      projected,
      forecast,
      utilization,
      variance,
      level: r.levelOf(utilization, budget),
      monthly,
    };
  };

  const total = forecastOf(() => true);
  const groups =
    view === 'HEAD'
      ? r.departments.flatMap((d) =>
          r.heads.map((h) => ({
            key: `${d.value}|${h}`,
            label: r.headLabel(h),
            department: d.value,
            departmentLabel: d.label,
            head: h,
            pick: (x: { department: string; head: string }) => x.department === d.value && x.head === h,
          })),
        )
      : r.departments.map((d) => ({
          key: d.value,
          label: d.label,
          department: d.value,
          departmentLabel: d.label,
          head: null as string | null,
          pick: (x: { department: string }) => x.department === d.value,
        }));
  const rows = groups
    .map(({ pick, ...g }) => {
      const f: Partial<ReturnType<typeof forecastOf>> = forecastOf(pick);
      delete f.monthly;
      return { ...g, ...(f as Omit<ReturnType<typeof forecastOf>, 'monthly'>) };
    })
    .filter((x) => x.budget || x.actual || x.commitment)
    .map((x, i) => ({ sl: i + 1, ...x }));
  const depts =
    view === 'DEPARTMENT'
      ? rows
      : r.departments
          .map((d) => ({ label: d.label, ...forecastOf((x) => x.department === d.value) }))
          .filter((x) => x.budget || x.actual || x.commitment);

  const label = (ms: Month[]) =>
    ms.length ? `${(ms[0] as Month).label} – ${(ms[ms.length - 1] as Month).label}` : '';
  const actualLabel = label(actualMonths);
  const forecastLabel = label(remainingMonths);

  // Cumulative trend: budget all year; actual up to asOf; forecast from the last actual month to year-end
  // (commitment added in the first forecast month).
  let cb = 0;
  let ca = 0;
  let cf = 0;
  const trend = all.map((m) => {
    cb += r.fig(() => true, [m]).budget;
    const isActual = m.key <= asOf;
    if (isActual) ca += r.fig(() => true, [m]).actual;
    const ri = remainingMonths.findIndex((x) => x.key === m.key);
    if (isActual) cf = ca;
    else cf += (total.monthly[ri] ?? 0) + (ri === 0 && includeCommitment ? total.commitment : 0);
    return {
      month: m.key,
      label: m.label,
      forecastMonth: !isActual,
      budget: round2(cb),
      actual: isActual ? round2(ca) : null,
      forecast: isActual && m.key !== asOf ? null : round2(cf),
    };
  });

  const under = total.variance >= 0;
  const varianceText = `${Math.abs(pct(total.variance, total.budget)).toFixed(1)}% ${under ? 'Under' : 'Over'} Budget`;
  const crore = (v: number) => `৳ ${(v / 10000000).toFixed(2)} Cr`;
  const insights: { type: 'OK' | 'WARNING'; message: string }[] = [];
  if (total.budget) {
    insights.push({
      type: total.utilization > s.overBudgetThreshold ? 'WARNING' : 'OK',
      message: `Forecasted year-end expense is ${crore(total.forecast)} (${total.utilization.toFixed(1)}% of approved budget).`,
    });
    insights.push({
      type: under ? 'OK' : 'WARNING',
      message: `Expected variance: ${crore(Math.abs(total.variance))} (${Math.abs(pct(total.variance, total.budget)).toFixed(1)}% ${under ? 'under' : 'over'} budget).`,
    });
    const over = depts.filter((d) => d.level === 'OVER_BUDGET').sort((x, y) => y.utilization - x.utilization);
    insights.push(
      over.length
        ? {
            type: 'WARNING',
            message: `Over budget as per forecast: ${over.map((d) => `${d.label} (${d.utilization.toFixed(1)}%)`).join(', ')}.`,
          }
        : { type: 'OK', message: 'All departments are within budget as per forecast.' },
    );
    for (const d of depts.filter((x) => x.level === 'CRITICAL' || x.level === 'WARNING'))
      insights.push({
        type: 'WARNING',
        message: `${d.label} is projected at ${d.utilization.toFixed(1)}% utilization (close to budget limit).${forecastLabel ? ` Monitor spending in ${forecastLabel}.` : ''}`,
      });
  }

  const methodLabel = FORECAST_METHODS.find((m) => m.value === used)?.label ?? used;
  const projection =
    used === 'BUDGET'
      ? 'Projection (Budget Method) = Remaining monthly budget allocation.'
      : used === 'TREND'
        ? `Projection (Trend Method) = Average monthly expense (last ${trendN} month${trendN === 1 ? '' : 's'}) × Remaining months.`
        : `Projection (Seasonal Method) = Run rate of the last ${trendN} month${trendN === 1 ? '' : 's'} shaped by the monthly %.`;

  const totalRow = {
    label: 'Total',
    budget: total.budget,
    actual: total.actual,
    commitment: total.commitment,
    projected: total.projected,
    forecast: total.forecast,
    utilization: total.utilization,
    variance: total.variance,
  };
  return {
    view,
    rows,
    totalRow,
    actualLabel,
    forecastLabel,
    body: {
      filters: {
        ...r.filters,
        from: undefined,
        to: undefined,
        periodLabel: undefined,
        view,
        method,
        methodLabel: FORECAST_METHODS.find((m) => m.value === method)?.label ?? method,
        methodUsed: used,
        methodUsedLabel: methodLabel,
        trendMonths: trendN,
        asOf,
        actualPeriod: actualLabel,
        forecastPeriod: forecastLabel,
        remainingMonths: remainingMonths.length,
        includeCommitment,
      },
      budget: r.budget,
      notApproved: r.notApproved,
      methods: FORECAST_METHODS,
      cards: {
        approvedBudget: total.budget,
        actual: total.actual,
        actualPercent: pct(total.actual, total.budget),
        actualPeriod: actualLabel,
        commitment: total.commitment,
        commitmentPercent: pct(total.commitment, total.budget),
        forecast: total.forecast,
        forecastPercent: total.utilization,
        variance: total.variance,
        variancePercent: Math.abs(pct(total.variance, total.budget)),
        varianceDirection: under ? 'UNDER' : 'OVER',
        varianceLabel: varianceText,
      },
      trend,
      breakdown: {
        forecast: total.forecast,
        actual: { amount: total.actual, percent: pct(total.actual, total.forecast) },
        projected: { amount: total.projected, percent: pct(total.projected, total.forecast) },
        commitment: {
          amount: includeCommitment ? total.commitment : 0,
          percent: includeCommitment ? pct(total.commitment, total.forecast) : 0,
        },
      },
      summary: [
        { key: 'APPROVED_BUDGET', label: 'Approved Budget', amount: total.budget },
        { key: 'ACTUAL', label: `Actual (${actualLabel || '–'})`, amount: total.actual },
        { key: 'COMMITMENT', label: 'Commitment', amount: total.commitment },
        { key: 'PROJECTED', label: `Forecast (${forecastLabel || '–'})`, amount: total.projected },
        { key: 'FORECAST', label: 'Forecasted Expense (Year-end)', amount: total.forecast },
        { key: 'VARIANCE', label: 'Variance (Budget – Forecast)', amount: total.variance },
        {
          key: 'VARIANCE_PERCENT',
          label: 'Variance %',
          percent: Math.abs(pct(total.variance, total.budget)),
          direction: under ? 'UNDER' : 'OVER',
        },
      ],
      table: { rows, total: totalRow },
      insights,
      note: `Forecast is calculated as: Forecasted Expense = Actual (YTD)${includeCommitment ? ' + Commitment' : ''} + Projected Expense (Remaining Months). ${projection}`,
    },
  };
}

budgetExpenseForecastRouter.get('/expense-forecast', async (req, res) => {
  res.json((await build(req.query)).body);
});

budgetExpenseForecastRouter.get('/expense-forecast/export', async (req, res) => {
  const format = exportFormat(req.query.format);
  const { view, rows, totalRow, actualLabel, forecastLabel, body } = await build(req.query);
  const head = view === 'HEAD';
  await sendExport(res, format, {
    fileName: `expense-forecast-${body.filters.financialYear}`,
    sheet: head ? 'By Budget Head' : 'By Department',
    rows: [...rows, { ...totalRow, sl: '', departmentLabel: '' }] as Record<string, unknown>[],
    columns: [
      { header: '#', value: (x) => x.sl, width: 5 },
      ...(head
        ? [{ header: 'Department', value: (x: Record<string, unknown>) => x.departmentLabel, width: 24 }]
        : []),
      { header: head ? 'Budget Head' : 'Department', value: (x) => x.label, width: 28 },
      { header: 'Budget (৳)', value: (x) => x.budget, width: 16, numFmt: '#,##0' },
      { header: `Actual (${actualLabel || '–'}) (৳)`, value: (x) => x.actual, width: 18, numFmt: '#,##0' },
      { header: 'Commitment (৳)', value: (x) => x.commitment, width: 16, numFmt: '#,##0' },
      {
        header: `Forecast (${forecastLabel || '–'}) (৳)`,
        value: (x) => x.projected,
        width: 18,
        numFmt: '#,##0',
      },
      { header: 'Forecasted Expense (৳)', value: (x) => x.forecast, width: 18, numFmt: '#,##0' },
      { header: 'Utilization % (Forecast)', value: (x) => x.utilization, width: 14, numFmt: '0.0' },
      { header: 'Variance (৳)', value: (x) => x.variance, width: 16, numFmt: '#,##0' },
    ],
  });
});

docsPaths['/budget/expense-forecast'] = {
  get: {
    tags: ['Budget'],
    summary:
      'Expense Forecast: report filters + method=TREND|BUDGET|SEASONAL, asOf=YYYY-MM, view=DEPARTMENT|HEAD',
    responses: { '200': { description: 'report' } },
  },
};
docsPaths['/budget/expense-forecast/export'] = {
  get: {
    tags: ['Budget'],
    summary: 'Expense Forecast table as xlsx (default) or csv',
    responses: { '200': { description: 'file' } },
  },
};
