import { db } from '../../lib/db.js';
import { notFound } from '../../lib/errors.js';

// Own copy: budgets.ts imports heads.ts, which imports this file.
const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * RP1-283 what an annual budget planned, for the Budget Entry lists: its lines (department, category, head and
 * amount) and, per department, what its Pending and Approved department budgets already hold (drafts do not hold
 * the limit, as in the Budget Appropriation Check). `exclude` leaves out the department budget being edited.
 */
export async function plannedOf(budgetId: string, exclude?: string) {
  const annual = await db.budget.findFirst({
    where: { id: budgetId, deletedAt: null },
    select: {
      id: true,
      budgetCode: true,
      status: true,
      lines: { select: { department: true, category: true, head: true, annualAmount: true } },
    },
  });
  if (!annual) throw notFound('Budget');
  const lines = annual.lines.map((l) => ({ ...l, annualAmount: Number(l.annualAmount) }));
  const held = await db.departmentBudget.findMany({
    where: {
      budget: budgetId,
      deletedAt: null,
      status: { in: ['PENDING', 'APPROVED'] },
      ...(exclude ? { NOT: { id: exclude } } : {}),
    },
    select: { department: true, lines: { select: { annualAmount: true } } },
  });
  const allocated = (department: string) =>
    round2(
      held
        .filter((h) => h.department === department)
        .flatMap((h) => h.lines)
        .reduce((s, l) => s + Number(l.annualAmount), 0),
    );
  const planned = (pick: (l: (typeof lines)[number]) => boolean) =>
    round2(lines.filter(pick).reduce((s, l) => s + l.annualAmount, 0));
  return { annual, lines, allocated, planned };
}
