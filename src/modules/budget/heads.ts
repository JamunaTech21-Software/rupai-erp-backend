import { docsPaths } from '../../docs/openapi.js';
import { db } from '../../lib/db.js';
import { optionsRouter } from '../../lib/resource.js';
import { anyHeadBook, headBook } from './headBook.js';
import { plannedOf } from './planned.js';

/**
 * RP1-242 B.2 budget lists. RP1-295: Budget Heads and Sub Heads come from Master Data → Budget Head (RP1-294, per
 * estate and financial year; `headBook.ts`) instead of the fixed list of 2026-11-26. Budget has its
 * own six departments, the ones the designs use (the Employees list is a different, HR one). Division / Cost
 * Center: the estate's divisions plus All Divisions, Estate Office and Factory.
 */
type Option = { value: string; label: string };

export const CATEGORY_LABELS: Record<string, string> = {
  OPEX: 'OPEX (Operational)',
  CAPEX: 'CAPEX (Capital)',
};

export const BUDGET_DEPARTMENTS: Option[] = [
  { value: 'AGRICULTURE', label: 'Agriculture (Field Operations)' },
  { value: 'FACTORY', label: 'Factory' },
  { value: 'HR_LABOUR', label: 'HR & Labour' },
  { value: 'ENGINEERING', label: 'Engineering & Maintenance' },
  { value: 'ADMINISTRATION', label: 'Administration' },
  { value: 'ESTATE_OPERATIONS', label: 'Estate Operations' },
];

export const UNITS: Option[] = [
  { value: 'KG', label: 'Kg' },
  { value: 'LTR', label: 'Ltr' },
  { value: 'TON', label: 'Ton' },
  { value: 'NOS', label: 'Nos' },
  { value: 'MAN_DAY', label: 'Man-day' },
  { value: 'KM', label: 'Km' },
  { value: 'SQFT', label: 'Sq ft' },
];

/** Cost centers that are not a division. */
export const OTHER_COST_CENTERS: Option[] = [
  { value: 'ALL_DIVISIONS', label: 'All Divisions' },
  { value: 'ESTATE_OFFICE', label: 'Estate Office' },
  { value: 'FACTORY', label: 'Factory' },
];

export const labelIn = (list: Option[], value: unknown) => list.find((o) => o.value === value)?.label ?? null;

const numbered = <T extends object>(list: T[]) => list.map((o, i) => ({ id: i + 1, ...o }));
const q = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/**
 * RP1-295 Budget Head dropdown from Master Data → Budget Head: the Active heads of `?estate=&financialYear=` (or of
 * `?budget=`'s estate + year), `?category=OPEX|CAPEX` (BOTH / ALL: both), `?department=` the heads allowed for it.
 * RP1-283 with `?budget=`: only the heads the annual budget planned (for the department), with `plannedAmount`.
 * With estate + year (no budget): `planned` marks the heads the estate's Approved budget planned for the department,
 * listed first (Expense Entry). Without estate + year: every head name once (old pages until they send them).
 */
optionsRouter.get('/budget-heads', async (req, res) => {
  const category = q(req.query.category).toUpperCase();
  const budget = q(req.query.budget);
  const department = q(req.query.department);
  const owner = budget
    ? await db.budget.findFirst({ where: { id: budget }, select: { estate: true, financialYear: true } })
    : null;
  const estate = owner?.estate ?? q(req.query.estate);
  const financialYear = owner?.financialYear ?? q(req.query.financialYear);
  const book = estate && financialYear ? await headBook(estate, financialYear) : await anyHeadBook();
  let list = book.heads.filter(
    (h) =>
      h.active &&
      (category !== 'OPEX' && category !== 'CAPEX' ? true : h.category === category) &&
      (!department || h.departments.includes(department)),
  );
  const mine = (l: { department: string }) => !department || l.department === department;
  let plannedAmount: ((head: string) => number) | null = null;
  let planned: Set<string> | null = null;
  if (budget) {
    const p = await plannedOf(budget);
    list = list.filter((h) => p.lines.some((l) => mine(l) && l.head === h.value));
    plannedAmount = (head) => p.planned((l) => mine(l) && l.head === head);
  } else if (estate && financialYear) {
    const approved = await db.budget.findFirst({
      where: { estate, financialYear, deletedAt: null, status: 'APPROVED' },
      select: { lines: { select: { department: true, head: true } } },
    });
    planned = new Set((approved?.lines ?? []).filter(mine).map((l) => l.head));
    const set = planned;
    list = [...list.filter((h) => set.has(h.value)), ...list.filter((h) => !set.has(h.value))];
  }
  res.json(
    numbered(
      list.map((h) => ({
        value: h.value,
        label: h.label,
        category: h.category,
        categoryLabel: CATEGORY_LABELS[h.category],
        departments: h.departments,
        defaultUnit: h.unit,
        defaultUnitLabel: labelIn(UNITS, h.unit),
        ...(plannedAmount ? { plannedAmount: plannedAmount(h.value) } : {}),
        ...(planned ? { planned: planned.has(h.value) } : {}),
      })),
    ),
  );
});

/** RP1-295 the Active sub heads of `?head=` in `?estate=&financialYear=` (or `?budget=`'s); all heads' when no head. */
optionsRouter.get('/budget-sub-heads', async (req, res) => {
  const head = q(req.query.head);
  const budget = q(req.query.budget);
  const owner = budget
    ? await db.budget.findFirst({ where: { id: budget }, select: { estate: true, financialYear: true } })
    : null;
  const estate = owner?.estate ?? q(req.query.estate);
  const financialYear = owner?.financialYear ?? q(req.query.financialYear);
  const book = estate && financialYear ? await headBook(estate, financialYear) : await anyHeadBook();
  const heads = head ? book.heads.filter((h) => h.value === head) : book.heads.filter((h) => h.active);
  res.json(
    numbered(
      heads.flatMap((h) =>
        h.subHeads
          .filter((s) => s.active)
          .map((s) => ({ value: s.value, label: s.label, unit: s.unit, head: h.value })),
      ),
    ),
  );
});

/** RP1-283 with ?budget=: only the departments the annual budget planned, with planned / allocated / remaining
 * (`exclude` = the department budget being edited). */
optionsRouter.get('/budget-departments', async (req, res) => {
  const budget = q(req.query.budget);
  if (!budget) return void res.json(numbered(BUDGET_DEPARTMENTS));
  const p = await plannedOf(budget, q(req.query.exclude) || undefined);
  res.json(
    numbered(
      BUDGET_DEPARTMENTS.filter((d) => p.lines.some((l) => l.department === d.value)).map((d) => {
        const plannedAmount = p.planned((l) => l.department === d.value);
        const alreadyAllocated = p.allocated(d.value);
        return {
          ...d,
          plannedAmount,
          alreadyAllocated,
          remaining: Math.round((plannedAmount - alreadyAllocated) * 100) / 100,
        };
      }),
    ),
  );
});

/** RP1-283 Budget Category: OPEX / CAPEX; with ?budget= (and ?department=) only the planned ones, `default` on the
 * only one. */
optionsRouter.get('/budget-categories', async (req, res) => {
  const all = Object.entries(CATEGORY_LABELS).map(([value, label]) => ({ value, label }));
  const budget = q(req.query.budget);
  if (!budget) return void res.json(numbered(all.map((c) => ({ ...c, default: false }))));
  const department = q(req.query.department);
  const p = await plannedOf(budget);
  const mine = (l: { department: string }) => !department || l.department === department;
  const list = all.filter((c) => p.lines.some((l) => mine(l) && l.category === c.value));
  res.json(
    numbered(
      list.map((c) => ({
        ...c,
        plannedAmount: p.planned((l) => mine(l) && l.category === c.value),
        default: list.length === 1,
      })),
    ),
  );
});

optionsRouter.get('/budget-units', (_req, res) => {
  res.json(numbered(UNITS));
});

/** Division / Cost Center: the estate's divisions, then the three others. */
optionsRouter.get('/budget-cost-centers', async (req, res) => {
  const estate = q(req.query.estate);
  const divisions = estate
    ? await db.division.findMany({
        where: { estate, deletedAt: null },
        orderBy: { divisionName: 'asc' },
        select: { id: true, divisionName: true },
      })
    : [];
  res.json(
    numbered([
      ...OTHER_COST_CENTERS.filter((o) => o.value === 'ALL_DIVISIONS'),
      ...divisions.map((d) => ({ value: d.id, label: d.divisionName, division: true })),
      ...OTHER_COST_CENTERS.filter((o) => o.value !== 'ALL_DIVISIONS'),
    ]),
  );
});

docsPaths['/options/budget-heads'] = {
  get: {
    tags: ['Budget'],
    summary:
      'RP1-295 Active heads of ?estate=&financialYear= (Master Data → Budget Head), ?category=OPEX|CAPEX|BOTH, ?department=; ?budget= only the planned ones with plannedAmount; with estate + year `planned` (planned first)',
    responses: { '200': { description: 'list' } },
  },
};
docsPaths['/options/budget-sub-heads'] = {
  get: {
    tags: ['Budget'],
    summary: 'Active sub heads of ?head= in ?estate=&financialYear= (or ?budget=)',
    responses: { '200': { description: 'list' } },
  },
};
docsPaths['/options/budget-departments'] = {
  get: {
    tags: ['Budget'],
    summary:
      "Budget's six departments; ?budget=(&exclude=) only the planned ones with plannedAmount, alreadyAllocated, remaining",
    responses: { '200': { description: 'list' } },
  },
};
docsPaths['/options/budget-categories'] = {
  get: {
    tags: ['Budget'],
    summary: 'OPEX / CAPEX; ?budget=&department= only the planned ones with plannedAmount and default',
    responses: { '200': { description: 'list' } },
  },
};
docsPaths['/options/budget-units'] = {
  get: { tags: ['Budget'], summary: 'Units (Kg, Ltr, ...)', responses: { '200': { description: 'list' } } },
};
docsPaths['/options/budget-cost-centers'] = {
  get: {
    tags: ['Budget'],
    summary: 'Division / Cost Center for ?estate=: All Divisions, its divisions, Estate Office, Factory',
    responses: { '200': { description: 'list' } },
  },
};
