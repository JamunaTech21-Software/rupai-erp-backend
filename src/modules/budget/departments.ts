import type { NextFunction, Request, Response } from 'express';

import { db } from '../../lib/db.js';
import { option } from '../../lib/fields.js';

/**
 * RP1-305 the budget departments from Master Data → Department (`budget_departments`) instead of the fixed list of
 * RP1-242. The budget code reads them synchronously (labels, form checks, filters, reports), so they are kept in
 * memory and reloaded at the start of every budget request (`reloadDepartments`): a change made by any process or
 * approval shows on the next request.
 */
type Dept = { value: string; label: string; active: boolean; deleted: boolean };

/** Live departments (Active and Inactive) in their order: filters, reports and the Budget Head checkboxes. */
export const BUDGET_DEPARTMENTS: { value: string; label: string }[] = [];
const byCode = new Map<string, Dept>();

export async function loadDepartments() {
  const rows = await db.budgetDepartment.findMany({
    orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    select: { code: true, name: true, status: true, deletedAt: true },
  });
  byCode.clear();
  BUDGET_DEPARTMENTS.length = 0;
  for (const r of rows) {
    const d = {
      value: r.code,
      label: r.name,
      active: r.status === 'ACTIVE' && !r.deletedAt,
      deleted: !!r.deletedAt,
    };
    byCode.set(d.value, d);
    if (!d.deleted) BUDGET_DEPARTMENTS.push({ value: d.value, label: d.label });
  }
}

const BUDGET_PATHS = ['/budget', '/department-budgets', '/approvals', '/options', '/master-data'];

/** Express middleware: reloads the departments before a budget, approval or dropdown request. */
export function reloadDepartments(req: Request, _res: Response, next: NextFunction) {
  if (!BUDGET_PATHS.some((p) => req.path.startsWith(p))) return void next();
  loadDepartments().then(() => next(), next);
}

/** The department's name; deleted ones too, so old records keep their label. */
export const departmentLabel = (code: unknown) =>
  typeof code === 'string' ? (byCode.get(code)?.label ?? null) : null;

export const isDepartment = (code: unknown) =>
  typeof code === 'string' && !!byCode.get(code) && !byCode.get(code)?.deleted;

/** Active departments in order: form dropdowns. */
export const activeDepartments = () => BUDGET_DEPARTMENTS.filter((d) => byCode.get(d.value)?.active);

/** A form's department: one of the live departments (Inactive checked by `departmentProblem`). */
export const departmentField = () => option().refine((v) => isDepartment(v), 'Select a value from the list.');

/**
 * Why a department cannot be used on a new line: Inactive in Master Data → Department, unless the record already
 * held it (`kept`). Nothing when it is fine.
 */
export function departmentProblem(code: unknown, kept?: Iterable<string>) {
  if (typeof code !== 'string') return undefined;
  const d = byCode.get(code);
  if (!d || d.deleted) return 'Select a value from the list.';
  if (!d.active && !new Set(kept ?? []).has(code))
    return `${d.label} is Inactive in Master Data → Department.`;
  return undefined;
}
