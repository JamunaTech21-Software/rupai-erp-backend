import { Router } from 'express';

import { docsPaths } from '../../docs/openapi.js';
import { AppError } from '../../lib/errors.js';
import { exportFormat, sendExport } from '../../lib/export.js';
import { todayDhaka } from '../weather/entries.js';
import { budgetSettings, financialYearRange } from './settings.js';
import { LEVEL_LABELS, type Report, loadReport, pct, sum } from './reportCore.js';

/**
 * RP1-270 B.12 Budget vs Actual (`/budget-vs-actual`, `images/8.jpeg`): `GET /budget/budget-vs-actual?estate=
 * &financialYear=&department=&division=&category=&from=&to=&view=DEPARTMENT|HEAD` (+ `/export`). Read only. Period
 * default: year to date (start of the year to this month; the whole year when today is outside it). Cards, monthly
 * trend with utilization, YTD donut, OPEX vs CAPEX summary, table by department or budget head, department
 * utilization bars and Key Insights.
 */
export const budgetVsActualRouter = Router();

/** Year to date unless the page sends a period. */
async function withYtd(query: Record<string, unknown>) {
  if (query.from || query.to) return query;
  const s = await budgetSettings();
  const fy =
    typeof query.financialYear === 'string' && query.financialYear
      ? query.financialYear
      : s.defaultFinancialYear;
  if (!/^\d{4}-\d{4}$/.test(fy)) return query;
  const { from, to } = financialYearRange(fy, s.yearStartMonth);
  const now = todayDhaka().slice(0, 7);
  return now >= from.slice(0, 7) && now <= to.slice(0, 7)
    ? { ...query, from: from.slice(0, 7), to: now }
    : query;
}

function table(r: Report, view: string) {
  const keys =
    view === 'HEAD'
      ? r.heads.map((h) => ({ key: h, label: r.headLabel(h), pick: (x: { head: string }) => x.head === h }))
      : r.departments.map((d) => ({
          key: d.value,
          label: d.label,
          pick: (x: { department: string }) => x.department === d.value,
        }));
  const rows = keys.map((k) => {
    const v = r.view(r.fig(k.pick));
    return {
      key: k.key,
      label: k.label,
      opexBudget: r.fig((x) => k.pick(x) && x.category === 'OPEX').budget,
      capexBudget: r.fig((x) => k.pick(x) && x.category === 'CAPEX').budget,
      totalBudget: v.budget,
      actual: v.actual,
      commitment: v.commitment,
      utilization: v.utilization,
      remaining: v.remaining,
      level: v.level,
      levelLabel: LEVEL_LABELS[v.level],
    };
  });
  const t = r.view(r.fig(() => true));
  return {
    rows: rows.map((x, i) => ({ sl: i + 1, ...x })),
    total: {
      label: 'Total',
      opexBudget: sum(rows.map((x) => x.opexBudget)),
      capexBudget: sum(rows.map((x) => x.capexBudget)),
      totalBudget: t.budget,
      actual: t.actual,
      commitment: t.commitment,
      utilization: t.utilization,
      remaining: t.remaining,
    },
  };
}

async function build(query: Record<string, unknown>) {
  const view = (typeof query.view === 'string' && query.view ? query.view : 'DEPARTMENT').toUpperCase();
  if (!['DEPARTMENT', 'HEAD'].includes(view))
    throw new AppError('VALIDATION', 'Please correct the highlighted fields.', {
      view: 'Select a value from the list.',
    });
  const r = await loadReport(await withYtd(query));
  const t = r.view(r.fig(() => true));
  const used = r.used(r.fig(() => true));
  const cat = (c: string) => ({ category: c, ...r.view(r.fig((x) => x.category === c)) });
  const tbl = table(r, view);
  const deptBars = r.departments
    .map((d) => {
      const v = r.view(r.fig((x) => x.department === d.value));
      return { department: d.value, label: d.label, utilization: v.utilization, level: v.level };
    })
    .filter((d) => r.fig((x) => x.department === d.department).budget > 0)
    .sort((a, b) => b.utilization - a.utilization);
  const insights: string[] = [];
  if (t.budget) {
    insights.push(
      `Overall budget utilization is ${t.utilization.toFixed(1)}% (Actual: ${pct(t.actual, t.budget).toFixed(1)}%, Commitment: ${pct(t.commitment, t.budget).toFixed(1)}%).`,
    );
    const hi = deptBars[0];
    const lo = deptBars[deptBars.length - 1];
    if (hi) insights.push(`${hi.label} has the highest utilization (${hi.utilization.toFixed(1)}%).`);
    if (lo && lo !== hi)
      insights.push(`${lo.label} has the lowest utilization (${lo.utilization.toFixed(1)}%).`);
    const over = tbl.rows.filter((x) => x.level === 'OVER_BUDGET');
    if (over.length)
      insights.push(
        `Over budget: ${over.map((x) => `${x.label} (${x.utilization.toFixed(1)}%)`).join(', ')}.`,
      );
    insights.push(
      `Remaining budget for the period: ৳ ${t.remaining.toLocaleString('en-IN')} (${pct(t.remaining, t.budget).toFixed(1)}%).`,
    );
  }
  return {
    view,
    table: tbl,
    body: {
      filters: { ...r.filters, view },
      budget: r.budget,
      notApproved: r.notApproved,
      cards: {
        totalBudget: t.budget,
        actual: t.actual,
        actualPercent: pct(t.actual, t.budget),
        commitment: t.commitment,
        commitmentPercent: pct(t.commitment, t.budget),
        totalUtilization: used,
        totalUtilizationPercent: t.utilization,
        remaining: t.remaining,
        remainingPercent: pct(t.remaining, t.budget),
      },
      monthlyTrend: r.months.map((m) => {
        const f = r.fig(() => true, [m]);
        return {
          month: m.key,
          label: m.label,
          budget: f.budget,
          actual: f.actual,
          commitment: f.commitment,
          utilization: pct(r.used(f), f.budget),
        };
      }),
      ytd: {
        utilized: used,
        utilizedPercent: t.utilization,
        actual: { amount: t.actual, percent: pct(t.actual, t.budget) },
        commitment: { amount: t.commitment, percent: pct(t.commitment, t.budget) },
        remaining: { amount: t.remaining, percent: pct(t.remaining, t.budget) },
      },
      summary: [cat('OPEX'), cat('CAPEX'), { category: 'TOTAL', ...t }],
      table: tbl,
      departmentUtilization: deptBars,
      insights,
      note: 'Actual = approved expenses in Expense Entry. Commitment = approved but not yet paid (purchase orders, work orders).',
    },
  };
}

budgetVsActualRouter.get('/budget-vs-actual', async (req, res) => {
  res.json((await build(req.query)).body);
});

budgetVsActualRouter.get('/budget-vs-actual/export', async (req, res) => {
  const format = exportFormat(req.query.format);
  const { view, table: t, body } = await build(req.query);
  await sendExport(res, format, {
    fileName: `budget-vs-actual-${body.filters.financialYear}`,
    sheet: view === 'HEAD' ? 'By Budget Head' : 'By Department',
    rows: [...t.rows, { ...t.total, sl: '' }] as Record<string, unknown>[],
    columns: [
      { header: '#', value: (x) => x.sl, width: 5 },
      { header: view === 'HEAD' ? 'Budget Head' : 'Department', value: (x) => x.label, width: 30 },
      { header: 'Budget OPEX (৳)', value: (x) => x.opexBudget, width: 16, numFmt: '#,##0' },
      { header: 'Budget CAPEX (৳)', value: (x) => x.capexBudget, width: 16, numFmt: '#,##0' },
      { header: 'Budget Total (৳)', value: (x) => x.totalBudget, width: 16, numFmt: '#,##0' },
      { header: 'Actual Expense (৳)', value: (x) => x.actual, width: 16, numFmt: '#,##0' },
      { header: 'Commitment (৳)', value: (x) => x.commitment, width: 16, numFmt: '#,##0' },
      { header: 'Utilization %', value: (x) => x.utilization, width: 12, numFmt: '0.0' },
      { header: 'Remaining (৳)', value: (x) => x.remaining, width: 16, numFmt: '#,##0' },
    ],
  });
});

docsPaths['/budget/budget-vs-actual'] = {
  get: {
    tags: ['Budget'],
    summary: 'Budget vs Actual: report filters + view=DEPARTMENT|HEAD (period default year to date)',
    responses: { '200': { description: 'report' } },
  },
};
docsPaths['/budget/budget-vs-actual/export'] = {
  get: {
    tags: ['Budget'],
    summary: 'Budget vs Actual table as xlsx (default) or csv',
    responses: { '200': { description: 'file' } },
  },
};
