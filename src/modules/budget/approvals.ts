import { Router } from 'express';

import { docsPaths } from '../../docs/openapi.js';
import { db } from '../../lib/db.js';
import { AppError, notFound } from '../../lib/errors.js';
import { currentUserId } from '../../lib/resource.js';
import { describe } from '../files/service.js';
import { round2 } from './budgets.js';
import { headBook } from './headBook.js';
import { BUDGET_DEPARTMENTS, CATEGORY_LABELS, labelIn } from './heads.js';
import { defaultYearFor, fyLabel } from './settings.js';
import { todayDhaka } from '../weather/entries.js';
import { approveDoc, statusLabel, workflowView } from './workflow.js';

/**
 * RP1-264 B.10 Budget Approval (`/budget-approval`, `images/6.jpeg`): `/budget-approvals`, one queue of the budget
 * documents that were submitted (annual and department budgets, revisions, transfers, monthly allocations). Tabs
 * Pending / Approved / Rejected / All with counts, filters, Request Summary by Type and Monthly Approval Trend for
 * the financial year, Request Details of one document, bulk approve. Approve / Reject / Return / Request Info of
 * one document are the budget workflow endpoints (`/budget-workflow/:docType/:id/...`).
 */
const VALIDATION = 'Please correct the highlighted fields.';
const REQUEST_TYPES = [
  { value: 'BUDGET', label: 'Budget' },
  { value: 'REVISION', label: 'Revision' },
  { value: 'TRANSFER', label: 'Transfer' },
  { value: 'ALLOCATION', label: 'Monthly Allocation' },
];
const TABS = [
  { value: 'PENDING', label: 'Pending Approval' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'ALL', label: 'All Requests' },
];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const typeOf: Record<string, string> = {
  ANNUAL_BUDGET: 'BUDGET',
  DEPARTMENT_BUDGET: 'BUDGET',
  REVISION: 'REVISION',
  TRANSFER: 'TRANSFER',
  ALLOCATION: 'ALLOCATION',
};
const numbered = <T extends object>(l: T[]) => l.map((o, i) => ({ id: i + 1, ...o }));
const sum = (l: number[]) => round2(l.reduce((s, v) => s + v, 0));
const iso = (d: Date | null) => (d ? d.toISOString() : null);

interface Item {
  docType: string;
  requestType: string;
  requestTypeLabel: string;
  id: string;
  code: string;
  title: string;
  estate: string;
  financialYear: string;
  department: string | null;
  departments: string[];
  amount: number;
  status: string;
  submittedAt: Date | null;
  decidedAt: Date | null;
  createdBy: string;
  attachments: string[];
}

const submitted = { status: { not: 'DRAFT' }, submittedAt: { not: null }, deletedAt: null } as const;

/** Every submitted budget document of the estate / year (filters on top). */
async function items(where: { estate?: string; financialYear?: string }) {
  const base = {
    ...submitted,
    ...(where.estate ? { estate: where.estate } : {}),
    ...(where.financialYear ? { financialYear: where.financialYear } : {}),
  };
  const [budgets, depts, revisions, transfers, allocations] = await Promise.all([
    db.budget.findMany({
      where: base,
      include: { lines: { select: { department: true, annualAmount: true } } },
    }),
    db.departmentBudget.findMany({ where: base, include: { lines: { select: { annualAmount: true } } } }),
    db.budgetRevision.findMany({ where: base, include: { lines: { select: { revisionAmount: true } } } }),
    db.budgetTransfer.findMany({ where: base, include: { lines: { select: { amount: true } } } }),
    db.budgetAllocation.findMany({
      where: base,
      include: {
        lines: { select: { monthAmounts: true } },
        budgetRef: { select: { budgetName: true, lines: { select: { department: true } } } },
      },
    }),
  ]);
  const t = (docType: string) => ({
    docType,
    requestType: typeOf[docType] as string,
    requestTypeLabel: REQUEST_TYPES.find((x) => x.value === typeOf[docType])?.label as string,
  });
  const common = (r: {
    id: string;
    estate: string;
    financialYear: string;
    status: string;
    submittedAt: Date | null;
    decidedAt: Date | null;
    createdBy: string;
  }) => ({
    id: r.id,
    estate: r.estate,
    financialYear: r.financialYear,
    status: r.status,
    submittedAt: r.submittedAt,
    decidedAt: r.decidedAt,
    createdBy: r.createdBy,
  });
  const files = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const out: Item[] = [
    ...budgets.map((b) => {
      const ds = [...new Set(b.lines.map((l) => l.department))];
      return {
        ...t('ANNUAL_BUDGET'),
        ...common(b),
        code: b.budgetCode,
        title: b.budgetName,
        department: ds.length === 1 ? (ds[0] as string) : null,
        departments: ds,
        amount: sum(b.lines.map((l) => Number(l.annualAmount))),
        attachments: files(b.attachments),
      };
    }),
    ...depts.map((b) => ({
      ...t('DEPARTMENT_BUDGET'),
      ...common(b),
      code: b.code,
      title: b.budgetName,
      department: b.department,
      departments: [b.department],
      amount: sum(b.lines.map((l) => Number(l.annualAmount))),
      attachments: files(b.attachments),
    })),
    ...revisions.map((r) => ({
      ...t('REVISION'),
      ...common(r),
      code: r.code,
      title: r.title,
      department: r.department,
      departments: [r.department],
      amount: sum(r.lines.map((l) => Number(l.revisionAmount))),
      attachments: files(r.attachments),
    })),
    ...transfers.map((r) => ({
      ...t('TRANSFER'),
      ...common(r),
      code: r.code,
      title: r.title,
      department: r.department,
      departments: [r.department],
      amount: sum(r.lines.map((l) => Number(l.amount))),
      attachments: files(r.attachments),
    })),
    ...allocations.map((r) => {
      const ds = [...new Set(r.budgetRef.lines.map((l) => l.department))];
      return {
        ...t('ALLOCATION'),
        ...common(r),
        code: r.code,
        title: `Monthly Allocation – ${r.budgetRef.budgetName}`,
        department: null,
        departments: ds,
        amount: sum(r.lines.flatMap((l) => (l.monthAmounts as number[]).map(Number))),
        attachments: [],
      };
    }),
  ];
  return out;
}

function readQuery(q: Record<string, unknown>) {
  const s = (k: string) => (typeof q[k] === 'string' ? q[k].trim() : '');
  const fields: Record<string, string> = {};
  const tab = (s('tab') || 'PENDING').toUpperCase();
  if (!TABS.some((x) => x.value === tab)) fields.tab = 'Select a value from the list.';
  const type = s('type').toUpperCase() === 'ALL' ? '' : s('type').toUpperCase();
  if (type && !REQUEST_TYPES.some((x) => x.value === type)) fields.type = 'Select a value from the list.';
  const department = s('department') === 'ALL' ? '' : s('department');
  if (department && !BUDGET_DEPARTMENTS.some((d) => d.value === department))
    fields.department = 'Select a value from the list.';
  const financialYear = s('financialYear');
  if (financialYear && !/^\d{4}-\d{4}$/.test(financialYear))
    fields.financialYear = 'Select a financial year from the list.';
  if (Object.keys(fields).length) throw new AppError('VALIDATION', VALIDATION, fields);
  const page = Math.max(1, Number(s('page')) || 1);
  const perPage = Math.min(100, Math.max(1, Number(s('perPage')) || 10));
  return {
    tab,
    type,
    department,
    financialYear,
    estate: s('estate'),
    search: s('search').toLowerCase(),
    page,
    perPage,
  };
}

export const budgetApprovalsRouter = Router();

budgetApprovalsRouter.get('/filter-options', async (req, res) => {
  const s = { defaultFinancialYear: await defaultYearFor(req.query.estate) };
  res.json({
    tabs: numbered(TABS),
    requestTypes: numbered(REQUEST_TYPES),
    departments: numbered(BUDGET_DEPARTMENTS),
    defaultFinancialYear: s.defaultFinancialYear,
  });
});

/** The page: `?tab=&type=&estate=&department=&financialYear=&search=&page=&perPage=`. */
budgetApprovalsRouter.get('/', async (req, res) => {
  const q = readQuery(req.query);
  const fy = q.financialYear || (await defaultYearFor(q.estate));
  const all = (await items({ estate: q.estate || undefined, financialYear: fy })).filter(
    (i) => (!q.type || i.requestType === q.type) && (!q.department || i.departments.includes(q.department)),
  );
  const inTab = (i: Item, tab: string) => tab === 'ALL' || i.status === tab;
  const counts = {
    pending: all.filter((i) => i.status === 'PENDING').length,
    approved: all.filter((i) => i.status === 'APPROVED').length,
    rejected: all.filter((i) => i.status === 'REJECTED').length,
    returned: all.filter((i) => i.status === 'RETURNED').length,
    all: all.length,
  };
  const rows = all
    .filter((i) => inTab(i, q.tab) && (!q.search || `${i.code} ${i.title}`.toLowerCase().includes(q.search)))
    .sort(
      (a, b) =>
        (b.submittedAt?.getTime() ?? 0) - (a.submittedAt?.getTime() ?? 0) || a.code.localeCompare(b.code),
    );
  const pageRows = rows.slice((q.page - 1) * q.perPage, q.page * q.perPage);
  const users = new Map(
    (
      await db.user.findMany({
        where: { id: { in: [...new Set(pageRows.map((r) => r.createdBy))] } },
        select: { id: true, name: true },
      })
    ).map((u) => [u.id, u.name]),
  );
  const estates = new Map(
    (
      await db.estate.findMany({
        where: { id: { in: [...new Set(pageRows.map((r) => r.estate))] } },
        select: { id: true, estateName: true },
      })
    ).map((e) => [e.id, e.estateName]),
  );
  const lastActions = await db.budgetWorkflowLog.findMany({
    where: { docId: { in: pageRows.map((r) => r.id) } },
    orderBy: { createdAt: 'desc' },
    select: { docId: true, action: true },
  });
  const last = new Map<string, string>();
  for (const l of lastActions) if (!last.has(l.docId)) last.set(l.docId, l.action);
  // Monthly Approval Trend (RP1-279): the 12 calendar months (Dhaka) ending with the later of today and the latest
  // request date, not the financial year's months: budgets are mostly approved before their year starts. A request
  // dated before the first month counts in the first month, so the chart always adds up to `counts`.
  const mk = (d: Date | null) => (d ? new Date(d.getTime() + 6 * 3600 * 1000).toISOString().slice(0, 7) : '');
  const dateOf = (i: Item) => mk(i.status === 'PENDING' ? i.submittedAt : (i.decidedAt ?? i.submittedAt));
  const end = [todayDhaka().slice(0, 7), ...all.map(dateOf)].reduce((a, b) => (b > a ? b : a));
  const monthKeys = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(Number(end.slice(0, 4)), Number(end.slice(5, 7)) - 12 + i, 1));
    const key = d.toISOString().slice(0, 7);
    return { key, year: d.getUTCFullYear(), label: `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` };
  });
  const first = (monthKeys[0] as { key: string }).key;
  const monthOf = (i: Item) => {
    const m = dateOf(i);
    return !m || m < first ? first : m;
  };
  res.json({
    financialYear: fy,
    financialYearLabel: fyLabel(fy),
    tab: q.tab,
    cards: {
      pendingApproval: counts.pending,
      approvedThisFy: counts.approved,
      rejectedThisFy: counts.rejected,
      totalRequests: counts.all,
    },
    counts,
    data: pageRows.map((r, i) => ({
      sl: (q.page - 1) * q.perPage + i + 1,
      docType: r.docType,
      id: r.id,
      requestType: r.requestType,
      requestTypeLabel: r.requestTypeLabel,
      code: r.code,
      title: r.title,
      estate: r.estate,
      estateName: estates.get(r.estate) ?? null,
      department: r.department,
      departmentLabel: r.department
        ? labelIn(BUDGET_DEPARTMENTS, r.department)
        : r.departments.length > 1
          ? 'All Departments'
          : null,
      amount: r.amount,
      requestedBy: r.createdBy,
      requestedByName: users.get(r.createdBy) ?? null,
      requestDate: iso(r.submittedAt),
      status: r.status,
      statusLabel: statusLabel(r.status),
      infoRequested: r.status === 'PENDING' && last.get(r.id) === 'INFO_REQUESTED',
      canAct: r.status === 'PENDING',
    })),
    meta: {
      page: q.page,
      perPage: q.perPage,
      total: rows.length,
      totalPages: Math.max(1, Math.ceil(rows.length / q.perPage)),
    },
    summaryByType: REQUEST_TYPES.map((t) => {
      const n = all.filter((i) => i.requestType === t.value).length;
      return {
        type: t.value,
        label: t.label,
        count: n,
        percent: all.length ? round2((n / all.length) * 100) : 0,
      };
    }),
    monthlyTrend: monthKeys.map((m) => ({
      month: m.key,
      year: m.year,
      label: m.label,
      approved: all.filter((i) => i.status === 'APPROVED' && monthOf(i) === m.key).length,
      rejected: all.filter((i) => i.status === 'REJECTED' && monthOf(i) === m.key).length,
      pending: all.filter((i) => i.status === 'PENDING' && monthOf(i) === m.key).length,
    })),
    monthlyTrendRange: {
      from: first,
      to: end,
      label: `${(monthKeys[0] as { label: string }).label} – ${(monthKeys[11] as { label: string }).label}`,
    },
  });
});

/** Request Details of one document: the type's own fields, justification, attachments and the workflow card. */
budgetApprovalsRouter.get('/:docType/:id', async (req, res) => {
  const { docType, id } = req.params;
  if (!typeOf[docType]) throw notFound('Document type');
  const files = async (v: unknown) => {
    const ids = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    return ids.length
      ? (
          await db.storedFile.findMany({
            where: { id: { in: ids } },
            select: { id: true, name: true, size: true, type: true },
          })
        ).map(describe)
      : [];
  };
  const people = async (ids: string[]) =>
    new Map(
      (await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((u) => [
        u.id,
        u.name,
      ]),
    );
  const estateName = async (eid: string) =>
    (await db.estate.findUnique({ where: { id: eid }, select: { estateName: true } }))?.estateName ?? null;
  let details: Record<string, unknown>;
  let row: Record<string, unknown> & {
    id: string;
    status: string;
    workflowLevels: unknown;
    currentStep: number | null;
    createdBy: string;
    createdAt: Date;
  };
  if (docType === 'ANNUAL_BUDGET') {
    const b = await db.budget.findFirst({ where: { id, deletedAt: null }, include: { lines: true } });
    if (!b) throw notFound('Budget');
    row = b;
    const total = sum(b.lines.map((l) => Number(l.annualAmount)));
    details = {
      requestCode: b.budgetCode,
      title: b.budgetName,
      estateName: await estateName(b.estate),
      financialYearLabel: fyLabel(b.financialYear),
      budgetCategory: b.category,
      amount: total,
      opex: sum(b.lines.filter((l) => l.category === 'OPEX').map((l) => Number(l.annualAmount))),
      capex: sum(b.lines.filter((l) => l.category === 'CAPEX').map((l) => Number(l.annualAmount))),
      departments: [...new Set(b.lines.map((l) => labelIn(BUDGET_DEPARTMENTS, l.department)))],
      totalBudgetHeads: new Set(b.lines.map((l) => l.head)).size,
      justification: b.remarks,
      attachments: await files(b.attachments),
    };
  } else if (docType === 'DEPARTMENT_BUDGET') {
    const b = await db.departmentBudget.findFirst({
      where: { id, deletedAt: null },
      include: { lines: true, budgetRef: { select: { budgetCode: true } } },
    });
    if (!b) throw notFound('Department budget');
    row = b;
    details = {
      requestCode: b.code,
      title: b.budgetName,
      annualBudgetCode: b.budgetRef.budgetCode,
      estateName: await estateName(b.estate),
      financialYearLabel: fyLabel(b.financialYear),
      department: b.department,
      departmentLabel: labelIn(BUDGET_DEPARTMENTS, b.department),
      budgetCategory: b.category,
      budgetCategoryLabel: CATEGORY_LABELS[b.category] ?? b.category,
      amount: sum(b.lines.map((l) => Number(l.annualAmount))),
      totalLines: b.lines.length,
      reference: b.reference,
      justification: b.justification,
      attachments: await files(b.attachments),
    };
  } else if (docType === 'REVISION') {
    const r = await db.budgetRevision.findFirst({
      where: { id, deletedAt: null },
      include: {
        lines: true,
        budgetRef: {
          select: {
            budgetCode: true,
            lines: { select: { department: true, head: true, annualAmount: true } },
          },
        },
      },
    });
    if (!r) throw notFound('Budget revision');
    row = r;
    const book = await headBook(r.estate, r.financialYear);
    const change = sum(r.lines.map((l) => Number(l.revisionAmount)));
    const heads = new Set(r.lines.map((l) => l.head));
    const current = sum(
      r.budgetRef.lines
        .filter((l) => l.department === r.department && heads.has(l.head))
        .map((l) => Number(l.annualAmount)),
    );
    const original =
      r.status === 'APPROVED' ? sum(r.lines.map((l) => Number(l.originalAmount ?? 0))) : current;
    details = {
      requestCode: r.code,
      title: r.title,
      revisionNo: r.revisionNo,
      originalBudgetCode: r.budgetRef.budgetCode,
      estateName: await estateName(r.estate),
      financialYearLabel: fyLabel(r.financialYear),
      department: r.department,
      departmentLabel: labelIn(BUDGET_DEPARTMENTS, r.department),
      budgetCategory: r.category,
      budgetCategoryLabel: CATEGORY_LABELS[r.category] ?? r.category,
      revisionType: r.revisionType,
      revisionTypeLabel:
        { INCREASE: 'Increase', DECREASE: 'Decrease', REALLOCATION: 'Reallocation' }[r.revisionType] ??
        r.revisionType,
      revisionAmount: change,
      originalBudget: original,
      revisedBudget: round2(original + change),
      changePercent: original ? round2((change / original) * 100) : 0,
      lines: r.lines
        .sort((a, b) => a.position - b.position)
        .map((l) => ({
          head: l.head,
          headLabel: book.label(l.head),
          revisionAmount: Number(l.revisionAmount),
          remarks: l.remarks,
        })),
      justification: r.justification,
      remarks: r.remarks,
      attachments: await files(r.attachments),
    };
  } else if (docType === 'TRANSFER') {
    const r = await db.budgetTransfer.findFirst({ where: { id, deletedAt: null }, include: { lines: true } });
    if (!r) throw notFound('Budget transfer');
    row = r;
    const book = await headBook(r.estate, r.financialYear);
    details = {
      requestCode: r.code,
      title: r.title,
      estateName: await estateName(r.estate),
      financialYearLabel: fyLabel(r.financialYear),
      department: r.department,
      departmentLabel: labelIn(BUDGET_DEPARTMENTS, r.department),
      transferTypeLabel: 'Within Department',
      amount: sum(r.lines.map((l) => Number(l.amount))),
      lines: r.lines
        .sort((a, b) => a.position - b.position)
        .map((l) => ({
          fromHeadLabel: book.label(l.fromHead),
          toHeadLabel: book.label(l.toHead),
          amount: Number(l.amount),
          remarks: l.remarks,
        })),
      justification: r.justification,
      remarks: r.remarks,
      attachments: await files(r.attachments),
    };
  } else {
    const r = await db.budgetAllocation.findFirst({
      where: { id, deletedAt: null },
      include: {
        lines: true,
        budgetRef: {
          select: { budgetCode: true, budgetName: true, lines: { select: { annualAmount: true } } },
        },
      },
    });
    if (!r) throw notFound('Monthly allocation');
    row = r;
    const allocated = sum(r.lines.flatMap((l) => (l.monthAmounts as number[]).map(Number)));
    const annual = sum(r.budgetRef.lines.map((l) => Number(l.annualAmount)));
    details = {
      requestCode: r.code,
      title: `Monthly Allocation – ${r.budgetRef.budgetName}`,
      budgetCode: r.budgetRef.budgetCode,
      estateName: await estateName(r.estate),
      financialYearLabel: fyLabel(r.financialYear),
      allocationMethod: r.allocationMethod,
      annualBudget: annual,
      allocated,
      allocationStatus: annual ? round2((allocated / annual) * 100) : 0,
      justification: r.notes,
      attachments: [],
    };
  }
  const names = await people([row.createdBy]);
  res.json({
    docType,
    id: row.id,
    requestType: typeOf[docType],
    requestTypeLabel: REQUEST_TYPES.find((t) => t.value === typeOf[docType])?.label,
    status: row.status,
    statusLabel: statusLabel(row.status),
    requestDate: row.submittedAt instanceof Date ? row.submittedAt.toISOString() : null,
    requestedBy: row.createdBy,
    requestedByName: names.get(row.createdBy) ?? null,
    canAct: row.status === 'PENDING',
    ...details,
    workflow: await workflowView(docType, row as never),
  });
});

/** Approve for the ticked rows: `{ items: [{ docType, id }], comment? }`; each one on its own (one may fail). */
budgetApprovalsRouter.post('/bulk-approve', async (req, res) => {
  const body = (req.body ?? {}) as { items?: unknown; comment?: unknown };
  const list = Array.isArray(body.items) ? (body.items as { docType?: unknown; id?: unknown }[]) : [];
  if (!list.length) throw new AppError('VALIDATION', VALIDATION, { items: 'Tick at least one request.' });
  if (list.length > 50)
    throw new AppError('VALIDATION', VALIDATION, { items: 'At most 50 requests at once.' });
  const userId = currentUserId(req);
  const results = [];
  for (const it of list) {
    const docType = typeof it.docType === 'string' ? it.docType : '';
    const id = typeof it.id === 'string' ? it.id : '';
    try {
      if (!typeOf[docType]) throw notFound('Document type');
      const w = await approveDoc(docType, id, body.comment, userId);
      results.push({
        docType,
        id,
        ok: true,
        code: w.code,
        status: w.status,
        statusLabel: w.statusLabel,
        currentLevel: w.currentLevel,
      });
    } catch (e) {
      results.push({
        docType,
        id,
        ok: false,
        error: e instanceof AppError ? e.message : 'Could not approve.',
      });
    }
  }
  res.json({
    approved: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
  });
});

const doc = (summary: string, method: 'get' | 'post' = 'get') => ({
  [method]: { tags: ['Budget'], summary, responses: { '200': { description: 'ok' } } },
});
docsPaths['/budget-approvals'] = doc(
  'Budget Approval page: ?tab=PENDING|APPROVED|REJECTED|ALL&type=&estate=&department=&financialYear=&search=&page=&perPage=',
);
docsPaths['/budget-approvals/filter-options'] = doc('Budget Approval lists');
docsPaths['/budget-approvals/{docType}/{id}'] = doc('Request Details of one document');
docsPaths['/budget-approvals/bulk-approve'] = doc(
  'Approve the ticked requests: { items: [{ docType, id }], comment? }',
  'post',
);
