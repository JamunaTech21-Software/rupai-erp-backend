import { Router } from 'express';

import { docsPaths } from '../../docs/openapi.js';
import { paren, show } from '../../lib/approval.js';
import { db } from '../../lib/db.js';
import { int, list, oneOf, optOneOf, optText, text } from '../../lib/fields.js';
import { defineResource, optionsRouter } from '../../lib/resource.js';
import { z } from '../../lib/validation.js';
import { BUDGET_DEPARTMENTS, UNITS } from '../budget/heads.js';

/**
 * RP1-294 / RP1-299 Budget Head (Master Data; no design, decision 2026-12-06): `/budget-heads`. One common list of
 * heads for every estate and financial year (no estate, no year), with their sub heads, replacing the fixed list
 * of RP1-242. Code unique (deleted rows too); OPEX or CAPEX; the budget departments that may use it. A head used by
 * any budget record cannot be deleted (make it Inactive) and its code and category lock; a used sub head cannot be
 * removed.
 */
const CATEGORIES = [
  { value: 'OPEX', label: 'OPEX (Operational)' },
  { value: 'CAPEX', label: 'CAPEX (Capital)' },
];
const STATUSES = [
  { value: 'ACTIVE', label: 'Active' },
  { value: 'INACTIVE', label: 'Inactive' },
];
type Option = { value: string; label: string };
const valuesOf = (l: Option[]) => l.map((o) => o.value);
const labelOf = (l: Option[], v: unknown) => l.find((o) => o.value === v)?.label ?? null;
const CODE = /^[A-Z0-9_]+$/;
const CODE_MESSAGE = 'Use capital letters, digits and _ only, e.g. FERTILIZER.';

const schema = z.object({
  code: text(40).regex(CODE, CODE_MESSAGE),
  name: text(120),
  category: oneOf(valuesOf(CATEGORIES)),
  departments: list().refine((l) => l.length > 0, 'Select at least one department.'),
  unit: optOneOf(valuesOf(UNITS)),
  sortOrder: int('Must be 0 or more.'),
  status: oneOf(valuesOf(STATUSES)),
  description: optText(500),
});
const subHeadSchema = z.object({
  code: text(60).regex(CODE, CODE_MESSAGE),
  name: text(120),
  unit: optOneOf(valuesOf(UNITS)),
  status: oneOf(valuesOf(STATUSES)),
});

// ---- Usage: budget records of any estate and year that name the head ------------------------------------------

/** Records using each head code (deleted records left out). */
async function headUsage(codes: string[]) {
  const out = new Map<string, number>();
  if (!codes.length) return out;
  const add = (code: string, n: number) => out.set(code, (out.get(code) ?? 0) + n);
  const live = { deletedAt: null };
  const [lines, deptLines, expenses, revLines, fromLines, toLines] = await Promise.all([
    db.budgetLine.groupBy({
      by: ['head'],
      where: { head: { in: codes }, budget: live },
      _count: { _all: true },
    }),
    db.departmentBudgetLine.groupBy({
      by: ['head'],
      where: { head: { in: codes }, departmentBudget: live },
      _count: { _all: true },
    }),
    db.budgetExpense.groupBy({
      by: ['head'],
      where: { head: { in: codes }, ...live },
      _count: { _all: true },
    }),
    db.budgetRevisionLine.groupBy({
      by: ['head'],
      where: { head: { in: codes }, revision: live },
      _count: { _all: true },
    }),
    db.budgetTransferLine.groupBy({
      by: ['fromHead'],
      where: { fromHead: { in: codes }, transfer: live },
      _count: { _all: true },
    }),
    db.budgetTransferLine.groupBy({
      by: ['toHead'],
      where: { toHead: { in: codes }, transfer: live },
      _count: { _all: true },
    }),
  ]);
  for (const r of [...lines, ...deptLines, ...expenses, ...revLines]) add(r.head, r._count._all);
  for (const r of fromLines) add(r.fromHead, r._count._all);
  for (const r of toLines) add(r.toHead, r._count._all);
  return out;
}
const usedBy = async (code: string) => (await headUsage([code])).get(code) ?? 0;

/** Sub head codes of a head that budget records use (department budget lines, expenses, transfers). */
async function usedSubHeads(head: string) {
  const live = { deletedAt: null };
  const [deptLines, expenses, fromLines, toLines] = await Promise.all([
    db.departmentBudgetLine.findMany({
      where: { departmentBudget: live, head, subHead: { not: null } },
      select: { subHead: true },
      distinct: ['subHead'],
    }),
    db.budgetExpense.findMany({
      where: { ...live, head, subHead: { not: null } },
      select: { subHead: true },
      distinct: ['subHead'],
    }),
    db.budgetTransferLine.findMany({
      where: { transfer: live, fromHead: head, fromSubHead: { not: null } },
      select: { fromSubHead: true },
      distinct: ['fromSubHead'],
    }),
    db.budgetTransferLine.findMany({
      where: { transfer: live, toHead: head, toSubHead: { not: null } },
      select: { toSubHead: true },
      distinct: ['toSubHead'],
    }),
  ]);
  return new Set(
    [
      ...deptLines.map((r) => r.subHead),
      ...expenses.map((r) => r.subHead),
      ...fromLines.map((r) => r.fromSubHead),
      ...toLines.map((r) => r.toSubHead),
    ].filter((v): v is string => Boolean(v)),
  );
}

const departmentLabels = (v: unknown) =>
  Array.isArray(v) ? v.map((d) => labelOf(BUDGET_DEPARTMENTS, d) ?? String(d)) : [];

export const budgetHeadsRouter = defineResource('/budget-heads', {
  name: 'budgetHead',
  label: 'Budget head',
  module: 'master',
  page: 'Budget Head',
  describe: (r) => show(r.code, paren(r.name)),
  model: 'budgetHead',
  schema,
  search: ['code', 'name', 'description'],
  searchAlso: (term) => [
    { subHeads: { some: { OR: [{ code: { contains: term } }, { name: { contains: term } }] } } },
  ],
  filters: [
    'category',
    'status',
    { name: 'department', where: (v) => ({ departments: { array_contains: [v] } }) },
  ],
  unique: ['code'],
  children: [{ key: 'subHeads', model: 'budgetSubHead', parentKey: 'headId', schema: subHeadSchema }],
  orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
  check: async (values, id, rows) => {
    const fields: Record<string, string> = {};
    const code = String(values.code);
    const departments = (values.departments as string[] | undefined) ?? [];
    if (departments.some((d) => !BUDGET_DEPARTMENTS.some((o) => o.value === d)))
      fields.departments = 'Select departments from the list.';
    else if (new Set(departments).size !== departments.length) fields.departments = 'Each department once.';
    // Unique in the table, deleted rows included.
    const same = await db.budgetHead.findFirst({
      where: { code, ...(id ? { NOT: { id } } : {}) },
      select: { deletedAt: true },
    });
    if (same)
      fields.code = same.deletedAt
        ? `${code} was deleted: restore it instead of adding it again.`
        : `${code} already exists.`;
    const subs = rows?.subHeads as { code?: unknown }[] | undefined;
    if (subs) {
      const codes = subs.map((s) => String(s.code));
      const twice = codes.find((c, i) => codes.indexOf(c) !== i);
      if (twice) fields.subHeads = `Sub head code ${twice} is used twice.`;
    }
    if (id) {
      const before = await db.budgetHead.findFirst({ where: { id, deletedAt: null } });
      if (before) {
        const changed = { code: before.code !== code, category: before.category !== values.category };
        const anyChange = changed.code || changed.category;
        const used = anyChange || subs ? await usedBy(before.code) : 0;
        if (used && anyChange)
          for (const [k, v] of Object.entries(changed))
            if (v)
              fields[k] =
                `${before.code} is used by ${used} budget record${used === 1 ? '' : 's'}: its code and category cannot change.`;
        if (used && subs && !fields.subHeads) {
          const inUse = await usedSubHeads(before.code);
          const kept = new Set(subs.map((s) => String(s.code)));
          const gone = [...inUse].filter((c) => !kept.has(c));
          if (gone.length)
            fields.subHeads = `Sub head ${gone.join(', ')} is used by budget records: keep it (make it Inactive instead).`;
        }
      }
    }
    return fields;
  },
  extend: (row) => ({
    categoryLabel: labelOf(CATEGORIES, row.category),
    statusLabel: labelOf(STATUSES, row.status),
    unitLabel: labelOf(UNITS, row.unit),
    departmentLabels: departmentLabels(row.departments),
  }),
  enrich: async (rows) => {
    const usage = await headUsage(rows.map((r) => String(r.code)));
    const counts = await db.budgetSubHead.groupBy({
      by: ['headId'],
      where: { headId: { in: rows.map((r) => r.id) } },
      _count: { _all: true },
    });
    return new Map(
      rows.map((r) => {
        const used = usage.get(String(r.code)) ?? 0;
        return [
          r.id,
          {
            subHeadCount: counts.find((c) => c.headId === r.id)?._count._all ?? 0,
            usageCount: used,
            inUse: used > 0,
            // What the page may offer (the server checks again).
            locked: used > 0,
            canDelete: used === 0,
          },
        ];
      }),
    );
  },
  summary: async (where) => {
    const groups = await db.budgetHead.groupBy({
      by: ['category', 'status'],
      where,
      _count: { _all: true },
    });
    const count = (pick: (g: (typeof groups)[number]) => boolean) =>
      groups.filter(pick).reduce((s, g) => s + g._count._all, 0);
    return {
      totalHeads: count(() => true),
      opexHeads: count((g) => g.category === 'OPEX'),
      capexHeads: count((g) => g.category === 'CAPEX'),
      activeHeads: count((g) => g.status === 'ACTIVE'),
      inactiveHeads: count((g) => g.status === 'INACTIVE'),
    };
  },
  export: {
    fileName: 'budget-heads',
    sheet: 'Budget Heads',
    columns: [
      { header: 'SL', value: (_row, i) => i + 1, width: 6 },
      { header: 'Code', value: (row) => row.code, width: 24 },
      { header: 'Head Name', value: (row) => row.name, width: 28 },
      { header: 'Category', value: (row) => row.categoryLabel, width: 18 },
      {
        header: 'Departments',
        value: (row) => (Array.isArray(row.departmentLabels) ? row.departmentLabels.join(', ') : ''),
        width: 40,
      },
      { header: 'Unit', value: (row) => row.unitLabel, width: 10 },
      { header: 'Sub Heads', value: (row) => row.subHeadCount, width: 10 },
      { header: 'Sort', value: (row) => row.sortOrder, width: 8 },
      { header: 'Status', value: (row) => row.statusLabel, width: 10 },
      { header: 'Description', value: (row) => row.description, width: 30 },
    ],
  },
  deleteCheck: async (row) => {
    const used = await usedBy(String(row.code));
    return used
      ? `${String(row.code)} is used by ${used} budget record${used === 1 ? '' : 's'}: make it Inactive instead.`
      : undefined;
  },
});

export const budgetHeadExtrasRouter = Router();

budgetHeadExtrasRouter.get('/filter-options', (_req, res) => {
  const numbered = <T extends object>(l: T[]) => l.map((o, i) => ({ id: i + 1, ...o }));
  res.json({
    categories: numbered(CATEGORIES),
    statuses: numbered(STATUSES),
    departments: numbered(BUDGET_DEPARTMENTS),
    units: numbered(UNITS),
  });
});

/** Active heads with their Active sub heads, in sort order: `?category=OPEX|CAPEX|BOTH&department=`. */
optionsRouter.get('/budget-head-list', async (req, res) => {
  const q = (k: string) => (typeof req.query[k] === 'string' ? req.query[k].trim() : '');
  const category = q('category').toUpperCase();
  const rows = await db.budgetHead.findMany({
    where: {
      deletedAt: null,
      status: 'ACTIVE',
      ...(category === 'OPEX' || category === 'CAPEX' ? { category } : {}),
      ...(q('department') ? { departments: { array_contains: [q('department')] } } : {}),
    },
    include: { subHeads: { where: { status: 'ACTIVE' }, orderBy: { position: 'asc' } } },
    orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
  });
  res.json(
    rows.map((h, i) => ({
      id: i + 1,
      value: h.code,
      label: h.name,
      category: h.category,
      categoryLabel: labelOf(CATEGORIES, h.category),
      departments: h.departments,
      defaultUnit: h.unit,
      defaultUnitLabel: labelOf(UNITS, h.unit),
      subHeads: h.subHeads.map((s) => ({
        value: s.code,
        label: s.name,
        unit: s.unit,
        unitLabel: labelOf(UNITS, s.unit),
      })),
    })),
  );
});

const doc = (summary: string) => ({
  get: { tags: ['Budget Head'], summary, responses: { '200': { description: 'ok' } } },
});
docsPaths['/budget-heads/filter-options'] = doc('Categories, statuses, departments and units');
docsPaths['/options/budget-head-list'] = doc(
  '?category=&department= → Active heads with Active sub heads (common list)',
);
