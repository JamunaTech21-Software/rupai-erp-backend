import { createHash, randomBytes } from 'node:crypto';

import { hash, verify } from '@node-rs/argon2';

import { config } from '../../config/env.js';
import { db } from '../../lib/db.js';
import { AppError, unauthenticated } from '../../lib/errors.js';
import { writeHistory } from '../../lib/history.js';
import { newId } from '../../lib/ids.js';
import { signAccessToken } from '../../lib/jwt.js';
import { noChangesError } from '../../lib/unchanged.js';
import { fileUrl } from '../files/service.js';
import { deviceOf } from './device.js';

export interface PublicUser {
  id: string;
  name: string;
  username: string;
  email: string | null;
  /** RP1-173: the photo's file id and a link for `<img src>`; null without a photo. */
  photo: string | null;
  photoUrl: string | null;
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
  /** RP1-170: when the session ends (sign-in + SESSION_HOURS); sign in again after it. */
  sessionEndsAt: string;
  /** RP1-170: minutes without use after which the session ends. */
  idleMinutes: number;
}

const SESSION_ENDED = 'Your session has ended. Please sign in again.';
const MINUTE = 60_000;

const WRONG_LOGIN = 'Wrong username or password.';
const VALIDATION = 'Please correct the highlighted fields.';

export const hashPassword = (password: string) => hash(password);

export const toPublicUser = (u: Omit<PublicUser, 'photoUrl'>): PublicUser => ({
  id: u.id,
  name: u.name,
  username: u.username,
  email: u.email,
  photo: u.photo,
  photoUrl: u.photo ? fileUrl(u.photo) : null,
});

/** RP1-173: photo types and size. */
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
const PHOTO_PROBLEM = 'Use a JPG, PNG or WEBP image of at most 2 MB.';

/** RP1-173: sets (a stored file id) or removes (null) the signed-in user's own photo. No approval. */
export async function setPhoto(userId: string, photo: string | null): Promise<PublicUser> {
  const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
  if (photo) {
    const file = await db.storedFile.findUnique({ where: { id: photo } });
    if (!file) throw new AppError('VALIDATION', VALIDATION, { photo: 'Upload the photo again.' });
    if (!PHOTO_TYPES.includes(file.type) || file.size > PHOTO_MAX_BYTES)
      throw new AppError('VALIDATION', VALIDATION, { photo: PHOTO_PROBLEM });
  }
  if ((user.photo ?? null) === photo) throw noChangesError();
  const saved = await db.$transaction(async (tx) => {
    const next = await tx.user.update({ where: { id: userId }, data: { photo } });
    await writeHistory(tx, {
      resource: 'user',
      recordId: userId,
      action: 'update',
      oldData: { photo: user.photo },
      newData: { photo },
      userId,
    });
    return next;
  });
  return toPublicUser(saved);
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/**
 * RP1-170: tokens for a session that started at `startedAt` and ends at `endsAt`. A refresh keeps both, so
 * using the app does not make a session last longer; no access token outlives its session.
 */
async function issueTokens(
  userId: string,
  startedAt: Date,
  endsAt: Date,
  now = new Date(),
  sessionId: string | null = null,
): Promise<Tokens> {
  const refreshToken = randomBytes(32).toString('base64url');
  await db.refreshToken.create({
    data: {
      id: newId(),
      userId,
      tokenHash: sha256(refreshToken),
      startedAt,
      expiresAt: endsAt,
      createdAt: now,
      sessionId,
    },
  });
  const ttl = Math.min(
    config.ACCESS_TOKEN_TTL_MINUTES * 60,
    Math.floor((endsAt.getTime() - now.getTime()) / 1000),
  );
  return {
    accessToken: signAccessToken(userId, config.JWT_SECRET, ttl, now.getTime(), sessionId ?? undefined),
    refreshToken,
    sessionEndsAt: endsAt.toISOString(),
    idleMinutes: config.IDLE_MINUTES,
  };
}

/** The end of a session started at `startedAt`, as the settings are now. */
const sessionEnd = (startedAt: Date) => new Date(startedAt.getTime() + config.SESSION_HOURS * 60 * MINUTE);

/**
 * A refresh token not used for the access token's life plus IDLE_MINUTES means nobody used the app for at
 * least IDLE_MINUTES (while the app is in use, it refreshes once each access token runs out).
 */
const idleSince = (issuedAt: Date) =>
  new Date(issuedAt.getTime() + (config.ACCESS_TOKEN_TTL_MINUTES + config.IDLE_MINUTES) * MINUTE);

/** RP1-308 where a sign-in comes from: the request's IP and User-Agent. */
export interface Client {
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * Username or email + password. Every failure gives the same answer, so it does not reveal which was wrong.
 * RP1-308: every attempt is written to login_history (never the password); a successful one is the session.
 */
export async function login(
  username: string,
  password: string,
  client: Client = {},
): Promise<Tokens & { user: PublicUser }> {
  const login = username.trim();
  const user = await db.user.findFirst({ where: { OR: [{ username: login }, { email: login }] } });
  const reason = !user
    ? 'UNKNOWN_USER'
    : user.status !== 'active'
      ? 'INACTIVE_USER'
      : !(await verify(user.passwordHash, password))
        ? 'WRONG_PASSWORD'
        : null;
  const now = new Date();
  const userAgent = client.userAgent ? client.userAgent.slice(0, 500) : null;
  const attempt = {
    id: newId(),
    userId: user?.id ?? null,
    username: login.slice(0, 191),
    ip: client.ip ? client.ip.replace(/^::ffff:/, '').slice(0, 45) : null,
    userAgent,
    ...deviceOf(userAgent),
    loginAt: now,
  };
  if (reason || !user) {
    await db.loginHistory.create({ data: { ...attempt, result: 'FAILED', failureReason: reason } });
    throw unauthenticated(WRONG_LOGIN);
  }
  const endsAt = sessionEnd(now);
  await db.$transaction([
    db.user.update({ where: { id: user.id }, data: { lastLoginAt: now } }),
    db.loginHistory.create({
      data: { ...attempt, result: 'SUCCESS', sessionEndsAt: endsAt, lastActivityAt: now },
    }),
  ]);
  return { ...(await issueTokens(user.id, now, endsAt, now, attempt.id)), user: toPublicUser(user) };
}

/** RP1-308 closes a session's history row (once). */
async function endSession(sessionId: string | null, endedBy: 'LOGOUT' | 'EXPIRED', at: Date) {
  if (!sessionId) return;
  await db.loginHistory.updateMany({
    where: { id: sessionId, endedAt: null },
    data: { endedAt: at, endedBy },
  });
}

/** A valid refresh token is used up and replaced (rotation). */
export async function refresh(refreshToken: string): Promise<Tokens> {
  const row = await db.refreshToken.findUnique({
    where: { tokenHash: sha256(refreshToken) },
    include: { user: true },
  });
  const now = new Date();
  if (!row || row.revokedAt) throw unauthenticated(SESSION_ENDED);
  // The earlier of the saved end and the end under today's settings (SESSION_HOURS may have been lowered).
  const endsAt = new Date(Math.min(row.expiresAt.getTime(), sessionEnd(row.startedAt).getTime()));
  // Used up either way: an ended session's token cannot be tried again.
  await db.refreshToken.update({ where: { id: row.id }, data: { revokedAt: now } });
  if (endsAt <= now || idleSince(row.createdAt) <= now || row.user.status !== 'active') {
    await endSession(row.sessionId, 'EXPIRED', now);
    throw unauthenticated(SESSION_ENDED);
  }
  if (row.sessionId)
    await db.loginHistory.updateMany({ where: { id: row.sessionId }, data: { lastActivityAt: now } });
  return issueTokens(row.userId, row.startedAt, endsAt, now, row.sessionId);
}

export async function logout(refreshToken: string): Promise<void> {
  const now = new Date();
  const row = await db.refreshToken.findUnique({
    where: { tokenHash: sha256(refreshToken) },
    select: { sessionId: true },
  });
  await db.refreshToken.updateMany({
    where: { tokenHash: sha256(refreshToken), revokedAt: null },
    data: { revokedAt: now },
  });
  await endSession(row?.sessionId ?? null, 'LOGOUT', now);
}

/** RP1-308 a session ended by logout or a forced logout: its access tokens stop working at once. */
export async function sessionEnded(sessionId: string) {
  const row = await db.loginHistory.findUnique({ where: { id: sessionId }, select: { endedBy: true } });
  return row?.endedBy === 'LOGOUT' || row?.endedBy === 'FORCED';
}

export async function findActiveUser(id: string): Promise<PublicUser | undefined> {
  const user = await db.user.findUnique({ where: { id } });
  return user && user.status === 'active' ? toPublicUser(user) : undefined;
}
