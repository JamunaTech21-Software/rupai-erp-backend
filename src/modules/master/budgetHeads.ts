import { Router } from 'express';

import { docsPaths } from '../../docs/openapi.js';
import { defineCustomWrite, paren, runCustomWrite, show } from '../../lib/approval.js';
import { db } from '../../lib/db.js';
import { AppError } from '../../lib/errors.js';
import { int, list, oneOf, optOneOf, optText, ref, text } from '../../lib/fields.js';
import { writeHistory } from '../../lib/history.js';
import { newId } from '../../lib/ids.js';
import { currentUserId, defineResource, optionsRouter } from '../../lib/resource.js';
import { z } from '../../lib/validation.js';
import { BUDGET_DEPARTMENTS, UNITS } from '../budget/heads.js';
import { yearByCode } from './yearLookup.js';

/**
 * RP1-294 Budget Head (Master Data; no design, decision 2026-12-06): `/budget-heads`. The heads of one estate for
 * one of its financial years (RP1-291), with their sub heads, replacing the fixed list of RP1-242 (the budget
 * forms move to it in RP1-295). Code unique within estate + year (deleted rows too); OPEX or CAPEX; the budget
 * departments that may use it. A used head cannot be deleted (make it Inactive) and its estate, year, code and
 * category lock; a used sub head cannot be removed or recoded. Copy Heads fills another year (or estate) with the
 * heads it is missing.
 */
const VALIDATION = 'Please correct the highlighted fields.';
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
  estate: ref(),
  financialYear: text(9),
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

// ---- Usage: budget records of the head's estate and year that name it ---------------------------------------

type Key = { estate: string; financialYear: string };
const keyOf = (estate: string, financialYear: string, code: string) => `${estate}|${financialYear}|${code}`;

/** Records using each head code of each estate + year (deleted records left out), by `estate|year|code`. */
async function headUsage(pairs: Key[]) {
  const out = new Map<string, number>();
  const add = (k: Key, code: string, n: number) =>
    out.set(
      keyOf(k.estate, k.financialYear, code),
      (out.get(keyOf(k.estate, k.financialYear, code)) ?? 0) + n,
    );
  const unique = [...new Map(pairs.map((p) => [`${p.estate}|${p.financialYear}`, p])).values()];
  for (const k of unique) {
    const parent = { estate: k.estate, financialYear: k.financialYear, deletedAt: null };
    const [lines, deptLines, expenses, revLines, fromLines, toLines] = await Promise.all([
      db.budgetLine.groupBy({ by: ['head'], where: { budget: parent }, _count: { _all: true } }),
      db.departmentBudgetLine.groupBy({
        by: ['head'],
        where: { departmentBudget: parent },
        _count: { _all: true },
      }),
      db.budgetExpense.groupBy({ by: ['head'], where: parent, _count: { _all: true } }),
      db.budgetRevisionLine.groupBy({ by: ['head'], where: { revision: parent }, _count: { _all: true } }),
      db.budgetTransferLine.groupBy({
        by: ['fromHead'],
        where: { transfer: parent },
        _count: { _all: true },
      }),
      db.budgetTransferLine.groupBy({ by: ['toHead'], where: { transfer: parent }, _count: { _all: true } }),
    ]);
    for (const r of [...lines, ...deptLines, ...expenses, ...revLines]) add(k, r.head, r._count._all);
    for (const r of fromLines) add(k, r.fromHead, r._count._all);
    for (const r of toLines) add(k, r.toHead, r._count._all);
  }
  return out;
}
const usedBy = async (estate: string, financialYear: string, code: string) =>
  (await headUsage([{ estate, financialYear }])).get(keyOf(estate, financialYear, code)) ?? 0;

/** Sub head codes of a head that budget records use (department budget lines, expenses, transfers). */
async function usedSubHeads(estate: string, financialYear: string, head: string) {
  const parent = { estate, financialYear, deletedAt: null };
  const [deptLines, expenses, fromLines, toLines] = await Promise.all([
    db.departmentBudgetLine.findMany({
      where: { departmentBudget: parent, head, subHead: { not: null } },
      select: { subHead: true },
      distinct: ['subHead'],
    }),
    db.budgetExpense.findMany({
      where: { ...parent, head, subHead: { not: null } },
      select: { subHead: true },
      distinct: ['subHead'],
    }),
    db.budgetTransferLine.findMany({
      where: { transfer: parent, fromHead: head, fromSubHead: { not: null } },
      select: { fromSubHead: true },
      distinct: ['fromSubHead'],
    }),
    db.budgetTransferLine.findMany({
      where: { transfer: parent, toHead: head, toSubHead: { not: null } },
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
  describe: (r) =>
    show(
      r.code,
      paren(r.name),
      typeof r.estateName === 'string' ? `– ${r.estateName} ${String(r.financialYear)}` : '',
    ),
  model: 'budgetHead',
  schema,
  search: ['code', 'name', 'description'],
  searchAlso: (term) => [
    { subHeads: { some: { OR: [{ code: { contains: term } }, { name: { contains: term } }] } } },
  ],
  filters: [
    'estate',
    'financialYear',
    'category',
    'status',
    { name: 'department', where: (v) => ({ departments: { array_contains: [v] } }) },
  ],
  refs: { estate: { model: 'estate', label: 'estateName' } },
  unique: [{ field: 'code', scope: ['estate', 'financialYear'] }],
  children: [{ key: 'subHeads', model: 'budgetSubHead', parentKey: 'headId', schema: subHeadSchema }],
  orderBy: [{ financialYear: 'desc' }, { estate: 'asc' }, { sortOrder: 'asc' }, { code: 'asc' }],
  check: async (values, id, rows) => {
    const fields: Record<string, string> = {};
    const estate = String(values.estate);
    const financialYear = String(values.financialYear);
    const code = String(values.code);
    const year = await yearByCode(estate, financialYear);
    if (!year) fields.financialYear = 'Select a financial year of this estate.';
    const departments = (values.departments as string[]) ?? [];
    if (departments.some((d) => !BUDGET_DEPARTMENTS.some((o) => o.value === d)))
      fields.departments = 'Select departments from the list.';
    else if (new Set(departments).size !== departments.length) fields.departments = 'Each department once.';
    // Unique within estate + year, deleted rows included.
    if (!fields.financialYear) {
      const same = await db.budgetHead.findFirst({
        where: { estate, financialYear, code, ...(id ? { NOT: { id } } : {}) },
        select: { deletedAt: true },
      });
      if (same)
        fields.code = same.deletedAt
          ? `${code} was deleted for this estate and year: restore it instead of adding it again.`
          : `${code} already exists for this estate and year.`;
    }
    const subs = rows?.subHeads as { code?: unknown }[] | undefined;
    if (subs) {
      const codes = subs.map((s) => String(s.code));
      const twice = codes.find((c, i) => codes.indexOf(c) !== i);
      if (twice) fields.subHeads = `Sub head code ${twice} is used twice.`;
    }
    if (id) {
      const before = await db.budgetHead.findFirst({
        where: { id, deletedAt: null },
        include: { subHeads: true },
      });
      if (before) {
        const changed = {
          estate: before.estate !== estate,
          financialYear: before.financialYear !== financialYear,
          code: before.code !== code,
          category: before.category !== values.category,
        };
        const anyChange = Object.values(changed).some(Boolean);
        const used = anyChange || subs ? await usedBy(before.estate, before.financialYear, before.code) : 0;
        if (used && anyChange)
          for (const [k, v] of Object.entries(changed))
            if (v)
              fields[k] =
                `${before.code} is used by ${used} budget record${used === 1 ? '' : 's'}: its estate, year, code and category cannot change.`;
        if (used && subs && !fields.subHeads) {
          const inUse = await usedSubHeads(before.estate, before.financialYear, before.code);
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
    const usage = await headUsage(
      rows.map((r) => ({ estate: String(r.estate), financialYear: String(r.financialYear) })),
    );
    const counts = await db.budgetSubHead.groupBy({
      by: ['headId'],
      where: { headId: { in: rows.map((r) => r.id) } },
      _count: { _all: true },
    });
    const years = await db.financialYear.findMany({
      where: {
        OR: rows.map((r) => ({ estate: String(r.estate), code: String(r.financialYear) })),
      },
      select: { estate: true, code: true, name: true, status: true },
    });
    return new Map(
      rows.map((r) => {
        const used = usage.get(keyOf(String(r.estate), String(r.financialYear), String(r.code))) ?? 0;
        const y = years.find((o) => o.estate === r.estate && o.code === r.financialYear);
        return [
          r.id,
          {
            financialYearName: y?.name ?? null,
            financialYearStatus: y?.status ?? null,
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
      { header: 'Estate', value: (row) => row.estateName, width: 24 },
      { header: 'Financial Year', value: (row) => row.financialYear, width: 14 },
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
    const used = await usedBy(String(row.estate), String(row.financialYear), String(row.code));
    return used
      ? `${String(row.code)} is used by ${used} budget record${used === 1 ? '' : 's'}: make it Inactive instead.`
      : undefined;
  },
});

// ---- Copy Heads: one estate + year's heads into another year (or estate) -------------------------------------

const copySchema = z.object({
  estate: ref(),
  fromYear: text(9),
  toEstate: z.preprocess((v) => (v === '' || v === undefined ? null : v), z.string().nullable()),
  toYear: text(9),
});

const copyWrite = defineCustomWrite({
  key: 'budgetHead.copy',
  module: 'master',
  resource: 'budgetHeadCopy',
  page: 'Budget Head',
  plan: async ({ body }) => {
    const parsed = copySchema.safeParse(body ?? {});
    if (!parsed.success)
      throw new AppError(
        'VALIDATION',
        VALIDATION,
        Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])),
      );
    const { estate, fromYear, toYear } = parsed.data;
    const toEstate = parsed.data.toEstate || estate;
    const fields: Record<string, string> = {};
    const [from, to, target] = await Promise.all([
      yearByCode(estate, fromYear),
      yearByCode(toEstate, toYear),
      db.estate.findFirst({
        where: { id: toEstate, deletedAt: null },
        select: { id: true, estateName: true },
      }),
    ]);
    if (!from) fields.fromYear = 'Select a financial year of this estate.';
    if (!target) fields.toEstate = 'Select an estate.';
    else if (!to)
      fields.toYear = `${toYear} is not set up for ${target.estateName} in Master Data → Financial Year.`;
    else if (to.status !== 'OPEN')
      fields.toYear = `${to.name} (${to.code}) is Closed for ${target.estateName}.`;
    if (!fields.fromYear && !fields.toYear && estate === toEstate && fromYear === toYear)
      fields.toYear = 'Pick a different year or estate to copy to.';
    if (Object.keys(fields).length) throw new AppError('VALIDATION', VALIDATION, fields);
    const source = await db.budgetHead.findMany({
      where: { estate, financialYear: fromYear, deletedAt: null },
      include: { subHeads: { orderBy: { position: 'asc' } } },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    });
    if (!source.length)
      throw new AppError('VALIDATION', VALIDATION, {
        fromYear: `There are no heads in ${fromYear} to copy.`,
      });
    // Codes the target holds (deleted ones too: they stay unique).
    const held = new Set(
      (
        await db.budgetHead.findMany({
          where: { estate: toEstate, financialYear: toYear },
          select: { code: true },
        })
      ).map((r) => r.code),
    );
    const copy = source.filter((h) => !held.has(h.code));
    const skipped = source.filter((h) => held.has(h.code)).map((h) => h.code);
    const yearRow = await db.financialYear.findFirst({
      where: { estate: toEstate, code: toYear },
      select: { id: true },
    });
    return {
      recordId: yearRow?.id ?? toEstate,
      summary: `Copy heads ${fromYear} → ${target?.estateName ?? ''} ${toYear} (${copy.length} to copy, ${skipped.length} already there)`,
      oldData: null,
      newData: { estate, fromYear, toEstate, toYear, copy: copy.map((h) => h.code), skipped },
      unchanged: copy.length === 0,
      run: async (tx, userId, approvalId) => {
        const created: string[] = [];
        for (const h of copy) {
          const id = newId();
          await tx.budgetHead.create({
            data: {
              id,
              estate: toEstate,
              financialYear: toYear,
              code: h.code,
              name: h.name,
              category: h.category,
              departments: h.departments ?? [],
              unit: h.unit,
              sortOrder: h.sortOrder,
              status: h.status,
              description: h.description,
              createdBy: userId,
              updatedBy: userId,
              subHeads: {
                create: h.subHeads.map((s) => ({
                  id: newId(),
                  position: s.position,
                  code: s.code,
                  name: s.name,
                  unit: s.unit,
                  status: s.status,
                })),
              },
            },
          });
          await writeHistory(tx, {
            resource: 'budgetHead',
            recordId: id,
            action: 'create',
            newData: { code: h.code, copiedFrom: `${fromYear}`, estate: toEstate, financialYear: toYear },
            userId,
            approvalId,
          });
          created.push(h.code);
        }
        return { copied: created, skipped };
      },
    };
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

/** Copy Heads: `{estate, fromYear, toEstate?, toYear}`; 202 when queued; the answer lists copied and skipped codes. */
budgetHeadExtrasRouter.post('/copy', async (req, res) => {
  const out = await runCustomWrite(
    copyWrite,
    { params: {}, body: req.body, action: 'import' },
    currentUserId(req),
  );
  if (out.queued) return void res.status(202).json({ ...out.queued, newData: out.plan.newData });
  res.json(out.result ?? out.plan.newData);
});

/**
 * The heads of an estate's year for a form: Active heads with their Active sub heads, in sort order.
 * `?estate=&financialYear=` (both needed, else an empty list), `category=OPEX|CAPEX|BOTH`, `department=`.
 */
optionsRouter.get('/budget-head-list', async (req, res) => {
  const q = (k: string) => (typeof req.query[k] === 'string' ? req.query[k].trim() : '');
  const category = q('category').toUpperCase();
  if (!q('estate') || !q('financialYear')) return void res.json([]);
  const rows = await db.budgetHead.findMany({
    where: {
      estate: q('estate'),
      financialYear: q('financialYear'),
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

const doc = (summary: string, method: 'get' | 'post' = 'get') => ({
  [method]: { tags: ['Budget Head'], summary, responses: { '200': { description: 'ok' } } },
});
docsPaths['/budget-heads/filter-options'] = doc('Categories, statuses, departments and units');
docsPaths['/budget-heads/copy'] = doc(
  '{estate, fromYear, toEstate?, toYear}: copy the heads the target is missing; 202 when queued',
  'post',
);
docsPaths['/options/budget-head-list'] = doc(
  '?estate=&financialYear=&category=&department= → Active heads with Active sub heads',
);
