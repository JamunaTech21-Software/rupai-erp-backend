import { Router } from 'express';

import { config } from '../../config/env.js';
import { docsPaths } from '../../docs/openapi.js';
import { db } from '../../lib/db.js';
import { AppError, notFound } from '../../lib/errors.js';
import { exportFormat, sendExport } from '../../lib/export.js';
import { logger } from '../../lib/logger.js';
import { currentUserId } from '../../lib/resource.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { DEVICE_TYPES } from './device.js';

/**
 * RP1-308 Login History (no design, decision 2026-12-09): `/login-history`. Every sign-in attempt with IP and
 * device; a successful one is a session (Active, Logged Out, Expired or Forced Logout). Active sessions can be
 * ended (Force Logout: its tokens stop at once). No roles in Phase 1: any signed-in user, like other pages.
 */
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const RESULTS = [
  { value: 'SUCCESS', label: 'Success' },
  { value: 'FAILED', label: 'Failed' },
];
const REASONS = [
  { value: 'UNKNOWN_USER', label: 'Unknown user' },
  { value: 'WRONG_PASSWORD', label: 'Wrong password' },
  { value: 'INACTIVE_USER', label: 'Inactive user' },
];
const STATUSES = [
  { value: 'ACTIVE', label: 'Active' },
  { value: 'LOGOUT', label: 'Logged Out' },
  { value: 'EXPIRED', label: 'Expired' },
  { value: 'FORCED', label: 'Forced Logout' },
  { value: 'FAILED', label: 'Failed' },
];
type Option = { value: string; label: string };
const labelIn = (list: Option[], v: unknown) => list.find((o) => o.value === v)?.label ?? null;
const numbered = (list: Option[]) => list.map((o, i) => ({ id: i + 1, ...o }));
const q = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** A refresh token still usable: not used up, inside the session, not idle. */
const liveToken = (now: Date): Prisma.RefreshTokenWhereInput => ({
  revokedAt: null,
  expiresAt: { gt: now },
  createdAt: {
    gt: new Date(now.getTime() - (config.ACCESS_TOKEN_TTL_MINUTES + config.IDLE_MINUTES) * MINUTE),
  },
  sessionId: { not: null },
});
async function liveSessions(now = new Date(), ids?: string[]) {
  const rows = await db.refreshToken.findMany({
    where: { ...liveToken(now), ...(ids ? { sessionId: { in: ids } } : {}) },
    select: { sessionId: true },
  });
  return new Set(rows.map((r) => r.sessionId).filter((v): v is string => Boolean(v)));
}
/** When a session with no live token ended: its end or its idle time, whichever came first. */
const expiredAt = (r: { sessionEndsAt: Date | null; lastActivityAt: Date | null; loginAt: Date }) => {
  const idle = new Date(
    (r.lastActivityAt ?? r.loginAt).getTime() +
      (config.ACCESS_TOKEN_TTL_MINUTES + config.IDLE_MINUTES) * MINUTE,
  );
  return r.sessionEndsAt && r.sessionEndsAt < idle ? r.sessionEndsAt : idle;
};

type Row = Prisma.LoginHistoryGetPayload<{ include: { user: { select: { name: true; username: true } } } }>;

function present(r: Row, live: Set<string>, now: Date, current?: string) {
  const status = r.result === 'FAILED' ? 'FAILED' : (r.endedBy ?? (live.has(r.id) ? 'ACTIVE' : 'EXPIRED'));
  const endedAt = r.endedAt ?? (status === 'EXPIRED' ? expiredAt(r) : null);
  const end = status === 'ACTIVE' ? now : endedAt;
  return {
    id: r.id,
    userId: r.userId,
    userName: r.user?.name ?? null,
    username: r.username,
    result: r.result,
    resultLabel: labelIn(RESULTS, r.result),
    failureReason: r.failureReason,
    failureReasonLabel: labelIn(REASONS, r.failureReason),
    ip: r.ip,
    browser: r.browser,
    os: r.os,
    deviceType: r.deviceType,
    deviceTypeLabel: labelIn(DEVICE_TYPES, r.deviceType),
    userAgent: r.userAgent,
    loginAt: r.loginAt,
    lastActivityAt: r.lastActivityAt,
    sessionEndsAt: r.sessionEndsAt,
    endedAt,
    status,
    statusLabel: labelIn(STATUSES, status),
    /** Minutes signed in (to now while Active); null for a failed attempt. */
    durationMinutes:
      r.result === 'SUCCESS' && end
        ? Math.max(0, Math.round((end.getTime() - r.loginAt.getTime()) / MINUTE))
        : null,
    current: !!current && current === r.id,
    canForceLogout: status === 'ACTIVE' && current !== r.id,
  };
}

/** A YYYY-MM-DD day in Dhaka (UTC+6) → its start as a Date. */
const dhakaDay = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T00:00:00+06:00`) : null);
const todayDhaka = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });

async function whereOf(query: Record<string, unknown>, userId?: string) {
  const and: Prisma.LoginHistoryWhereInput[] = [];
  const fields: Record<string, string> = {};
  if (userId) and.push({ userId });
  else if (q(query.user)) and.push({ userId: q(query.user) });
  const result = q(query.result).toUpperCase();
  if (result) {
    if (!RESULTS.some((r) => r.value === result)) fields.result = 'Use SUCCESS or FAILED.';
    else and.push({ result });
  }
  const type = q(query.deviceType).toUpperCase();
  if (type) {
    if (!DEVICE_TYPES.some((d) => d.value === type)) fields.deviceType = 'Select a value from the list.';
    else and.push({ deviceType: type });
  }
  if (q(query.ip)) and.push({ ip: { contains: q(query.ip) } });
  const from = q(query.dateFrom);
  const to = q(query.dateTo);
  if (from && !dhakaDay(from)) fields.dateFrom = 'Send a date as YYYY-MM-DD.';
  if (to && !dhakaDay(to)) fields.dateTo = 'Send a date as YYYY-MM-DD.';
  const fromDay = from ? dhakaDay(from) : null;
  const toDay = to ? dhakaDay(to) : null;
  if (fromDay && toDay && fromDay > toDay) fields.dateTo = 'The end date cannot be before the start date.';
  if (fromDay) and.push({ loginAt: { gte: fromDay } });
  if (toDay) and.push({ loginAt: { lt: new Date(toDay.getTime() + DAY) } });
  const term = q(query.search);
  if (term)
    and.push({
      OR: [
        { username: { contains: term } },
        { ip: { contains: term } },
        { browser: { contains: term } },
        { os: { contains: term } },
        { user: { name: { contains: term } } },
      ],
    });
  // Status: SUCCESS sessions by how they ended (ACTIVE / EXPIRED read live tokens).
  const status = q(query.status).toUpperCase();
  if (status) {
    if (!STATUSES.some((s) => s.value === status)) fields.status = 'Select a value from the list.';
    else if (status === 'FAILED') and.push({ result: 'FAILED' });
    else if (status === 'LOGOUT' || status === 'FORCED') and.push({ endedBy: status });
    else {
      const live = [...(await liveSessions())];
      and.push({ result: 'SUCCESS' });
      if (status === 'ACTIVE') and.push({ id: { in: live }, endedAt: null });
      else and.push({ OR: [{ endedBy: 'EXPIRED' }, { endedAt: null, id: { notIn: live } }] });
    }
  }
  if (Object.keys(fields).length)
    throw new AppError('VALIDATION', 'Please correct the highlighted fields.', fields);
  return { AND: and };
}

const include = { user: { select: { name: true, username: true } } } as const;

async function listOf(query: Record<string, unknown>, sessionId?: string, userId?: string) {
  const page = Math.max(1, Number.parseInt(q(query.page), 10) || 1);
  const perPage = Math.min(100, Math.max(1, Number.parseInt(q(query.perPage), 10) || 10));
  const where = await whereOf(query, userId);
  const [total, rows] = await Promise.all([
    db.loginHistory.count({ where }),
    db.loginHistory.findMany({
      where,
      include,
      orderBy: [{ loginAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * perPage,
      take: perPage,
    }),
  ]);
  const now = new Date();
  const live = await liveSessions(
    now,
    rows.map((r) => r.id),
  );
  return {
    data: rows.map((r) => present(r, live, now, sessionId)),
    meta: { page, perPage, total, totalPages: Math.max(1, Math.ceil(total / perPage)) },
  };
}

export const loginHistoryRouter = Router();

loginHistoryRouter.get('/filter-options', async (_req, res) => {
  const users = await db.user.findMany({
    where: { loginHistory: { some: {} } },
    select: { id: true, name: true, username: true },
    orderBy: { name: 'asc' },
  });
  res.json({
    results: numbered(RESULTS),
    statuses: numbered(STATUSES),
    deviceTypes: numbered(DEVICE_TYPES),
    failureReasons: numbered(REASONS),
    users: users.map((u, i) => ({ id: i + 1, value: u.id, label: `${u.name} (${u.username})` })),
  });
});

loginHistoryRouter.get('/summary', async (_req, res) => {
  const start = dhakaDay(todayDhaka()) ?? new Date();
  const today = { loginAt: { gte: start } };
  const [success, failed, ips, live] = await Promise.all([
    db.loginHistory.count({ where: { ...today, result: 'SUCCESS' } }),
    db.loginHistory.count({ where: { ...today, result: 'FAILED' } }),
    db.loginHistory.findMany({
      where: { ...today, ip: { not: null } },
      select: { ip: true },
      distinct: ['ip'],
    }),
    liveSessions(),
  ]);
  const active = await db.loginHistory.count({ where: { id: { in: [...live] }, endedAt: null } });
  res.json({
    loginsToday: success,
    failedToday: failed,
    activeSessions: active,
    distinctIpsToday: ips.length,
  });
});

loginHistoryRouter.get('/export', async (req, res) => {
  const format = exportFormat(req.query.format);
  const where = await whereOf(req.query);
  const rows = await db.loginHistory.findMany({
    where,
    include,
    orderBy: [{ loginAt: 'desc' }, { id: 'desc' }],
    take: 10_000,
  });
  const now = new Date();
  const live = await liveSessions(
    now,
    rows.map((r) => r.id),
  );
  const time = (v: unknown) =>
    v instanceof Date ? v.toLocaleString('en-GB', { timeZone: 'Asia/Dhaka', hour12: false }) : '';
  await sendExport(res, format, {
    fileName: 'login-history',
    sheet: 'Login History',
    rows: rows.map((r) => present(r, live, now)),
    columns: [
      { header: 'SL', value: (_r, i) => i + 1, width: 6 },
      { header: 'Login Time', value: (r) => time(r.loginAt), width: 20 },
      { header: 'User', value: (r) => r.userName ?? '', width: 22 },
      { header: 'Username Typed', value: (r) => r.username, width: 22 },
      { header: 'Result', value: (r) => r.resultLabel, width: 10 },
      { header: 'Reason', value: (r) => r.failureReasonLabel, width: 16 },
      { header: 'Status', value: (r) => r.statusLabel, width: 14 },
      { header: 'IP', value: (r) => r.ip, width: 16 },
      { header: 'Browser', value: (r) => r.browser, width: 18 },
      { header: 'OS', value: (r) => r.os, width: 16 },
      { header: 'Device', value: (r) => r.deviceTypeLabel, width: 10 },
      { header: 'Ended', value: (r) => time(r.endedAt), width: 20 },
      { header: 'Minutes', value: (r) => r.durationMinutes, width: 9 },
    ],
  });
});

/** The signed-in user's own history (Profile). */
loginHistoryRouter.get('/me', async (req, res) => {
  res.json(await listOf(req.query, req.sessionId, currentUserId(req)));
});

/** Sessions signed in now, newest first. */
loginHistoryRouter.get('/active', async (req, res) => {
  const now = new Date();
  const live = await liveSessions(now);
  const rows = await db.loginHistory.findMany({
    where: { id: { in: [...live] }, endedAt: null, result: 'SUCCESS' },
    include,
    orderBy: { loginAt: 'desc' },
  });
  res.json(rows.map((r) => present(r, live, now, req.sessionId)));
});

loginHistoryRouter.get('/', async (req, res) => {
  res.json(await listOf(req.query, req.sessionId));
});

loginHistoryRouter.get('/:id', async (req, res) => {
  const row = await db.loginHistory.findUnique({ where: { id: req.params.id }, include });
  if (!row) throw notFound('Login history');
  const now = new Date();
  res.json(present(row, await liveSessions(now, [row.id]), now, req.sessionId));
});

/** Ends an Active session at once: its refresh tokens are revoked and its access tokens refused. */
loginHistoryRouter.post('/:id/force-logout', async (req, res) => {
  const row = await db.loginHistory.findUnique({ where: { id: req.params.id }, include });
  if (!row) throw notFound('Login history');
  const now = new Date();
  const live = await liveSessions(now, [row.id]);
  const refuse = (message: string) => {
    throw new AppError('VALIDATION', message, { id: message });
  };
  if (row.result !== 'SUCCESS' || row.endedAt || !live.has(row.id)) refuse('This session is not active.');
  if (req.sessionId === row.id) refuse('This is your own session: use Log out instead.');
  const userId = currentUserId(req);
  await db.$transaction([
    db.refreshToken.updateMany({ where: { sessionId: row.id, revokedAt: null }, data: { revokedAt: now } }),
    db.loginHistory.update({
      where: { id: row.id },
      data: { endedAt: now, endedBy: 'FORCED', endedByUser: userId },
    }),
  ]);
  const saved = await db.loginHistory.findUniqueOrThrow({ where: { id: row.id }, include });
  res.json(present(saved, new Set(), now, req.sessionId));
});

// ---- Hourly: stamp expired sessions, delete rows older than LOGIN_HISTORY_DAYS -------------------------------

export async function tidyLoginHistory(now = new Date()) {
  const open = await db.loginHistory.findMany({
    where: { result: 'SUCCESS', endedAt: null },
    select: { id: true, loginAt: true, lastActivityAt: true, sessionEndsAt: true },
  });
  const live = await liveSessions(
    now,
    open.map((r) => r.id),
  );
  let expired = 0;
  for (const r of open)
    if (!live.has(r.id)) {
      await db.loginHistory.updateMany({
        where: { id: r.id, endedAt: null },
        data: { endedAt: expiredAt(r), endedBy: 'EXPIRED' },
      });
      expired += 1;
    }
  const { count: deleted } = await db.loginHistory.deleteMany({
    where: { loginAt: { lt: new Date(now.getTime() - config.LOGIN_HISTORY_DAYS * DAY) } },
  });
  return { expired, deleted };
}

let timer: NodeJS.Timeout | undefined;
export function startLoginHistoryJob() {
  if (timer) return;
  const pass = () =>
    tidyLoginHistory().then(
      (r) => (r.expired || r.deleted) && logger.info(r, 'login history tidied'),
      (err: unknown) => logger.error({ err }, 'login history tidy failed'),
    );
  void pass();
  timer = setInterval(() => void pass(), 60 * MINUTE);
  timer.unref();
}

const get = (summary: string) => ({
  get: { tags: ['Login History'], summary, responses: { '200': { description: 'ok' } } },
});
docsPaths['/login-history'] = get(
  'RP1-308 list: ?page&perPage&search&user&result&status&deviceType&ip&dateFrom&dateTo (Dhaka days)',
);
docsPaths['/login-history/summary'] = get('Logins and failed today, active sessions, distinct IPs today');
docsPaths['/login-history/filter-options'] = get('Results, statuses, device types, reasons, users');
docsPaths['/login-history/export'] = get('?format=xlsx|csv with the list filters');
docsPaths['/login-history/me'] = get("The signed-in user's own history");
docsPaths['/login-history/active'] = get('Active sessions');
docsPaths['/login-history/{id}'] = get('One attempt / session');
docsPaths['/login-history/{id}/force-logout'] = {
  post: {
    tags: ['Login History'],
    summary: 'End an Active session at once (not your own)',
    responses: { '200': { description: 'the session, Forced Logout' } },
  },
};
