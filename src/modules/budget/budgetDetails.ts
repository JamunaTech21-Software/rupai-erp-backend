import { Router } from 'express';

import { docsPaths } from '../../docs/openapi.js';
import { defineCustomWrite, runCustomWrite } from '../../lib/approval.js';
import { db } from '../../lib/db.js';
import { AppError, notFound } from '../../lib/errors.js';
import { list, longText, text } from '../../lib/fields.js';
import { writeHistory } from '../../lib/history.js';
import { currentUserId } from '../../lib/resource.js';
import { toJson } from '../../lib/serialize.js';
import { z } from '../../lib/validation.js';
import { attachmentProblems } from './budgets.js';
import { statusLabel } from './workflow.js';

/**
 * RP1-280 Edit details of an Approved annual budget (decision 2026-12-01): `PUT /budgets/:id/details` with
 * `{ budgetName, remarks, attachments }`. Only Budget Name, Remarks and adding attachments; the files already on
 * the budget cannot be removed. Everything else stays locked (amounts change by Revision / Transfer / Monthly
 * Allocation). Goes through the general approvals queue (module `budget`, one approval): 202 with the request.
 * A locked field sent with a different value is refused; sent unchanged it is ignored, so the page may send the
 * whole form.
 */
const VALIDATION = 'Please correct the highlighted fields.';
const LOCKED: Record<string, string> = {
  budgetCode: 'Budget Code',
  financialYear: 'Financial Year',
  estate: 'Estate',
  budgetType: 'Budget Type',
  category: 'Budget Category',
  preparationDate: 'Preparation Date',
  status: 'Status',
  lines: 'Budget heads',
};
const schema = z.object({
  budgetName: text(150),
  remarks: longText(),
  attachments: list().optional(),
});

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const quote = (v: string | null) => (v ? `"${v}"` : '(empty)');

const editDetails = defineCustomWrite({
  key: 'budgetEditDetails',
  module: 'budget',
  resource: 'budget',
  page: 'Annual Budget Planning',
  plan: async ({ params, body }) => {
    const row = await db.budget.findFirst({ where: { id: params.id, deletedAt: null } });
    if (!row) throw notFound('Budget');
    if (row.status !== 'APPROVED') {
      const message = `This budget is ${statusLabel(row.status)}: Edit Details is only for an Approved budget.${['DRAFT', 'RETURNED'].includes(row.status) ? ' Edit it with the form.' : ''}`;
      throw new AppError('VALIDATION', message, { status: message });
    }
    const input = (body ?? {}) as Record<string, unknown>;
    const parsed = schema.safeParse(input);
    const fields: Record<string, string> = {};
    if (!parsed.success) for (const i of parsed.error.issues) fields[i.path.join('.')] ??= i.message;

    // Locked fields: refused when changed, ignored when sent as they are.
    const current: Record<string, unknown> = {
      budgetCode: row.budgetCode,
      financialYear: row.financialYear,
      estate: row.estate,
      budgetType: row.budgetType,
      category: row.category,
      preparationDate: isoDay(row.preparationDate),
      status: row.status,
    };
    for (const [key, label] of Object.entries(LOCKED)) {
      if (!(key in input) || key === 'lines') continue;
      const sent = input[key];
      const same =
        key === 'preparationDate' && typeof sent === 'string'
          ? sent.slice(0, 10) === current[key]
          : sent === current[key];
      if (!same) fields[key] = `${label} cannot be changed after approval.`;
    }
    if (input.lines !== undefined && input.lines !== null)
      fields.lines =
        'Budget heads change only through Budget Revision, Budget Transfer or Monthly Allocation.';

    const before = (row.attachments ?? []) as string[];
    const after = parsed.success ? (parsed.data.attachments ?? before) : before;
    const removed = before.filter((f) => !after.includes(f));
    if (removed.length)
      fields.attachments = `The files of an approved budget cannot be removed (${removed.length} missing). You can only add files.`;
    else if (parsed.success && parsed.data.attachments) {
      const unknownIds = after.filter((f) => !before.includes(f));
      if (unknownIds.length) {
        const found = await db.storedFile.count({ where: { id: { in: unknownIds } } });
        if (found !== new Set(unknownIds).size) fields.attachments = 'Upload the file again.';
      }
      if (!fields.attachments) Object.assign(fields, await attachmentProblems(after));
    }
    if (Object.keys(fields).length || !parsed.success) throw new AppError('VALIDATION', VALIDATION, fields);

    const name = parsed.data.budgetName;
    const remarks = parsed.data.remarks ?? null;
    const added = [...new Set(after.filter((f) => !before.includes(f)))];
    const addedFiles = added.length
      ? await db.storedFile.findMany({ where: { id: { in: added } }, select: { id: true, name: true } })
      : [];
    const parts: string[] = [];
    if (name !== row.budgetName) parts.push(`Budget Name: ${row.budgetName} → ${name}`);
    if (remarks !== (row.remarks ?? null)) parts.push(`Remarks: ${quote(row.remarks)} → ${quote(remarks)}`);
    if (added.length) parts.push(`${added.length} attachment${added.length === 1 ? '' : 's'} added`);

    const oldData = toJson({
      budgetName: row.budgetName,
      remarks: row.remarks ?? null,
      attachments: before,
      status: row.status,
      updatedAt: row.updatedAt,
    });
    const data = { budgetName: name, remarks, attachments: [...before, ...added] };
    const newData = {
      budgetName: name,
      remarks,
      attachments: data.attachments,
      attachmentsAdded: addedFiles.map((f) => ({ id: f.id, name: f.name })),
    };
    return {
      recordId: row.id,
      summary: `${row.budgetCode} (${row.budgetName}): edit details — ${parts.join('; ')}`,
      oldData,
      newData,
      unchanged: !parts.length,
      run: async (tx, userId, approvalId) => {
        await tx.budget.update({ where: { id: row.id }, data: { ...data, updatedBy: userId } });
        await writeHistory(tx, {
          resource: 'budget',
          recordId: row.id,
          action: 'update',
          oldData: { budgetName: row.budgetName, remarks: row.remarks ?? null, attachments: before },
          newData,
          userId,
          approvalId,
        });
      },
    };
  },
});

export const budgetDetailsRouter = Router();

budgetDetailsRouter.put('/:id/details', async (req, res) => {
  const { queued } = await runCustomWrite(
    editDetails,
    { params: { id: req.params.id }, body: req.body, action: 'update' },
    currentUserId(req),
  );
  if (queued) return void res.status(202).json(queued);
  const row = await db.budget.findUnique({
    where: { id: req.params.id },
    select: { id: true, budgetCode: true, budgetName: true, remarks: true, attachments: true, status: true },
  });
  res.json(row);
});

docsPaths['/budgets/{id}/details'] = {
  put: {
    tags: ['Budget'],
    summary:
      'Edit details of an Approved budget (budgetName, remarks, add attachments) through the approvals queue (202)',
    responses: {
      '202': { description: 'sent for approval' },
      '200': { description: 'saved (approval Off)' },
    },
  },
};
