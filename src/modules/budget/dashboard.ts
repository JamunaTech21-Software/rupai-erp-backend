import { Router } from 'express';

import { docsPaths } from '../../docs/openapi.js';
import { db } from '../../lib/db.js';
import { round2 } from './budgets.js';
import { LEVEL_LABELS, loadReport, pct, sum } from './reportCore.js';

/**
 * RP1-267 B.11 Budget Dashboard (`/budget-dashboard`, `images/1.jpeg`): `GET /budget/dashboard?estate=&department=
 * &division=&category=&financialYear=&from=&to=`. Read only. Cards, Budget vs Actual monthly, Budget by Department,
 * Top 5 heads by utilization (level from the Settings thresholds), Utilization Trend (to-date: used / budget of the
 * months so far), Alerts (heads at Warning or above; pending revisions and transfers with their current level),
 * Budget Summary OPEX / CAPEX / Total.
 */
export const budgetDashboardRouter = Router();

budgetDashboardRouter.get('/dashboard', async (req, res) => {
  const r = await loadReport(req.query);
  const total = r.view(r.fig(() => true));
  const heads = r.heads.map((h) => ({
    head: h,
    headLabel: r.headLabel(h),
    ...r.view(r.fig((x) => x.head === h)),
  }));
  const departments = r.departments.map((d) => ({
    department: d.value,
    label: d.label,
    amount: r.fig((x) => x.department === d.value).budget,
  }));
  const deptTotal = sum(departments.map((d) => d.amount));
  let cumBudget = 0;
  let cumUsed = 0;
  const trend = r.months.map((m) => {
    const f = r.fig(() => true, [m]);
    cumBudget += f.budget;
    cumUsed += r.used(f);
    return {
      month: m.key,
      label: m.label,
      budget: f.budget,
      actual: f.actual,
      commitment: f.commitment,
      utilization: pct(round2(cumUsed), round2(cumBudget)),
    };
  });

  const alerts: { severity: string; message: string; link: string | null }[] = [];
  for (const h of [...heads]
    .filter((x) => x.budget && ['OVER_BUDGET', 'CRITICAL', 'WARNING'].includes(x.level))
    .sort((a, b) => b.utilization - a.utilization)) {
    const sev = h.level === 'OVER_BUDGET' ? 'danger' : h.level === 'CRITICAL' ? 'warning' : 'caution';
    alerts.push({
      severity: sev,
      message:
        h.level === 'OVER_BUDGET'
          ? `${h.headLabel} budget is over-utilized (${h.utilization.toFixed(1)}%).`
          : `${h.headLabel} budget utilization reached ${h.utilization.toFixed(1)}%.`,
      link: '/budget-utilization',
    });
  }
  for (const h of heads.filter((x) => !x.budget && x.actual + x.commitment > 0))
    alerts.push({
      severity: 'danger',
      message: `${h.headLabel} has spending but no budget.`,
      link: '/budget-utilization',
    });
  const pendingWhere = {
    estate: r.estate.id,
    financialYear: r.fy,
    status: 'PENDING',
    deletedAt: null,
    ...(r.filters.department ? { department: r.filters.department } : {}),
  };
  const [revisions, transfers] = await Promise.all([
    db.budgetRevision.findMany({ where: pendingWhere, select: { workflowLevels: true, currentStep: true } }),
    db.budgetTransfer.findMany({ where: pendingWhere, select: { workflowLevels: true, currentStep: true } }),
  ]);
  const levelName = (l: { workflowLevels: unknown; currentStep: number | null }) =>
    Array.isArray(l.workflowLevels) && l.currentStep !== null
      ? ((l.workflowLevels as { name: string }[])[l.currentStep]?.name ?? null)
      : null;
  if (revisions.length)
    alerts.push({
      severity: 'caution',
      message: `${revisions.length} budget revision request${revisions.length > 1 ? 's are' : ' is'} pending approval.`,
      link: '/budget-approval',
    });
  if (transfers.length) {
    const names = [...new Set(transfers.map(levelName).filter(Boolean))];
    alerts.push({
      severity: 'info',
      message: `${transfers.length} budget transfer request${transfers.length > 1 ? 's are' : ' is'} ${names.length === 1 ? `waiting for ${names[0]}` : 'pending approval'}.`,
      link: '/budget-approval',
    });
  }
  if (r.notApproved)
    alerts.unshift({
      severity: 'info',
      message: `${r.notApproved.budgetCode} is ${r.notApproved.statusLabel}: the dashboard shows an Approved budget only.`,
      link: '/budget-annual-planning',
    });

  const cat = (c: string, label: string) => ({
    category: c,
    label,
    ...r.view(r.fig((x) => x.category === c)),
  });
  res.json({
    filters: r.filters,
    budget: r.budget,
    notApproved: r.notApproved,
    cards: {
      approvedBudget: total.budget,
      actual: total.actual,
      committed: total.commitment,
      remaining: total.remaining,
      utilization: total.utilization,
    },
    budgetVsActualMonthly: trend.map((t) => ({
      month: t.month,
      label: t.label,
      budget: t.budget,
      actual: t.actual,
    })),
    budgetByDepartment: departments
      .filter((d) => d.amount > 0)
      .map((d) => ({ ...d, percent: pct(d.amount, deptTotal) })),
    budgetByDepartmentTotal: deptTotal,
    topHeads: [...heads]
      .filter((h) => h.budget > 0)
      .sort((a, b) => b.utilization - a.utilization)
      .slice(0, 5)
      .map((h, i) => ({ sl: i + 1, ...h, levelLabel: LEVEL_LABELS[h.level] })),
    utilizationTrend: trend.map((t) => ({ month: t.month, label: t.label, utilization: t.utilization })),
    alerts,
    budgetSummary: [
      cat('OPEX', 'OPEX (Operational)'),
      cat('CAPEX', 'CAPEX (Capital)'),
      { category: 'TOTAL', label: 'Total', ...total },
    ],
    thresholds: {
      warning: r.settings.warningThreshold,
      critical: r.settings.criticalThreshold,
      overBudget: r.settings.overBudgetThreshold,
    },
  });
});

docsPaths['/budget/dashboard'] = {
  get: {
    tags: ['Budget'],
    summary:
      'Budget Dashboard: ?estate=&financialYear=&department=&division=&category=ALL|OPEX|CAPEX&from=YYYY-MM&to=YYYY-MM',
    responses: { '200': { description: 'dashboard' }, '400': { description: 'fields' } },
  },
};
