import { Router } from 'express';

import { docsPaths } from '../../docs/openapi.js';
import { AppError } from '../../lib/errors.js';
import { exportFormat, sendExport } from '../../lib/export.js';
import { LEVEL_LABELS, type Report, loadReport, pct, withYtd } from './reportCore.js';

/**
 * RP1-273 B.13 Budget Utilization (`/budget-utilization`, `images/4.jpeg`): `GET /budget/utilization?estate=
 * &financialYear=&department=&division=&category=&from=&to=&view=DEPARTMENT|HEAD` (+ `/export`). Read only, on the
 * shared report core; period default year to date. Cards, utilization trend, utilization donut, status counts
 * (Normal / Warning / Over Budget by the Settings thresholds), table with status, top budget heads, thresholds,
 * Key Insights and Alerts (This FY) with the date a department first passed a threshold.
 *
 * Status (Jira): NORMAL below the warning threshold, WARNING from the warning threshold up to the over-budget
 * threshold, OVER_BUDGET above it. `level` keeps the finer level (CRITICAL between critical and over budget).
 */
export const budgetUtilizationRouter = Router();

const STATUS_LABELS: Record<string, string> = {
  NORMAL: 'Normal',
  WARNING: 'Warning',
  OVER_BUDGET: 'Over Budget',
  NO_BUDGET: 'No Budget',
};
const statusOf = (level: string) =>
  level === 'OK' ? 'NORMAL' : level === 'WARNING' || level === 'CRITICAL' ? 'WARNING' : level;
const dhakaDate = (d: Date) => d.toISOString().slice(0, 10);

function row(r: Report, pick: (x: { department: string; head: string }) => boolean) {
  const v = r.view(r.fig(pick));
  const status = statusOf(v.level);
  return {
    budget: v.budget,
    actual: v.actual,
    commitment: v.commitment,
    utilization: v.utilization,
    remaining: v.remaining,
    level: v.level,
    levelLabel: LEVEL_LABELS[v.level],
    status,
    statusLabel: STATUS_LABELS[status],
  };
}

/**
 * First date a department's year-to-date utilization (used so far / budget of the months so far) reached the
 * threshold of its current level, walking its expenses in date order.
 */
function firstPassed(r: Report, department: string, threshold: number, over: boolean) {
  const exp = r.expenses
    .filter((e) => e.department === department && (e.type === 'ACTUAL' || r.settings.includeCommitment))
    .sort((a, b) => a.expenseDate.getTime() - b.expenseDate.getTime());
  let used = 0;
  for (const e of exp) {
    used += e.amount;
    const upTo = r.months.filter((m) => m.key <= e.month);
    const budget = r.fig((x) => x.department === department, upTo).budget;
    const u = pct(used, budget);
    if (budget && (over ? u > threshold : u >= threshold)) return dhakaDate(e.expenseDate);
  }
  return null;
}

async function build(query: Record<string, unknown>) {
  const view = (typeof query.view === 'string' && query.view ? query.view : 'DEPARTMENT').toUpperCase();
  if (!['DEPARTMENT', 'HEAD'].includes(view))
    throw new AppError('VALIDATION', 'Please correct the highlighted fields.', {
      view: 'Select a value from the list.',
    });
  const r = await loadReport(await withYtd(query));
  const s = r.settings;
  const t = r.view(r.fig(() => true));
  const used = r.used(r.fig(() => true));

  const depts = r.departments
    .map((d) => ({ key: d.value, label: d.label, ...row(r, (x) => x.department === d.value) }))
    .filter((d) => d.budget > 0 || d.actual > 0 || d.commitment > 0);
  const rows = (
    view === 'HEAD'
      ? r.heads.map((h) => ({ key: h, label: r.headLabel(h), ...row(r, (x) => x.head === h) }))
      : depts
  ).map((x, i) => ({ sl: i + 1, ...x }));

  const counted = depts.filter((d) => d.status !== 'NO_BUDGET');
  const count = (st: string) => counted.filter((d) => d.status === st).length;
  const statusCounts = [
    { status: 'NORMAL', label: `Normal (< ${s.warningThreshold}%)`, departments: count('NORMAL') },
    {
      status: 'WARNING',
      label: `Warning (${s.warningThreshold}% – ${s.overBudgetThreshold}%)`,
      departments: count('WARNING'),
    },
    {
      status: 'OVER_BUDGET',
      label: `Over Budget (> ${s.overBudgetThreshold}%)`,
      departments: count('OVER_BUDGET'),
    },
  ];

  const topHeads = r.departments
    .flatMap((d) =>
      r.heads.map((h) => ({
        head: h,
        headLabel: r.headLabel(h),
        department: d.value,
        departmentLabel: d.label,
        ...row(r, (x) => x.department === d.value && x.head === h),
      })),
    )
    .filter((x) => x.budget > 0)
    .sort((a, b) => b.utilization - a.utilization)
    .slice(0, 5)
    .map((x, i) => ({ sl: i + 1, ...x }));

  let cumUsed = 0;
  let cumBudget = 0;
  const trend = r.months.map((m) => {
    const f = r.fig(() => true, [m]);
    cumUsed += r.used(f);
    cumBudget += f.budget;
    return {
      month: m.key,
      label: m.label,
      budget: f.budget,
      actual: f.actual,
      commitment: f.commitment,
      utilization: pct(r.used(f), f.budget),
      cumulativeUtilization: pct(cumUsed, cumBudget),
    };
  });

  const thresholdOf = (level: string) =>
    level === 'OVER_BUDGET'
      ? { name: 'over budget', value: s.overBudgetThreshold }
      : level === 'CRITICAL'
        ? { name: 'critical', value: s.criticalThreshold }
        : { name: 'warning', value: s.warningThreshold };
  const alerts = depts
    .filter((d) => ['WARNING', 'CRITICAL', 'OVER_BUDGET'].includes(d.level))
    .sort((a, b) => b.utilization - a.utilization)
    .map((d) => {
      const th = thresholdOf(d.level);
      return {
        department: d.key,
        departmentLabel: d.label,
        level: d.level,
        levelLabel: LEVEL_LABELS[d.level],
        utilization: d.utilization,
        date: firstPassed(r, d.key, th.value, d.level === 'OVER_BUDGET'),
        message: `${d.label} utilization reached ${d.utilization.toFixed(1)}%`,
        detail: `Above ${th.name} threshold of ${th.value}%.`,
      };
    });

  const insights: string[] = [];
  if (t.budget) {
    insights.push(`Overall budget utilization is ${t.utilization.toFixed(1)}%.`);
    const hi = [...counted].sort((a, b) => b.utilization - a.utilization)[0];
    if (hi) insights.push(`${hi.label} has the highest utilization (${hi.utilization.toFixed(1)}%).`);
    const over = counted.filter((d) => d.status === 'OVER_BUDGET');
    insights.push(
      over.length
        ? `Over budget: ${over.map((d) => `${d.label} (${d.utilization.toFixed(1)}%)`).join(', ')}.`
        : 'No department is over budget.',
    );
    insights.push(
      `Remaining budget for the period: ৳ ${t.remaining.toLocaleString('en-IN')} (${pct(t.remaining, t.budget).toFixed(1)}%).`,
    );
  }

  const total = {
    label: 'Total',
    budget: t.budget,
    actual: t.actual,
    commitment: t.commitment,
    utilization: t.utilization,
    remaining: t.remaining,
  };
  return {
    view,
    rows,
    total,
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
        utilization: t.utilization,
        utilized: used,
        remaining: t.remaining,
        remainingPercent: pct(t.remaining, t.budget),
      },
      utilizationTrend: trend,
      byCategory: {
        utilization: t.utilization,
        actual: { amount: t.actual, percent: pct(t.actual, t.budget) },
        commitment: { amount: t.commitment, percent: pct(t.commitment, t.budget) },
        remaining: { amount: t.remaining, percent: pct(t.remaining, t.budget) },
        categories: ['OPEX', 'CAPEX'].map((c) => ({
          category: c,
          ...r.view(r.fig((x) => x.category === c)),
        })),
      },
      statusCounts,
      table: { rows, total },
      topHeads,
      thresholds: {
        warning: s.warningThreshold,
        critical: s.criticalThreshold,
        overBudget: s.overBudgetThreshold,
        includeCommitment: s.includeCommitment,
        basis: s.includeCommitment ? 'Actual + Commitment' : 'Actual',
      },
      insights,
      alerts,
    },
  };
}

budgetUtilizationRouter.get('/utilization', async (req, res) => {
  res.json((await build(req.query)).body);
});

budgetUtilizationRouter.get('/utilization/export', async (req, res) => {
  const format = exportFormat(req.query.format);
  const { view, rows, total, body } = await build(req.query);
  await sendExport(res, format, {
    fileName: `budget-utilization-${body.filters.financialYear}`,
    sheet: view === 'HEAD' ? 'By Budget Head' : 'By Department',
    rows: [...rows, { ...total, sl: '', statusLabel: '' }] as Record<string, unknown>[],
    columns: [
      { header: '#', value: (x) => x.sl, width: 5 },
      { header: view === 'HEAD' ? 'Budget Head' : 'Department', value: (x) => x.label, width: 30 },
      { header: 'Budget (৳)', value: (x) => x.budget, width: 16, numFmt: '#,##0' },
      { header: 'Actual (৳)', value: (x) => x.actual, width: 16, numFmt: '#,##0' },
      { header: 'Commitment (৳)', value: (x) => x.commitment, width: 16, numFmt: '#,##0' },
      { header: 'Utilization %', value: (x) => x.utilization, width: 12, numFmt: '0.0' },
      { header: 'Remaining (৳)', value: (x) => x.remaining, width: 16, numFmt: '#,##0' },
      { header: 'Status', value: (x) => x.statusLabel, width: 14 },
    ],
  });
});

docsPaths['/budget/utilization'] = {
  get: {
    tags: ['Budget'],
    summary: 'Budget Utilization: report filters + view=DEPARTMENT|HEAD (period default year to date)',
    responses: { '200': { description: 'report' } },
  },
};
docsPaths['/budget/utilization/export'] = {
  get: {
    tags: ['Budget'],
    summary: 'Budget Utilization table as xlsx (default) or csv',
    responses: { '200': { description: 'file' } },
  },
};
