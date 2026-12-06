import { Router } from 'express';

import { docsPaths } from '../../docs/openapi.js';
import { defineCustomWrite, paren, runCustomWrite, show } from '../../lib/approval.js';
import { db } from '../../lib/db.js';
import { AppError } from '../../lib/errors.js';
import { oneOf, optText, text } from '../../lib/fields.js';
import { writeHistory } from '../../lib/history.js';
import { currentUserId, defineResource } from '../../lib/resource.js';
import { z } from '../../lib/validation.js';

/**
 * RP1-305 Master Data → Department (no design, decision 2026-12-06): `/budget-departments`, the budget departments
 * (not the HR departments of Employees). Budget records store the code, so a used department keeps its code and
 * cannot be deleted (make it Inactive: it leaves the dropdowns, old records keep it). Order by drag and drop
 * (`PUT /budget-departments/order`); a new one goes to the end. The budget module reads them through
 * `../budget/departments.ts`.
 */
const STATUSES = [
  { value: 'ACTIVE', label: 'Active' },
  { value: 'INACTIVE', label: 'Inactive' },
];
const labelOf = (v: unknown) => STATUSES.find((s) => s.value === v)?.label ?? null;
const CODE = /^[A-Z0-9_]+$/;

const schema = z.object({
  code: text(30).regex(CODE, 'Use capital letters, digits and _ only, e.g. FACTORY.'),
  name: text(120),
  status: oneOf(STATUSES.map((s) => s.value)),
  description: optText(500),
});

/** Budget records (and Budget Heads) using each department code (deleted records left out). */
async function departmentUsage(codes: string[]) {
  const out = new Map<string, { records: number; heads: number }>();
  if (!codes.length) return out;
  const live = { deletedAt: null };
  const where = { department: { in: codes } };
  const [lines, deptBudgets, expenses, revisions, transfers, heads] = await Promise.all([
    db.budgetLine.groupBy({ by: ['department'], where: { ...where, budget: live }, _count: { _all: true } }),
    db.departmentBudget.groupBy({ by: ['department'], where: { ...where, ...live }, _count: { _all: true } }),
    db.budgetExpense.groupBy({ by: ['department'], where: { ...where, ...live }, _count: { _all: true } }),
    db.budgetRevision.groupBy({ by: ['department'], where: { ...where, ...live }, _count: { _all: true } }),
    db.budgetTransfer.groupBy({ by: ['department'], where: { ...where, ...live }, _count: { _all: true } }),
    db.budgetHead.findMany({ where: live, select: { departments: true } }),
  ]);
  for (const c of codes) out.set(c, { records: 0, heads: 0 });
  for (const r of [...lines, ...deptBudgets, ...expenses, ...revisions, ...transfers]) {
    const u = out.get(r.department);
    if (u) u.records += r._count._all;
  }
  for (const h of heads)
    for (const d of Array.isArray(h.departments) ? h.departments : []) {
      const u = typeof d === 'string' ? out.get(d) : undefined;
      if (u) u.heads += 1;
    }
  return out;
}
const usageOf = async (code: string) => (await departmentUsage([code])).get(code) ?? { records: 0, heads: 0 };
const usageText = (u: { records: number; heads: number }) =>
  [
    u.records ? `${u.records} budget record${u.records === 1 ? '' : 's'}` : '',
    u.heads ? `${u.heads} budget head${u.heads === 1 ? '' : 's'}` : '',
  ]
    .filter(Boolean)
    .join(' and ');

export const budgetDepartmentsRouter = defineResource('/budget-departments', {
  name: 'budgetDepartment',
  label: 'Department',
  module: 'master',
  page: 'Department',
  describe: (r) => show(r.code, paren(r.name)),
  model: 'budgetDepartment',
  schema,
  search: ['code', 'name', 'description'],
  filters: ['status'],
  unique: ['code'],
  orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
  onCreate: async () => {
    const last = await db.budgetDepartment.aggregate({ _max: { sortOrder: true } });
    return { sortOrder: (last._max.sortOrder ?? 0) + 1 };
  },
  check: async (values, id) => {
    const fields: Record<string, string> = {};
    const code = String(values.code);
    // Unique in the table, deleted rows included (old records still show a deleted one's name).
    const same = await db.budgetDepartment.findFirst({
      where: { code, ...(id ? { NOT: { id } } : {}) },
      select: { deletedAt: true },
    });
    if (same)
      fields.code = same.deletedAt
        ? `${code} was deleted: restore it instead of adding it again.`
        : `${code} already exists.`;
    if (id && !fields.code) {
      const before = await db.budgetDepartment.findFirst({ where: { id, deletedAt: null } });
      if (before && before.code !== code) {
        const u = await usageOf(before.code);
        if (u.records || u.heads)
          fields.code = `${before.code} is used by ${usageText(u)}: its code cannot change.`;
      }
    }
    return fields;
  },
  extend: (row) => ({ statusLabel: labelOf(row.status) }),
  enrich: async (rows) => {
    const usage = await departmentUsage(rows.map((r) => String(r.code)));
    return new Map(
      rows.map((r) => {
        const u = usage.get(String(r.code)) ?? { records: 0, heads: 0 };
        const used = u.records + u.heads;
        return [
          r.id,
          {
            usageCount: u.records,
            headCount: u.heads,
            inUse: used > 0,
            locked: used > 0,
            canDelete: used === 0,
          },
        ];
      }),
    );
  },
  summary: async (where) => {
    const groups = await db.budgetDepartment.groupBy({ by: ['status'], where, _count: { _all: true } });
    const count = (s?: string) =>
      groups.filter((g) => !s || g.status === s).reduce((n, g) => n + g._count._all, 0);
    return {
      totalDepartments: count(),
      activeDepartments: count('ACTIVE'),
      inactiveDepartments: count('INACTIVE'),
    };
  },
  export: {
    fileName: 'departments',
    sheet: 'Departments',
    columns: [
      { header: 'SL', value: (_row, i) => i + 1, width: 6 },
      { header: 'Code', value: (row) => row.code, width: 24 },
      { header: 'Department Name', value: (row) => row.name, width: 32 },
      { header: 'Budget Heads', value: (row) => row.headCount, width: 12 },
      { header: 'Status', value: (row) => row.statusLabel, width: 10 },
      { header: 'Description', value: (row) => row.description, width: 30 },
    ],
  },
  deleteCheck: async (row) => {
    const u = await usageOf(String(row.code));
    return u.records || u.heads
      ? `${String(row.code)} is used by ${usageText(u)}: make it Inactive instead.`
      : undefined;
  },
});

export const budgetDepartmentExtrasRouter = Router();

budgetDepartmentExtrasRouter.get('/filter-options', (_req, res) => {
  res.json({ statuses: STATUSES.map((s, i) => ({ id: i + 1, ...s })) });
});

// ---- Drag and drop order: one approval like an edit ---------------------------------------------------------

const orderWrite = defineCustomWrite({
  key: 'budgetDepartment.order',
  module: 'master',
  resource: 'budgetDepartment',
  page: 'Department',
  plan: async ({ body }) => {
    const ids = (body as { ids?: unknown } | null)?.ids;
    const rows = await db.budgetDepartment.findMany({
      where: { deletedAt: null },
      select: { id: true, code: true, sortOrder: true },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    });
    const refuse = (message: string) => {
      throw new AppError('VALIDATION', message, { ids: message });
    };
    if (!Array.isArray(ids) || ids.some((i) => typeof i !== 'string'))
      refuse('Send ids: every department id in the new order.');
    const list = ids as string[];
    if (new Set(list).size !== list.length) refuse('Each department once.');
    const byId = new Map(rows.map((r) => [r.id, r]));
    if (list.some((i) => !byId.has(i)))
      refuse('Some ids are not departments (or were deleted). Reload the list.');
    if (list.length !== rows.length) refuse('Send every department: the list changed, reload it.');
    const codes = list.map((i) => byId.get(i)?.code ?? i);
    return {
      recordId: 'order',
      summary: `new order: ${codes.join(', ')}`,
      oldData: rows.map((r) => ({ id: r.id, sortOrder: r.sortOrder })),
      newData: { order: codes },
      unchanged: list.every((id, i) => byId.get(id)?.sortOrder === i + 1),
      run: async (tx, userId, approvalId) => {
        for (const [i, id] of list.entries())
          if (byId.get(id)?.sortOrder !== i + 1)
            await tx.budgetDepartment.update({
              where: { id },
              data: { sortOrder: i + 1, updatedBy: userId },
            });
        await writeHistory(tx, {
          resource: 'budgetDepartment',
          recordId: 'order',
          action: 'update',
          oldData: { order: rows.map((r) => r.code) },
          newData: { order: codes },
          userId,
          approvalId,
        });
      },
    };
  },
});

/** `{ ids: [...] }` every live department id in the new order → sort order 1..n. */
budgetDepartmentExtrasRouter.put('/order', async (req, res) => {
  const { queued } = await runCustomWrite(
    orderWrite,
    { params: {}, body: req.body as unknown, action: 'update' },
    currentUserId(req),
  );
  if (queued) return void res.status(202).json(queued);
  res.json(
    await db.budgetDepartment.findMany({
      where: { deletedAt: null },
      select: { id: true, code: true, name: true, sortOrder: true },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    }),
  );
});

docsPaths['/budget-departments/filter-options'] = {
  get: { tags: ['Department'], summary: 'Statuses', responses: { '200': { description: 'ok' } } },
};
docsPaths['/budget-departments/order'] = {
  put: {
    tags: ['Department'],
    summary: 'RP1-305 { ids } every department id in the new order (drag and drop)',
    responses: {
      '200': { description: 'departments in the new order' },
      '202': { description: 'queued for approval' },
    },
  },
};
