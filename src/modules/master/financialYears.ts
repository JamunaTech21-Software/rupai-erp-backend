import { Router } from 'express';

import { docsPaths } from '../../docs/openapi.js';
import { type CustomWrite, defineCustomWrite, paren, runCustomWrite, show } from '../../lib/approval.js';
import { db } from '../../lib/db.js';
import { AppError, notFound } from '../../lib/errors.js';
import { optText, reqDate, text } from '../../lib/fields.js';
import { writeHistory } from '../../lib/history.js';
import { currentUserId, defineResource, optionsRouter } from '../../lib/resource.js';
import { toJson } from '../../lib/serialize.js';
import { z } from '../../lib/validation.js';

/**
 * RP1-286 Financial Year (Master Data; no design, decision 2026-12-03): `/financial-years`. `code` is the
 * YYYY-YYYY value budgets and expenses store (second year = first + 1, and the start date falls in the first
 * year); custom start and end dates (at most 24 months, no overlap); OPEN or CLOSED; exactly one current year.
 * Status and Current change only through Set Current / Close / Reopen. Setting the current year also moves Budget
 * Settings' default year and Year Start Month to it. Code and dates lock once a budget record uses the year; a
 * used or the current year cannot be deleted, the current year cannot be closed.
 */
const VALIDATION = 'Please correct the highlighted fields.';
const STATUSES = [
  { value: 'OPEN', label: 'Open' },
  { value: 'CLOSED', label: 'Closed' },
];
const statusLabel = (v: unknown) => STATUSES.find((s) => s.value === v)?.label ?? null;
const DAY_MS = 86_400_000;
const isoDay = (d: unknown) => (d instanceof Date ? d.toISOString().slice(0, 10) : null);

const schema = z.object({
  code: text(9).regex(/^\d{4}-\d{4}$/, 'Use the format YYYY-YYYY, e.g. 2026-2027.'),
  name: text(60),
  startDate: reqDate(),
  endDate: reqDate(),
  remarks: optText(500),
});

/** Budget records that use each code (deleted ones left out). */
async function usage(codes: string[]) {
  const where = { financialYear: { in: codes }, deletedAt: null };
  const by = { by: ['financialYear' as const], where, _count: { _all: true as const } };
  const [budgets, departmentBudgets, allocations, expenses, revisions, transfers] = await Promise.all([
    db.budget.groupBy(by),
    db.departmentBudget.groupBy(by),
    db.budgetAllocation.groupBy(by),
    db.budgetExpense.groupBy(by),
    db.budgetRevision.groupBy(by),
    db.budgetTransfer.groupBy(by),
  ]);
  const of = (rows: { financialYear: string; _count?: unknown }[], code: string) =>
    ((rows.find((r) => r.financialYear === code)?._count ?? {}) as { _all?: number })._all ?? 0;
  return new Map(
    codes.map((code) => {
      const u = {
        budgets: of(budgets, code),
        departmentBudgets: of(departmentBudgets, code),
        allocations: of(allocations, code),
        expenses: of(expenses, code),
        revisions: of(revisions, code),
        transfers: of(transfers, code),
      };
      return [code, { ...u, total: Object.values(u).reduce((s, n) => s + n, 0) }];
    }),
  );
}
const usedBy = async (code: string) => (await usage([code])).get(code)?.total ?? 0;

function durationOf(start: Date, end: Date) {
  const days = Math.round((end.getTime() - start.getTime()) / DAY_MS) + 1;
  // Whole months when the year runs from a 1st to the day before a 1st; otherwise rounded.
  const after = new Date(end.getTime() + DAY_MS);
  const whole =
    start.getUTCDate() === 1 && after.getUTCDate() === 1
      ? (after.getUTCFullYear() - start.getUTCFullYear()) * 12 + after.getUTCMonth() - start.getUTCMonth()
      : Math.round(days / 30.4375);
  return { durationDays: days, durationMonths: whole };
}

const view = (row: Record<string, unknown>) => ({
  statusLabel: statusLabel(row.status),
  ...(row.startDate instanceof Date && row.endDate instanceof Date
    ? durationOf(row.startDate, row.endDate)
    : {}),
});

export const financialYearsRouter = defineResource('/financial-years', {
  name: 'financialYear',
  label: 'Financial year',
  module: 'master',
  page: 'Financial Year',
  describe: (r) => show(r.code, paren(r.name)),
  model: 'financialYear',
  schema,
  search: ['code', 'name'],
  filters: ['status'],
  unique: ['code'],
  orderBy: [{ startDate: 'desc' }, { id: 'asc' }],
  check: async (values, id) => {
    const fields: Record<string, string> = {};
    const code = String(values.code);
    const start = values.startDate instanceof Date ? values.startDate : null;
    const end = values.endDate instanceof Date ? values.endDate : null;
    const first = Number(code.slice(0, 4));
    if (Number(code.slice(5)) !== first + 1)
      fields.code = 'The second year must follow the first, e.g. 2026-2027.';
    if (start && end) {
      if (end <= start) fields.endDate = 'End date must be after the start date.';
      else if (durationOf(start, end).durationDays > 731)
        fields.endDate = 'A financial year can be at most 24 months.';
      if (!fields.code && start.getUTCFullYear() !== first)
        fields.startDate = `A ${code} year must start in ${first}.`;
      if (!fields.endDate) {
        const clash = await db.financialYear.findFirst({
          where: {
            deletedAt: null,
            ...(id ? { NOT: { id } } : {}),
            startDate: { lte: end },
            endDate: { gte: start },
          },
          select: { code: true, startDate: true, endDate: true },
        });
        if (clash)
          fields.startDate = `These dates overlap ${clash.code} (${isoDay(clash.startDate)} to ${isoDay(clash.endDate)}).`;
      }
    }
    // The code is unique in the table, deleted rows included (the budget tables link to it).
    if (!fields.code) {
      const same = await db.financialYear.findFirst({
        where: { code, ...(id ? { NOT: { id } } : {}) },
        select: { deletedAt: true },
      });
      if (same)
        fields.code = same.deletedAt
          ? `${code} was deleted: restore it instead of adding it again.`
          : `${code} already exists.`;
    }
    if (id) {
      const before = await db.financialYear.findFirst({ where: { id, deletedAt: null } });
      if (before) {
        const changed = {
          code: before.code !== code,
          startDate: isoDay(before.startDate) !== isoDay(start),
          endDate: isoDay(before.endDate) !== isoDay(end),
        };
        if (Object.values(changed).some(Boolean)) {
          const used = await usedBy(before.code);
          if (used)
            for (const [k, v] of Object.entries(changed))
              if (v)
                fields[k] =
                  `${before.code} is used by ${used} budget record${used === 1 ? '' : 's'}: its code and dates cannot change.`;
        }
      }
    }
    return fields;
  },
  // A new year is Open; the first one becomes current.
  onCreate: async () => ({
    status: 'OPEN',
    isCurrent: !(await db.financialYear.count({ where: { deletedAt: null, isCurrent: true } })),
  }),
  extend: view,
  enrich: async (rows) => {
    const u = await usage(rows.map((r) => String(r.code)));
    return new Map(
      rows.map((r) => {
        const used = u.get(String(r.code));
        return [
          r.id,
          {
            usage: used,
            inUse: Boolean(used?.total),
            // What the page may offer (the server checks again).
            locked: Boolean(used?.total),
            canDelete: !used?.total && !r.isCurrent,
            canClose: r.status === 'OPEN' && !r.isCurrent,
            canReopen: r.status === 'CLOSED',
            canSetCurrent: r.status === 'OPEN' && !r.isCurrent,
          },
        ];
      }),
    );
  },
  summary: async (where) => {
    const rows = await db.financialYear.findMany({
      where,
      select: { code: true, name: true, status: true, isCurrent: true },
    });
    const current = await db.financialYear.findFirst({
      where: { deletedAt: null, isCurrent: true },
      select: { code: true, name: true, startDate: true, endDate: true },
    });
    return {
      totalYears: rows.length,
      openYears: rows.filter((r) => r.status === 'OPEN').length,
      closedYears: rows.filter((r) => r.status === 'CLOSED').length,
      currentYear: current
        ? { code: current.code, name: current.name, startDate: current.startDate, endDate: current.endDate }
        : null,
    };
  },
  export: {
    fileName: 'financial-years',
    sheet: 'Financial Years',
    columns: [
      { header: 'SL', value: (_row, i) => i + 1, width: 6 },
      { header: 'Code', value: (row) => row.code, width: 12 },
      { header: 'Name', value: (row) => row.name, width: 20 },
      { header: 'Start Date', value: (row) => row.startDate, width: 14 },
      { header: 'End Date', value: (row) => row.endDate, width: 14 },
      { header: 'Months', value: (row) => row.durationMonths, width: 10 },
      { header: 'Status', value: (row) => row.statusLabel, width: 10 },
      { header: 'Current', value: (row) => (row.isCurrent ? 'Yes' : ''), width: 10 },
      { header: 'Remarks', value: (row) => row.remarks, width: 30 },
    ],
  },
  deleteCheck: async (row) => {
    if (row.isCurrent)
      return 'The current financial year cannot be deleted. Set another year as current first.';
    const used = await usedBy(String(row.code));
    return used ? `${String(row.code)} is used by ${used} budget record${used === 1 ? '' : 's'}.` : undefined;
  },
});

// ---- Set Current / Close / Reopen: one approval each, like an edit -------------------------------------------

type Action = 'setCurrent' | 'close' | 'reopen';
const ACTION_TEXT: Record<Action, string> = {
  setCurrent: 'set as current year',
  close: 'close',
  reopen: 'reopen',
};

function actionWrite(action: Action): CustomWrite {
  return defineCustomWrite({
    key: `financialYear.${action}`,
    module: 'master',
    resource: 'financialYear',
    page: 'Financial Year',
    plan: async ({ params }) => {
      const row = await db.financialYear.findFirst({ where: { id: params.id, deletedAt: null } });
      if (!row) throw notFound('Financial year');
      const refuse = (message: string) => {
        throw new AppError('VALIDATION', message, { status: message });
      };
      if (action === 'setCurrent' && row.status === 'CLOSED')
        refuse(`${row.code} is Closed: reopen it before making it the current year.`);
      if (action === 'close' && row.isCurrent)
        refuse(`${row.code} is the current year: set another year as current before closing it.`);
      const unchanged =
        (action === 'setCurrent' && row.isCurrent) ||
        (action === 'close' && row.status === 'CLOSED') ||
        (action === 'reopen' && row.status === 'OPEN');
      const previous =
        action === 'setCurrent'
          ? await db.financialYear.findFirst({
              where: { deletedAt: null, isCurrent: true, NOT: { id: row.id } },
              select: { id: true, code: true, isCurrent: true, updatedAt: true },
            })
          : null;
      const oldData = toJson({
        code: row.code,
        status: row.status,
        isCurrent: row.isCurrent,
        updatedAt: row.updatedAt,
        previousCurrent: previous,
      });
      const newData =
        action === 'setCurrent'
          ? { isCurrent: true, previousCurrent: previous?.code ?? null }
          : { status: action === 'close' ? 'CLOSED' : 'OPEN' };
      return {
        recordId: row.id,
        summary: `${row.code} (${row.name}): ${ACTION_TEXT[action]}${previous ? ` (was ${previous.code})` : ''}`,
        oldData,
        newData,
        unchanged,
        run: async (tx, userId, approvalId) => {
          if (action === 'setCurrent') {
            if (previous) {
              await tx.financialYear.update({
                where: { id: previous.id },
                data: { isCurrent: false, updatedBy: userId },
              });
              await writeHistory(tx, {
                resource: 'financialYear',
                recordId: previous.id,
                action: 'update',
                oldData: { isCurrent: true },
                newData: { isCurrent: false, currentNow: row.code },
                userId,
                approvalId,
              });
            }
            await tx.financialYear.update({
              where: { id: row.id },
              data: { isCurrent: true, updatedBy: userId },
            });
            // Budget Settings follow the current year until they read it from here (RP1-287).
            await tx.budgetSettings.updateMany({
              data: {
                defaultFinancialYear: row.code,
                yearStartMonth: row.startDate.getUTCMonth() + 1,
                updatedBy: userId,
              },
            });
          } else
            await tx.financialYear.update({
              where: { id: row.id },
              data: { status: action === 'close' ? 'CLOSED' : 'OPEN', updatedBy: userId },
            });
          await writeHistory(tx, {
            resource: 'financialYear',
            recordId: row.id,
            action: 'update',
            oldData: { status: row.status, isCurrent: row.isCurrent },
            newData,
            userId,
            approvalId,
          });
        },
      };
    },
  });
}
const WRITES: Record<Action, CustomWrite> = {
  setCurrent: actionWrite('setCurrent'),
  close: actionWrite('close'),
  reopen: actionWrite('reopen'),
};

export const financialYearExtrasRouter = Router();

financialYearExtrasRouter.get('/filter-options', (_req, res) => {
  res.json({ statuses: STATUSES.map((s, i) => ({ id: i + 1, ...s })) });
});

/** The year whose start–end holds a date (Expense Entry); `financialYear: null` when none. */
financialYearExtrasRouter.get('/of-date', async (req, res) => {
  const date = typeof req.query.date === 'string' ? req.query.date.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)))
    throw new AppError('VALIDATION', VALIDATION, { date: 'Send a date as YYYY-MM-DD.' });
  const day = new Date(`${date}T00:00:00Z`);
  const row = await db.financialYear.findFirst({
    where: { deletedAt: null, startDate: { lte: day }, endDate: { gte: day } },
  });
  res.json({
    date,
    financialYear: row
      ? {
          id: row.id,
          code: row.code,
          name: row.name,
          startDate: isoDay(row.startDate),
          endDate: isoDay(row.endDate),
          status: row.status,
          statusLabel: statusLabel(row.status),
          isCurrent: row.isCurrent,
        }
      : null,
    message: row
      ? row.status === 'CLOSED'
        ? `${row.code} is Closed.`
        : null
      : `No financial year contains ${date}. Add it in Master Data → Financial Year.`,
  });
});

for (const [action, path] of [
  ['setCurrent', 'set-current'],
  ['close', 'close'],
  ['reopen', 'reopen'],
] as const)
  financialYearExtrasRouter.post(`/:id/${path}`, async (req, res) => {
    const { queued } = await runCustomWrite(
      WRITES[action],
      { params: { id: req.params.id }, body: {}, action: 'update' },
      currentUserId(req),
    );
    if (queued) return void res.status(202).json(queued);
    res.json(await db.financialYear.findUnique({ where: { id: req.params.id } }));
  });

/** Dropdowns: value = code (what budgets store). `?status=OPEN` for forms; all years for filters. */
optionsRouter.get('/financial-years', async (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
  const rows = await db.financialYear.findMany({
    where: { deletedAt: null, ...(status && status !== 'ALL' ? { status } : {}) },
    orderBy: { startDate: 'desc' },
  });
  res.json(
    rows.map((r, i) => ({
      id: i + 1,
      value: r.code,
      label: r.name,
      code: r.code,
      startDate: isoDay(r.startDate),
      endDate: isoDay(r.endDate),
      status: r.status,
      statusLabel: statusLabel(r.status),
      isCurrent: r.isCurrent,
    })),
  );
});

const doc = (summary: string, method: 'get' | 'post' = 'get') => ({
  [method]: { tags: ['Financial Year'], summary, responses: { '200': { description: 'ok' } } },
});
docsPaths['/financial-years/filter-options'] = doc('Statuses for the filter');
docsPaths['/financial-years/of-date'] = doc(
  '?date=YYYY-MM-DD → the financial year holding it (null when none)',
);
docsPaths['/financial-years/{id}/set-current'] = doc(
  'Make the year current (Budget Settings follow); 202 when queued',
  'post',
);
docsPaths['/financial-years/{id}/close'] = doc(
  'Close the year (not the current one); 202 when queued',
  'post',
);
docsPaths['/financial-years/{id}/reopen'] = doc('Reopen a closed year; 202 when queued', 'post');
docsPaths['/options/financial-years'] = doc(
  '?status=OPEN|CLOSED|ALL; value = code, label = name, dates, status, isCurrent',
);
