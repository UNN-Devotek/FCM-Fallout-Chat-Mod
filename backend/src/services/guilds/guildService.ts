/**
 * Guild system: every database rule for guilds lives here so the REST
 * controller, the staff tools, the WebSocket layer, `/c`, account merge and the
 * activity job share one implementation.
 *
 * Spec: docs/product/guilds.md. Pure rules (limits, tag/name checks, rank
 * permissions, ranking) are in ./guildPolicy.
 */
import { v4 as uuidv4 } from 'uuid';
import prisma from '../../config/prisma';
import logger from '../../config/logger';
import {
  bindRequiredTransactionClient,
  isPrismaAtomicRefusal,
  runRequiredBundle,
  runRequiredLookup,
  runRequiredMutation,
  runRequiredTransaction,
} from '../../lib/requiredEffects';
import { findProhibitedPhrase } from '../autoModService';
import { buildAvatarUrl } from '../avatarService';
import { getBlockedIds } from '../blockService';
import { refreshCosmeticsFor } from '../cosmetics/cosmeticsService';
import { notifyHudGuildStatus } from '../relay/hudGuildMessages';
import {
  BASE_RESERVED_GUILD_TAGS,
  DAY_MS,
  DEFAULT_GUILD_COLOR,
  GUILD_ACTIVITY_TOUCH_MS,
  GUILD_APPLICATION_MESSAGE_MAX,
  GUILD_DESCRIPTION_MAX,
  GUILD_DIRECTORY_ORDER,
  GUILD_GM_MAX_MEMBERS,
  GUILD_INVITE_EXPIRY_DAYS,
  GUILD_MASTER_INACTIVE_DAYS,
  GUILD_MAX_PENDING_APPLICATIONS,
  GUILD_MIN_MAX_MEMBERS,
  GUILD_MOTD_MAX,
  GUILD_NAME_HOLD_DAYS,
  GUILD_RECRUITMENT_MODES,
  GUILD_STAFF_MAX_MEMBERS,
  TAG_REJECTION_MESSAGES,
  accountOldEnough,
  canKick,
  canLeave,
  canManageRecruits,
  canSetMotd,
  checkGuildNameFormat,
  checkGuildTag,
  isGuildMaster,
  isMasterInactive,
  isValidGuildColor,
  normalizeGuildTag,
  resolveGuildColor,
  tagChangeAllowance,
  type GuildRank,
  type GuildRecruitment,
} from './guildPolicy';

// ── Errors ────────────────────────────────────────────────────────────────────

/**
 * A refusal with an HTTP status; controllers turn it into RFC 7807. `code` is a
 * stable machine reason (for example `tag_taken`, `guild_full`) that clients map
 * to their own wording; the message stays the human-readable `detail`.
 */
export class GuildError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'GuildError';
    this.status = status;
    if (code) this.code = code;
  }
}

/** Only a refusal thrown by our own transaction callback (or a definite
 * constraint refusal) proves the SQL transaction rolled back. */
function isGuildRollback(error: unknown): boolean {
  return error instanceof GuildError || isPrismaAtomicRefusal(error);
}

function isUniqueViolation(error: unknown, column?: string): boolean {
  if (!error || typeof error !== 'object') return false;
  const value = error as { code?: unknown; meta?: { target?: unknown; driverAdapterError?: { cause?: { constraint?: { fields?: unknown } } } } };
  if (value.code !== 'P2002') return false;
  if (!column) return true;
  const target = value.meta?.target ?? value.meta?.driverAdapterError?.cause?.constraint?.fields;
  const text = Array.isArray(target) ? target.join(',') : String(target ?? '');
  return text.includes(column);
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMBLEM_URL_RE = /^\/party-images\/[0-9a-f-]{36}\.(?:jpg|png|gif|webp|bmp|avif)$/i;
const RESERVED_TAGS_SETTING = 'guild_reserved_tags';

// ── WebSocket bridge (lazy: handlers.ts pulls in the whole WS layer) ─────────

type HandlersModule = typeof import('../../websocket/handlers');
function handlers(): Partial<HandlersModule> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('../../websocket/handlers') as HandlersModule;
  } catch {
    return {};
  }
}

const NAME_SELECT = {
  id: true, username: true, chatName: true, discordId: true, discordUsername: true,
  discordDisplayName: true, steamDisplayName: true, installToken: true,
} as const;

type NameRow = {
  id?: string; username: string; chatName?: string | null; discordId?: string | null; discordUsername: string | null;
  discordDisplayName?: string | null; steamDisplayName?: string | null; installToken: string;
};

export function displayNameOf(user: NameRow | null | undefined): string {
  if (!user) return 'Unknown';
  const resolve = handlers().resolveDisplayName;
  if (typeof resolve === 'function') return resolve(user);
  return user.chatName?.trim() || user.discordDisplayName || user.discordUsername || user.username;
}

/** Fan a guild event out to the given users (local sockets plus Redis relay). */
export function notifyUsers(userIds: string[], payload: { type: string; payload: Record<string, unknown> }): void {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (ids.length === 0) return;
  // In-game HUDs on this instance refresh their guild marker (other instances use the broadcast).
  notifyHudGuildStatus(ids, payload.type);
  const broadcastToUsers = handlers().broadcastToUsers;
  if (typeof broadcastToUsers !== 'function') return;
  broadcastToUsers(payload, ids).catch((err: unknown) => {
    logger.warn({ err, type: payload.type }, '[guilds] event fan-out failed (non-fatal)');
  });
}

/** Re-resolve name decoration (guild tag/colour) and push user:identity_updated. */
function refreshIdentities(userIds: string[]): void {
  refreshCosmeticsFor(userIds).catch((err: unknown) => {
    logger.warn({ err }, '[guilds] cosmetics refresh failed (non-fatal)');
  });
}

/** Recipients for a guild fan-out. Required discovery: a failed lookup fails the publication. */
async function memberIdsOf(guildId: string): Promise<string[]> {
  const rows = await runRequiredLookup('publication', 'guild:member-discovery', () => prisma.guildMember.findMany({
    where: { guildId }, select: { userId: true },
  }), 'required');
  return rows.map(row => row.userId);
}

async function leaderIdsOf(guildId: string): Promise<string[]> {
  const rows = await runRequiredLookup('publication', 'guild:leader-discovery', () => prisma.guildMember.findMany({
    where: { guildId, rank: { in: ['master', 'officer'] } },
    select: { userId: true },
  }), 'required');
  return rows.map(row => row.userId);
}

async function audit(action: string, actorId: string | null, guildId: string, metadata: Record<string, unknown> = {}): Promise<void> {
  await runRequiredMutation('audit', '7c7c75b05cd054b05869b2f0', { stage: 'audit-write-unconfirmed', action, guildId }, () => prisma.auditLog.create({
    data: { actorId, action, targetId: guildId, targetType: 'guild', metadata: metadata as object },
  }));
}

// ── Reserved tags (base list + runtime extension in system settings) ──────────

export async function getReservedTagExtras(): Promise<string[]> {
  try {
    const row = await prisma.moderationSetting.findUnique({ where: { key: RESERVED_TAGS_SETTING } });
    if (!row) return [];
    const parsed = JSON.parse(row.value);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string').map(normalizeGuildTag) : [];
  } catch (err) {
    logger.warn({ err }, '[guilds] reserved tag setting unreadable; using base list');
    return [];
  }
}

export async function getReservedTags(): Promise<string[]> {
  return [...new Set([...BASE_RESERVED_GUILD_TAGS, ...await getReservedTagExtras()])];
}

export async function setReservedTagExtras(actorId: string | null, raw: unknown): Promise<string[]> {
  return runRequiredBundle('domain', 'guildService:reserved-tags', async () => {
    if (!Array.isArray(raw) || raw.length > 500) throw new GuildError(400, 'tags must be an array of up to 500 entries.');
    const tags = [...new Set(raw.map(value => (typeof value === 'string' ? normalizeGuildTag(value) : '')))];
    if (tags.some(tag => !/^[A-Z0-9]{1,8}$/.test(tag))) throw new GuildError(400, 'Each reserved tag must be 1-8 letters or digits.');
    const value = JSON.stringify(tags.sort());
    await runRequiredMutation('domain', 'c82ec991d65ec36e21114504', { stage: 'primary-write-unconfirmed', key: RESERVED_TAGS_SETTING }, () => prisma.moderationSetting.upsert({
      where: { key: RESERVED_TAGS_SETTING },
      create: { key: RESERVED_TAGS_SETTING, value },
      update: { value },
    }));
    await runRequiredMutation('audit', 'bcd8daf2c024b5be777f92e0', { stage: 'audit-write-unconfirmed', action: 'guild_reserved_tags_update' }, () => prisma.auditLog.create({
      data: { actorId, action: 'guild_reserved_tags_update', targetType: 'guild', metadata: { count: tags.length } },
    }));
    return tags;
  });
}

// ── Validation helpers that need the database ─────────────────────────────────

async function assertNoProfanity(field: string, text: string | null | undefined): Promise<void> {
  if (!text) return;
  if (await findProhibitedPhrase(text)) throw new GuildError(400, `The ${field} contains a prohibited word or phrase.`, field === 'guild name' ? 'name_blocked' : 'text_blocked');
}

/** Name format, profanity, live uniqueness and the 30-day hold. */
export async function validateGuildName(raw: unknown, excludeGuildId?: string, now = new Date()): Promise<{ name: string; normalized: string }> {
  const format = checkGuildNameFormat(raw);
  if (!format.ok) {
    throw new GuildError(400, format.reason === 'name_length'
      ? 'Guild names are 3-24 characters.'
      : format.reason === 'name_characters' ? 'The guild name contains characters that are not allowed.' : 'A guild name is required.', format.reason);
  }
  await assertNoProfanity('guild name', format.name);
  const taken = await prisma.guild.findFirst({ where: { nameNormalized: format.normalized, ...(excludeGuildId ? { id: { not: excludeGuildId } } : {}) }, select: { id: true } });
  if (taken) throw new GuildError(409, 'Another guild already uses that name.', 'name_taken');
  const held = await prisma.guildNameHold.findFirst({ where: { nameNormalized: format.normalized, releasedAt: { gt: now }, ...(excludeGuildId ? { guildId: { not: excludeGuildId } } : {}) }, select: { id: true } });
  if (held) throw new GuildError(409, 'That name belonged to a recently disbanded guild and cannot be reused yet.', 'name_held');
  return { name: format.name, normalized: format.normalized };
}

/** All five tag moderation steps (format, reserved, blocklist, prohibited phrases, uniqueness/hold). */
export async function validateGuildTag(raw: unknown, excludeGuildId?: string, now = new Date()): Promise<string> {
  const result = await checkGuildTag(raw, { reserved: await getReservedTags(), findProhibitedPhrase });
  if (!result.ok) throw new GuildError(400, TAG_REJECTION_MESSAGES[result.reason], result.reason);
  const taken = await prisma.guild.findFirst({ where: { tagNormalized: result.tag, ...(excludeGuildId ? { id: { not: excludeGuildId } } : {}) }, select: { id: true } });
  if (taken) throw new GuildError(409, TAG_REJECTION_MESSAGES.tag_taken, 'tag_taken');
  const held = await prisma.guildNameHold.findFirst({ where: { tagNormalized: result.tag, releasedAt: { gt: now }, ...(excludeGuildId ? { guildId: { not: excludeGuildId } } : {}) }, select: { id: true } });
  if (held) throw new GuildError(409, TAG_REJECTION_MESSAGES.tag_held, 'tag_held');
  return result.tag;
}

function parseOptionalText(raw: unknown, max: number, field: string): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'string') throw new GuildError(400, `${field} must be a string.`);
  const text = raw.trim();
  if (text.length > max) throw new GuildError(400, `${field} is limited to ${max} characters.`);
  return text || null;
}

function parseRecruitment(raw: unknown): GuildRecruitment | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !GUILD_RECRUITMENT_MODES.includes(raw as GuildRecruitment)) {
    throw new GuildError(400, 'recruitment must be open, apply or invite.');
  }
  return raw as GuildRecruitment;
}

/** Create, join, apply and accept share one eligibility gate. */
async function assertEligible(userId: string, action: 'create' | 'join', now: Date): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { createdAt: true, isBanned: true, isMuted: true, muteExpiresAt: true, discordId: true },
  });
  if (!user) throw new GuildError(404, 'User not found.');
  if (user.isBanned) throw new GuildError(403, 'Banned accounts cannot join guilds.', 'not_eligible');
  if (!accountOldEnough(user.createdAt, now)) throw new GuildError(403, 'Your account must be at least 3 days old to use guilds.', 'not_eligible');
  if (action === 'create') {
    if (!user.discordId) throw new GuildError(403, 'Link your Discord account before creating a guild.', 'not_eligible');
    const muted = user.isMuted && (!user.muteExpiresAt || user.muteExpiresAt.getTime() > now.getTime());
    if (muted) throw new GuildError(403, 'Muted accounts cannot create guilds.', 'not_eligible');
  }
}

// ── Lookups ───────────────────────────────────────────────────────────────────

export async function getMembership(userId: string) {
  if (!userId) return null;
  const row = await prisma.guildMember.findUnique({ where: { userId }, include: { guild: true } });
  if (!row || row.guild.disbandedAt) return null;
  return row;
}

async function loadLiveGuild(guildId: string) {
  if (!UUID_RE.test(guildId)) throw new GuildError(404, 'Guild not found.', 'guild_not_found');
  const guild = await prisma.guild.findUnique({ where: { id: guildId } });
  if (!guild || guild.disbandedAt) throw new GuildError(404, 'Guild not found.', 'guild_not_found');
  return guild;
}

async function requireRank(guildId: string, userId: string) {
  const membership = await getMembership(userId);
  if (!membership || membership.guildId !== guildId) throw new GuildError(403, 'You are not a member of this guild.', 'not_member');
  return membership;
}

type GuildRow = NonNullable<Awaited<ReturnType<typeof prisma.guild.findUnique>>>;

export function serializeGuild(guild: GuildRow, opts: { includeMotd?: boolean } = {}, now = new Date()) {
  const tagAllowance = tagChangeAllowance(guild.tagChangeTimes, guild.tagChangedAt, now);
  return {
    id: guild.id,
    name: guild.name,
    tag: guild.tag ?? null,
    color: guild.colorPresetId,
    colorHex: resolveGuildColor(guild.colorPresetId),
    description: guild.description ?? null,
    ...(opts.includeMotd ? { motd: guild.motd ?? null } : {}),
    emblemUrl: guild.emblemUrl ?? null,
    recruitment: guild.recruitment,
    memberCount: guild.memberCount,
    maxMembers: guild.maxMembers,
    activeMembers7d: guild.activeMembers7d,
    messages7d: guild.messages7d,
    activityScore: guild.activityScore,
    // Overlay 1.4.5 and older lock the tag field for 30 days after `tagChangedAt`,
    // so it carries the change that holds the lock (null while changes remain).
    tagChangedAt: tagAllowance.nextChangeAt ? tagAllowance.recent[0].toISOString() : null,
    tagChangesLeft: tagAllowance.changesLeft,
    nextTagChangeAt: tagAllowance.nextChangeAt ? tagAllowance.nextChangeAt.toISOString() : null,
    createdAt: guild.createdAt.toISOString(),
  };
}

// ── Directory ─────────────────────────────────────────────────────────────────

export async function listDirectory(params: { q?: unknown; recruitment?: unknown; cursor?: unknown; limit?: unknown }) {
  const limit = Math.min(Math.max(parseInt(String(params.limit ?? '30'), 10) || 30, 1), 100);
  const offset = Math.min(Math.max(parseInt(String(params.cursor ?? '0'), 10) || 0, 0), 10_000);
  const q = typeof params.q === 'string' ? params.q.trim().slice(0, 40) : '';
  const recruitment = typeof params.recruitment === 'string' && GUILD_RECRUITMENT_MODES.includes(params.recruitment as GuildRecruitment)
    ? params.recruitment as GuildRecruitment : undefined;
  const rows = await prisma.guild.findMany({
    where: {
      disbandedAt: null,
      ...(recruitment ? { recruitment } : {}),
      ...(q ? { OR: [{ name: { contains: q, mode: 'insensitive' as const } }, { tagNormalized: { startsWith: q.toUpperCase() } }] } : {}),
    },
    orderBy: GUILD_DIRECTORY_ORDER,
    skip: offset,
    take: limit + 1,
  });
  const page = rows.slice(0, limit);
  return {
    guilds: page.map(guild => serializeGuild(guild)),
    nextCursor: rows.length > limit ? String(offset + limit) : null,
  };
}

/** Caller's guild, rank, pending invites and pending applications. */
export async function getMyGuild(userId: string, now = new Date()) {
  const membership = await getMembership(userId);
  const expiry = new Date(now.getTime() - GUILD_INVITE_EXPIRY_DAYS * DAY_MS);
  const [invites, applications] = await Promise.all([
    prisma.guildInvite.findMany({
      where: { inviteeId: userId, status: 'pending', createdAt: { gt: expiry }, guild: { disbandedAt: null } },
      include: { guild: { select: { name: true, tag: true, colorPresetId: true } }, inviter: { select: NAME_SELECT } },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.guildApplication.findMany({
      where: { applicantId: userId, status: 'pending', createdAt: { gt: expiry }, guild: { disbandedAt: null } },
      include: { guild: { select: { name: true, tag: true } } },
      orderBy: { createdAt: 'desc' },
    }),
  ]);
  let pendingApplicationCount = 0;
  if (membership && canManageRecruits(membership.rank as GuildRank)) {
    pendingApplicationCount = await prisma.guildApplication.count({
      where: { guildId: membership.guildId, status: 'pending', createdAt: { gt: expiry } },
    });
  }
  return {
    guild: membership ? serializeGuild(membership.guild, { includeMotd: true }) : null,
    rank: membership ? membership.rank : null,
    joinedAt: membership ? membership.joinedAt.toISOString() : null,
    pendingApplicationCount,
    invites: invites.map(invite => ({
      id: invite.id,
      guildId: invite.guildId,
      guildName: invite.guild.name,
      guildTag: invite.guild.tag ?? null,
      guildColorHex: resolveGuildColor(invite.guild.colorPresetId),
      inviterName: displayNameOf(invite.inviter),
      createdAt: invite.createdAt.toISOString(),
    })),
    applications: applications.map(application => ({
      id: application.id,
      guildId: application.guildId,
      guildName: application.guild.name,
      guildTag: application.guild.tag ?? null,
      createdAt: application.createdAt.toISOString(),
    })),
  };
}

export async function getGuildProfile(guildId: string, viewerId: string | null, opts: { staff?: boolean } = {}) {
  if (!UUID_RE.test(guildId)) throw new GuildError(404, 'Guild not found.', 'guild_not_found');
  const guild = await prisma.guild.findUnique({ where: { id: guildId } });
  if (!guild || (guild.disbandedAt && !opts.staff)) throw new GuildError(404, 'Guild not found.', 'guild_not_found');
  const membership = viewerId ? await getMembership(viewerId) : null;
  const isMember = !!membership && membership.guildId === guildId;
  const master = guild.masterId ? await prisma.user.findUnique({ where: { id: guild.masterId }, select: NAME_SELECT }) : null;
  return {
    ...serializeGuild(guild, { includeMotd: isMember || opts.staff }),
    masterName: master ? displayNameOf(master) : null,
    viewerRank: isMember ? membership!.rank : null,
    ...(opts.staff ? { disbandedAt: guild.disbandedAt ? guild.disbandedAt.toISOString() : null } : {}),
  };
}

const RANK_SORT: Record<string, number> = { master: 0, officer: 1, member: 2 };

export async function listMembers(guildId: string, viewerId: string | null, opts: { staff?: boolean } = {}) {
  if (!opts.staff) await requireRank(guildId, viewerId ?? '');
  const rows = await prisma.guildMember.findMany({
    where: { guildId },
    include: { user: { select: NAME_SELECT } },
    orderBy: { joinedAt: 'asc' },
  });
  let blocked = new Set<string>();
  if (viewerId) {
    try { blocked = await getBlockedIds(viewerId); } catch { /* non-fatal */ }
  }
  const h = handlers();
  const isOnline = typeof h.isUserConnected === 'function' ? h.isUserConnected : () => false;
  return rows
    .map(row => ({
      userId: row.userId,
      displayName: displayNameOf(row.user),
      avatarUrl: buildAvatarUrl(row.user.discordId ?? null),
      rank: row.rank,
      joinedAt: row.joinedAt.toISOString(),
      lastActiveAt: row.lastActiveAt ? row.lastActiveAt.toISOString() : null,
      online: isOnline(row.userId),
      blocked: blocked.has(row.userId),
    }))
    .sort((a, b) => (RANK_SORT[a.rank] - RANK_SORT[b.rank]) || a.joinedAt.localeCompare(b.joinedAt));
}

// ── Create / update ───────────────────────────────────────────────────────────

export async function createGuild(userId: string, body: Record<string, unknown>, now = new Date()) {
  return runRequiredBundle('domain', 'guildService:create', async () => {
    await assertEligible(userId, 'create', now);
    if (await getMembership(userId)) throw new GuildError(409, 'You are already in a guild. Leave it before creating another.', 'already_in_guild');

    const { name, normalized } = await validateGuildName(body.name, undefined, now);
    const tag = body.tag === undefined || body.tag === null || body.tag === '' ? null : await validateGuildTag(body.tag, undefined, now);
    const color = body.color === undefined || body.color === null ? DEFAULT_GUILD_COLOR : body.color;
    if (!isValidGuildColor(color)) throw new GuildError(400, 'Pick one of the available guild colours.');
    const description = parseOptionalText(body.description, GUILD_DESCRIPTION_MAX, 'description') ?? null;
    await assertNoProfanity('description', description);
    const recruitment = parseRecruitment(body.recruitment) ?? 'open';

    const guildId = uuidv4();
    try {
      await runRequiredTransaction('domain', '02e00a008eacffe3328cff29', { stage: 'transaction-completion-unconfirmed', guildId, userId }, () => prisma.$transaction(async (tx) => {
        bindRequiredTransactionClient(tx);
        await runRequiredMutation('domain', '3b048eac1b78b5a7658d1ef3', { stage: 'primary-write-unconfirmed', guildId }, () => tx.guild.create({
          data: {
            id: guildId, name, nameNormalized: normalized, tag, tagNormalized: tag, colorPresetId: color,
            description, recruitment, masterId: userId, memberCount: 1,
          },
        }), isPrismaAtomicRefusal, tx, undefined);
        await runRequiredMutation('domain', '7ede76521c63924cb2ef20f9', { stage: 'primary-write-unconfirmed', guildId, userId }, () => tx.guildMember.create({
          data: { id: uuidv4(), guildId, userId, rank: 'master', joinedAt: now, lastActiveAt: now },
        }), isPrismaAtomicRefusal, tx, undefined);
        await runRequiredMutation('domain', 'aef072d08a0659e147b5658c', { stage: 'primary-write-unconfirmed', userId }, () => tx.guildInvite.updateMany({
          where: { inviteeId: userId, status: 'pending' }, data: { status: 'cancelled', respondedAt: now },
        }), isPrismaAtomicRefusal, tx, undefined);
        await runRequiredMutation('domain', '769d2673818d352825c7d5f7', { stage: 'primary-write-unconfirmed', userId }, () => tx.guildApplication.updateMany({
          where: { applicantId: userId, status: 'pending' }, data: { status: 'cancelled', respondedAt: now },
        }), isPrismaAtomicRefusal, tx, undefined);
      }), { confirmedRollback: isGuildRollback });
    } catch (err) {
      if (isUniqueViolation(err, 'user_id')) throw new GuildError(409, 'You are already in a guild.', 'already_in_guild');
      if (isUniqueViolation(err, 'name')) throw new GuildError(409, 'Another guild already uses that name.', 'name_taken');
      if (isUniqueViolation(err, 'tag')) throw new GuildError(409, TAG_REJECTION_MESSAGES.tag_taken, 'tag_taken');
      if (isUniqueViolation(err)) throw new GuildError(409, 'That guild name or tag is already taken.', 'name_taken');
      throw err;
    }
    await audit('guild_create', userId, guildId, { name, tag, recruitment });
    refreshIdentities([userId]);
    const guild = await loadLiveGuild(guildId);
    return serializeGuild(guild, { includeMotd: true });
  });
}

const GM_FIELDS = ['name', 'tag', 'color', 'description', 'emblemUrl', 'recruitment', 'maxMembers'] as const;

export async function updateGuild(actorId: string, guildId: string, body: Record<string, unknown>, now = new Date()) {
  return runRequiredBundle('domain', 'guildService:update', async () => {
    const guild = await loadLiveGuild(guildId);
    const membership = await requireRank(guildId, actorId);
    const rank = membership.rank as GuildRank;
    const touchesGmFields = GM_FIELDS.some(field => body[field] !== undefined);
    if (touchesGmFields && !isGuildMaster(rank)) throw new GuildError(403, 'Only the Guild Master can change guild settings.');
    if (body.motd !== undefined && !canSetMotd(rank)) throw new GuildError(403, 'Only Officers and the Guild Master can set the message of the day.');

    const data: Record<string, unknown> = {};
    const changed: string[] = [];

    if (body.name !== undefined) {
      const { name, normalized } = await validateGuildName(body.name, guildId, now);
      if (name !== guild.name) { data.name = name; data.nameNormalized = normalized; changed.push('name'); }
    }
    if (body.tag !== undefined) {
      const tag = body.tag === null || body.tag === '' ? null : await validateGuildTag(body.tag, guildId, now);
      if (tag !== guild.tag) {
        const allowance = tagChangeAllowance(guild.tagChangeTimes, guild.tagChangedAt, now);
        if (allowance.nextChangeAt) throw new GuildError(429, `${TAG_REJECTION_MESSAGES.tag_cooldown} Next change: ${allowance.nextChangeAt.toISOString()}.`, 'tag_cooldown');
        data.tag = tag; data.tagNormalized = tag; data.tagChangedAt = now; data.tagChangeTimes = [...allowance.recent, now]; changed.push('tag');
      }
    }
    if (body.color !== undefined) {
      if (!isValidGuildColor(body.color)) throw new GuildError(400, 'Pick one of the available guild colours.');
      if (body.color !== guild.colorPresetId) { data.colorPresetId = body.color; changed.push('color'); }
    }
    if (body.description !== undefined) {
      const description = parseOptionalText(body.description, GUILD_DESCRIPTION_MAX, 'description') ?? null;
      await assertNoProfanity('description', description);
      data.description = description; changed.push('description');
    }
    if (body.motd !== undefined) {
      const motd = parseOptionalText(body.motd, GUILD_MOTD_MAX, 'motd') ?? null;
      await assertNoProfanity('message of the day', motd);
      data.motd = motd; changed.push('motd');
    }
    if (body.emblemUrl !== undefined) {
      if (body.emblemUrl !== null && (typeof body.emblemUrl !== 'string' || !EMBLEM_URL_RE.test(body.emblemUrl))) {
        throw new GuildError(400, 'emblemUrl must come from POST /api/guilds/upload-emblem.');
      }
      data.emblemUrl = body.emblemUrl; changed.push('emblem');
    }
    const recruitment = parseRecruitment(body.recruitment);
    if (recruitment && recruitment !== guild.recruitment) { data.recruitment = recruitment; changed.push('recruitment'); }
    if (body.maxMembers !== undefined) {
      const max = body.maxMembers;
      if (typeof max !== 'number' || !Number.isInteger(max) || max < GUILD_MIN_MAX_MEMBERS || max > Math.max(GUILD_GM_MAX_MEMBERS, guild.maxMembers)) {
        throw new GuildError(400, `maxMembers must be ${GUILD_MIN_MAX_MEMBERS}-${GUILD_GM_MAX_MEMBERS}.`);
      }
      if (max > GUILD_GM_MAX_MEMBERS && max !== guild.maxMembers) throw new GuildError(400, `maxMembers above ${GUILD_GM_MAX_MEMBERS} can only be set by staff.`);
      if (max < guild.memberCount) throw new GuildError(400, 'maxMembers cannot be below the current member count.');
      if (max !== guild.maxMembers) { data.maxMembers = max; changed.push('maxMembers'); }
    }

    if (changed.length === 0) return serializeGuild(guild, { includeMotd: true }, now);

    let updated: GuildRow;
    try {
      updated = await runRequiredMutation('domain', 'bd75d608c25ec8908e8917ac', { stage: 'primary-write-unconfirmed', guildId }, () => prisma.guild.update({
        where: { id: guildId }, data,
      }), isPrismaAtomicRefusal);
    } catch (err) {
      if (isUniqueViolation(err, 'tag')) throw new GuildError(409, TAG_REJECTION_MESSAGES.tag_taken, 'tag_taken');
      if (isUniqueViolation(err)) throw new GuildError(409, 'Another guild already uses that name.', 'name_taken');
      throw err;
    }
    await audit('guild_update', actorId, guildId, { fields: changed });
    const members = await memberIdsOf(guildId);
    notifyUsers(members, { type: 'guild:updated', payload: { guildId, fields: changed, guild: serializeGuild(updated, { includeMotd: true }, now) } });
    if (changed.includes('tag') || changed.includes('color')) refreshIdentities(members);
    return serializeGuild(updated, { includeMotd: true }, now);
  });
}

// ── Membership: the row-locked join ───────────────────────────────────────────

interface JoinOptions {
  rank?: GuildRank;
  acceptInviteId?: string;
  approveApplicationId?: string;
  reviewerId?: string;
  now?: Date;
}

/**
 * Add `userId` to `guildId` under a row lock on the guild.
 *
 * Count-then-insert races under READ COMMITTED, so concurrent joins for one
 * guild serialize on `SELECT ... FOR UPDATE` of the guild row; the count, the
 * insert and the member_count bump happen only after the lock is held. The
 * unique index on guild_members.user_id independently guarantees one guild per
 * user (a concurrent join elsewhere surfaces as P2002). Joining also accepts
 * the given invite/application and cancels the user's other pending ones.
 */
export async function joinWithCapacity(guildId: string, userId: string, opts: JoinOptions = {}): Promise<void> {
  const now = opts.now ?? new Date();
  try {
    await runRequiredTransaction('domain', 'c19d4f1e5e9dd992c98c5f41', { stage: 'transaction-completion-unconfirmed', guildId, userId }, () => prisma.$transaction(async (tx) => {
      bindRequiredTransactionClient(tx);
      const locked = await tx.$queryRaw<Array<{ max_members: number; disbanded_at: Date | null }>>`SELECT max_members, disbanded_at FROM guilds WHERE id = ${guildId}::uuid FOR UPDATE`;
      const row = locked[0];
      if (!row || row.disbanded_at) throw new GuildError(404, 'Guild not found.', 'guild_not_found');
      const count = await tx.guildMember.count({ where: { guildId } });
      if (count >= row.max_members) throw new GuildError(409, 'This guild is full.', 'guild_full');
      await runRequiredMutation('domain', '384e653ad112104796930285', { stage: 'primary-write-unconfirmed', guildId, userId }, () => tx.guildMember.create({
        data: { id: uuidv4(), guildId, userId, rank: opts.rank ?? 'member', joinedAt: now, lastActiveAt: now },
      }), isPrismaAtomicRefusal, tx, undefined);
      await runRequiredMutation('domain', 'd10c1d3306cf24264bb6f5d7', { stage: 'primary-write-unconfirmed', guildId }, () => tx.guild.update({
        where: { id: guildId }, data: { memberCount: count + 1 },
      }), isPrismaAtomicRefusal, tx, undefined);
      if (opts.acceptInviteId) {
        await runRequiredMutation('domain', '0b276264642b72cff8a4cf0d', { stage: 'primary-write-unconfirmed', inviteId: opts.acceptInviteId }, () => tx.guildInvite.update({
          where: { id: opts.acceptInviteId }, data: { status: 'accepted', respondedAt: now },
        }), isPrismaAtomicRefusal, tx, undefined);
      }
      if (opts.approveApplicationId) {
        await runRequiredMutation('domain', 'ffd49bdc50e40860645c0f51', { stage: 'primary-write-unconfirmed', applicationId: opts.approveApplicationId }, () => tx.guildApplication.update({
          where: { id: opts.approveApplicationId }, data: { status: 'approved', respondedAt: now, reviewedById: opts.reviewerId ?? null },
        }), isPrismaAtomicRefusal, tx, undefined);
      }
      await runRequiredMutation('domain', '0ad803b814c2a6dfff23951b', { stage: 'primary-write-unconfirmed', userId }, () => tx.guildInvite.updateMany({
        where: { inviteeId: userId, status: 'pending' }, data: { status: 'cancelled', respondedAt: now },
      }), isPrismaAtomicRefusal, tx, undefined);
      await runRequiredMutation('domain', '301072ce6cbe95ad1586f83a', { stage: 'primary-write-unconfirmed', userId }, () => tx.guildApplication.updateMany({
        where: { applicantId: userId, status: 'pending' }, data: { status: 'cancelled', respondedAt: now },
      }), isPrismaAtomicRefusal, tx, undefined);
    }), { confirmedRollback: isGuildRollback });
  } catch (err) {
    if (isUniqueViolation(err)) throw new GuildError(409, 'You are already in a guild.', 'already_in_guild');
    throw err;
  }
}

async function afterJoin(guildId: string, userId: string, action: string, actorId: string | null): Promise<void> {
  await audit(`guild_${action}`, actorId ?? userId, guildId, { userId });
  const members = await memberIdsOf(guildId);
  notifyUsers(members, { type: 'guild:member-update', payload: { guildId, action: 'join', userId } });
  refreshIdentities([userId]);
}

export async function joinGuild(userId: string, guildId: string, now = new Date()): Promise<void> {
  return runRequiredBundle('domain', 'guildService:join', async () => {
    const guild = await loadLiveGuild(guildId);
    if (guild.recruitment !== 'open') {
      throw new GuildError(403, guild.recruitment === 'apply' ? 'This guild takes applications. Apply to join.' : 'This guild is invite only.', 'recruitment_mismatch');
    }
    await assertEligible(userId, 'join', now);
    if (await getMembership(userId)) throw new GuildError(409, 'You are already in a guild.', 'already_in_guild');
    await joinWithCapacity(guildId, userId, { now });
    await afterJoin(guildId, userId, 'join', userId);
  });
}

// ── Applications ──────────────────────────────────────────────────────────────

function expiryCutoff(now: Date): Date {
  return new Date(now.getTime() - GUILD_INVITE_EXPIRY_DAYS * DAY_MS);
}

export async function applyToGuild(userId: string, guildId: string, rawMessage: unknown, now = new Date()) {
  return runRequiredBundle('domain', 'guildService:apply', async () => {
    const guild = await loadLiveGuild(guildId);
    if (guild.recruitment !== 'apply') {
      throw new GuildError(403, guild.recruitment === 'open' ? 'This guild is open. Join it directly.' : 'This guild is invite only.', 'recruitment_mismatch');
    }
    await assertEligible(userId, 'join', now);
    if (await getMembership(userId)) throw new GuildError(409, 'You are already in a guild.', 'already_in_guild');
    const message = parseOptionalText(rawMessage, GUILD_APPLICATION_MESSAGE_MAX, 'message') ?? null;
    await assertNoProfanity('application message', message);

    const cutoff = expiryCutoff(now);
    const existing = await prisma.guildApplication.findUnique({ where: { guildId_applicantId: { guildId, applicantId: userId } } });
    if (existing && existing.status === 'pending' && existing.createdAt > cutoff) throw new GuildError(409, 'You already applied to this guild.', 'already_applied');
    const pending = await prisma.guildApplication.count({ where: { applicantId: userId, status: 'pending', createdAt: { gt: cutoff } } });
    if (pending >= GUILD_MAX_PENDING_APPLICATIONS) {
      throw new GuildError(409, `You can have at most ${GUILD_MAX_PENDING_APPLICATIONS} pending applications. Withdraw one first.`, 'application_limit');
    }
    const application = await runRequiredMutation('domain', '89443b51e6404b7cc51b89b4', { stage: 'primary-write-unconfirmed', guildId, userId }, () => prisma.guildApplication.upsert({
      where: { guildId_applicantId: { guildId, applicantId: userId } },
      create: { id: uuidv4(), guildId, applicantId: userId, message, status: 'pending', createdAt: now },
      update: { message, status: 'pending', createdAt: now, respondedAt: null, reviewedById: null },
    }), isPrismaAtomicRefusal);
    await audit('guild_apply', userId, guildId, { applicationId: application.id });
    const applicant = await prisma.user.findUnique({ where: { id: userId }, select: NAME_SELECT });
    notifyUsers(await leaderIdsOf(guildId), {
      type: 'guild:application',
      payload: { guildId, applicationId: application.id, applicantId: userId, applicantName: displayNameOf(applicant), message, status: 'pending' },
    });
    return { id: application.id, guildId, status: 'pending', createdAt: application.createdAt.toISOString() };
  });
}

export async function listApplications(actorId: string, guildId: string, now = new Date()) {
  const membership = await requireRank(guildId, actorId);
  if (!canManageRecruits(membership.rank as GuildRank)) throw new GuildError(403, 'Only Officers and the Guild Master can review applications.');
  const rows = await prisma.guildApplication.findMany({
    where: { guildId, status: 'pending', createdAt: { gt: expiryCutoff(now) } },
    include: { applicant: { select: NAME_SELECT } },
    orderBy: { createdAt: 'asc' },
  });
  return rows.map(row => ({
    id: row.id,
    applicantId: row.applicantId,
    applicantName: displayNameOf(row.applicant),
    avatarUrl: buildAvatarUrl(row.applicant.discordId ?? null),
    message: row.message ?? null,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function reviewApplication(actorId: string, guildId: string, applicationId: string, decision: 'approve' | 'deny', now = new Date()) {
  return runRequiredBundle('domain', 'guildService:review', async () => {
    await loadLiveGuild(guildId);
    const membership = await requireRank(guildId, actorId);
    if (!canManageRecruits(membership.rank as GuildRank)) throw new GuildError(403, 'Only Officers and the Guild Master can review applications.');
    if (!UUID_RE.test(applicationId)) throw new GuildError(404, 'Application not found.');
    const application = await prisma.guildApplication.findUnique({ where: { id: applicationId } });
    if (!application || application.guildId !== guildId || application.status !== 'pending') throw new GuildError(404, 'Application not found or already handled.');
    if (application.createdAt <= expiryCutoff(now)) throw new GuildError(410, 'That application has expired.', 'expired');

    if (decision === 'deny') {
      const result = await runRequiredMutation('domain', '976c5c75a13514e2c3c3c0bc', { stage: 'primary-write-unconfirmed', applicationId }, () => prisma.guildApplication.updateMany({
        where: { id: applicationId, status: 'pending' }, data: { status: 'denied', respondedAt: now, reviewedById: actorId },
      }));
      if (result.count === 0) throw new GuildError(404, 'Application not found or already handled.');
      await audit('guild_application_deny', actorId, guildId, { applicationId, userId: application.applicantId });
      notifyUsers([application.applicantId], { type: 'guild:application', payload: { guildId, applicationId, status: 'denied' } });
      return { id: applicationId, status: 'denied' };
    }

    if (await getMembership(application.applicantId)) throw new GuildError(409, 'That player has already joined a guild.', 'target_in_guild');
    await assertEligible(application.applicantId, 'join', now);
    await joinWithCapacity(guildId, application.applicantId, { approveApplicationId: applicationId, reviewerId: actorId, now });
    await afterJoin(guildId, application.applicantId, 'application_approve', actorId);
    notifyUsers([application.applicantId], { type: 'guild:application', payload: { guildId, applicationId, status: 'approved' } });
    return { id: applicationId, status: 'approved' };
  });
}

export async function withdrawApplication(userId: string, applicationId: string, now = new Date()) {
  return runRequiredBundle('domain', 'guildService:withdraw', async () => {
    if (!UUID_RE.test(applicationId)) throw new GuildError(404, 'Application not found.');
    const application = await prisma.guildApplication.findUnique({ where: { id: applicationId } });
    if (!application || application.applicantId !== userId || application.status !== 'pending') throw new GuildError(404, 'Application not found or already handled.');
    await runRequiredMutation('domain', 'db61a5872ed0a7e5cedbf7f2', { stage: 'primary-write-unconfirmed', applicationId }, () => prisma.guildApplication.updateMany({
      where: { id: applicationId, applicantId: userId, status: 'pending' }, data: { status: 'withdrawn', respondedAt: now },
    }));
    await audit('guild_application_withdraw', userId, application.guildId, { applicationId });
    notifyUsers(await leaderIdsOf(application.guildId), { type: 'guild:application', payload: { guildId: application.guildId, applicationId, status: 'withdrawn' } });
    return { id: applicationId, status: 'withdrawn' };
  });
}

// ── Invites ───────────────────────────────────────────────────────────────────

export async function searchInvitees(actorId: string, guildId: string, rawQuery: unknown) {
  const membership = await requireRank(guildId, actorId);
  if (!canManageRecruits(membership.rank as GuildRank)) throw new GuildError(403, 'Only Officers and the Guild Master can invite.');
  const q = typeof rawQuery === 'string' ? rawQuery.trim().slice(0, 32) : '';
  if (q.length < 2) return [];
  const users = await prisma.user.findMany({
    where: {
      isBanned: false,
      id: { not: actorId },
      OR: [
        { chatName: { contains: q, mode: 'insensitive' } },
        { username: { contains: q, mode: 'insensitive' } },
        { discordUsername: { contains: q, mode: 'insensitive' } },
        { discordDisplayName: { contains: q, mode: 'insensitive' } },
      ],
    },
    select: { ...NAME_SELECT, guildMembership: { select: { guildId: true } } },
    take: 10,
  });
  return users.map(user => ({
    userId: user.id,
    displayName: displayNameOf(user),
    avatarUrl: buildAvatarUrl(user.discordId ?? null),
    inGuild: !!user.guildMembership,
  }));
}

export async function inviteUser(actorId: string, guildId: string, inviteeId: unknown, now = new Date()) {
  return runRequiredBundle('domain', 'guildService:invite', async () => {
    const guild = await loadLiveGuild(guildId);
    const membership = await requireRank(guildId, actorId);
    if (!canManageRecruits(membership.rank as GuildRank)) throw new GuildError(403, 'Only Officers and the Guild Master can invite.');
    if (typeof inviteeId !== 'string' || !UUID_RE.test(inviteeId)) throw new GuildError(400, 'userId is required.');
    if (inviteeId === actorId) throw new GuildError(400, 'You cannot invite yourself.');
    const invitee = await prisma.user.findUnique({ where: { id: inviteeId }, select: { id: true, isBanned: true } });
    if (!invitee || invitee.isBanned) throw new GuildError(404, 'User not found.');
    if (await getMembership(inviteeId)) throw new GuildError(409, 'That player is already in a guild.', 'target_in_guild');
    try {
      if ((await getBlockedIds(inviteeId)).has(actorId)) throw new GuildError(403, 'You cannot invite this player.');
    } catch (err) {
      if (err instanceof GuildError) throw err;
    }
    const existing = await prisma.guildInvite.findUnique({ where: { guildId_inviteeId: { guildId, inviteeId } } });
    if (existing && existing.status === 'pending' && existing.createdAt > expiryCutoff(now)) throw new GuildError(409, 'That player already has a pending invite.', 'already_invited');

    const invite = await runRequiredMutation('domain', 'd7f4faa07601e85db0e817bb', { stage: 'primary-write-unconfirmed', guildId, inviteeId }, () => prisma.guildInvite.upsert({
      where: { guildId_inviteeId: { guildId, inviteeId } },
      create: { id: uuidv4(), guildId, inviteeId, inviterId: actorId, status: 'pending', createdAt: now },
      update: { inviterId: actorId, status: 'pending', createdAt: now, respondedAt: null },
    }), isPrismaAtomicRefusal);
    await audit('guild_invite', actorId, guildId, { inviteId: invite.id, userId: inviteeId });
    const inviter = await prisma.user.findUnique({ where: { id: actorId }, select: NAME_SELECT });
    notifyUsers([inviteeId], {
      type: 'guild:invite',
      payload: {
        inviteId: invite.id, guildId, guildName: guild.name, guildTag: guild.tag ?? null,
        guildColorHex: resolveGuildColor(guild.colorPresetId), inviterName: displayNameOf(inviter), createdAt: invite.createdAt.toISOString(),
      },
    });
    return { id: invite.id, guildId, inviteeId, status: 'pending', createdAt: invite.createdAt.toISOString() };
  });
}

export async function respondToInvite(userId: string, inviteId: string, decision: 'accept' | 'decline', now = new Date()) {
  return runRequiredBundle('domain', 'guildService:invite-respond', async () => {
    if (!UUID_RE.test(inviteId)) throw new GuildError(404, 'Invite not found.');
    const invite = await prisma.guildInvite.findUnique({ where: { id: inviteId } });
    if (!invite || invite.inviteeId !== userId || invite.status !== 'pending') throw new GuildError(404, 'Invite not found or already answered.');
    if (invite.createdAt <= expiryCutoff(now)) throw new GuildError(410, 'That invite has expired.', 'expired');

    if (decision === 'decline') {
      await runRequiredMutation('domain', 'b58dcaa10732534e1847e6cd', { stage: 'primary-write-unconfirmed', inviteId }, () => prisma.guildInvite.updateMany({
        where: { id: inviteId, inviteeId: userId, status: 'pending' }, data: { status: 'declined', respondedAt: now },
      }));
      await audit('guild_invite_decline', userId, invite.guildId, { inviteId });
      notifyUsers(await leaderIdsOf(invite.guildId), { type: 'guild:member-update', payload: { guildId: invite.guildId, action: 'invite-declined', userId, inviteId } });
      return { id: inviteId, status: 'declined' };
    }

    await loadLiveGuild(invite.guildId);
    await assertEligible(userId, 'join', now);
    if (await getMembership(userId)) throw new GuildError(409, 'You are already in a guild. Leave it first.', 'already_in_guild');
    await joinWithCapacity(invite.guildId, userId, { acceptInviteId: inviteId, now });
    await afterJoin(invite.guildId, userId, 'invite_accept', userId);
    return { id: inviteId, status: 'accepted', guildId: invite.guildId };
  });
}

// ── Leaving, kicking, ranks ───────────────────────────────────────────────────

async function removeMember(guildId: string, userId: string): Promise<void> {
  await runRequiredTransaction('domain', 'e0b228cbfea5818e21ff6991', { stage: 'transaction-completion-unconfirmed', guildId, userId }, () => prisma.$transaction(async (tx) => {
    bindRequiredTransactionClient(tx);
    const removed = await runRequiredMutation('domain', '085ca534d990556fe4f55680', { stage: 'primary-write-unconfirmed', guildId, userId }, () => tx.guildMember.deleteMany({
      where: { guildId, userId },
    }), isPrismaAtomicRefusal, tx, undefined);
    if (removed.count === 0) throw new GuildError(404, 'That player is not in this guild.');
    await runRequiredMutation('domain', 'b9aac95a7f3d07a29038c3f2', { stage: 'primary-write-unconfirmed', guildId }, () => tx.guild.update({
      where: { id: guildId }, data: { memberCount: { decrement: 1 } },
    }), isPrismaAtomicRefusal, tx, undefined);
  }), { confirmedRollback: isGuildRollback });
}

export async function leaveGuild(userId: string, guildId: string): Promise<void> {
  return runRequiredBundle('domain', 'guildService:leave', async () => {
    const membership = await requireRank(guildId, userId);
    if (!canLeave(membership.rank as GuildRank)) throw new GuildError(409, 'The Guild Master must transfer leadership or disband the guild before leaving.', 'master_cannot_leave');
    await removeMember(guildId, userId);
    await audit('guild_leave', userId, guildId, { userId });
    notifyUsers([...await memberIdsOf(guildId), userId], { type: 'guild:member-update', payload: { guildId, action: 'leave', userId } });
    refreshIdentities([userId]);
  });
}

export async function kickMember(actorId: string, guildId: string, targetId: unknown): Promise<void> {
  return runRequiredBundle('domain', 'guildService:kick', async () => {
    await loadLiveGuild(guildId);
    const actor = await requireRank(guildId, actorId);
    if (typeof targetId !== 'string' || !UUID_RE.test(targetId)) throw new GuildError(400, 'userId is required.');
    const target = await prisma.guildMember.findUnique({ where: { userId: targetId } });
    if (!target || target.guildId !== guildId) throw new GuildError(404, 'That player is not in this guild.');
    if (!canKick(actor.rank as GuildRank, target.rank as GuildRank, targetId === actorId)) {
      throw new GuildError(403, actor.rank === 'officer' ? 'Officers can only remove Members.' : 'You cannot remove that player.');
    }
    await removeMember(guildId, targetId);
    await audit('guild_kick', actorId, guildId, { userId: targetId });
    notifyUsers([...await memberIdsOf(guildId), targetId], { type: 'guild:member-update', payload: { guildId, action: 'kick', userId: targetId } });
    refreshIdentities([targetId]);
  });
}

export async function changeRank(actorId: string, guildId: string, targetId: unknown, direction: 'promote' | 'demote'): Promise<GuildRank> {
  return runRequiredBundle('domain', 'guildService:rank', async () => {
    await loadLiveGuild(guildId);
    const actor = await requireRank(guildId, actorId);
    if (!isGuildMaster(actor.rank as GuildRank)) throw new GuildError(403, 'Only the Guild Master can change ranks.');
    if (typeof targetId !== 'string' || !UUID_RE.test(targetId)) throw new GuildError(400, 'userId is required.');
    const target = await prisma.guildMember.findUnique({ where: { userId: targetId } });
    if (!target || target.guildId !== guildId) throw new GuildError(404, 'That player is not in this guild.');
    const next: GuildRank | null = direction === 'promote'
      ? (target.rank === 'member' ? 'officer' : null)
      : (target.rank === 'officer' ? 'member' : null);
    if (!next) {
      throw new GuildError(409, direction === 'promote'
        ? 'Only Members can be promoted. Use transfer to hand over leadership.'
        : 'Only Officers can be demoted.');
    }
    await runRequiredMutation('domain', '2cda09a3b06182ba24d73b03', { stage: 'primary-write-unconfirmed', guildId, userId: targetId }, () => prisma.guildMember.update({
      where: { userId: targetId }, data: { rank: next },
    }), isPrismaAtomicRefusal);
    await audit(`guild_${direction}`, actorId, guildId, { userId: targetId, rank: next });
    notifyUsers(await memberIdsOf(guildId), { type: 'guild:member-update', payload: { guildId, action: direction, userId: targetId, rank: next } });
    return next;
  });
}

/** Make `newMasterId` Guild Master; the previous master (if still a member) becomes an Officer. */
async function setMaster(guildId: string, newMasterId: string, previousMasterId: string | null): Promise<void> {
  await runRequiredTransaction('domain', '0501c9609e468553bd67eda0', { stage: 'transaction-completion-unconfirmed', guildId, userId: newMasterId }, () => prisma.$transaction(async (tx) => {
    bindRequiredTransactionClient(tx);
    if (previousMasterId && previousMasterId !== newMasterId) {
      await runRequiredMutation('domain', 'cc842a7d69b21295425773dd', { stage: 'primary-write-unconfirmed', guildId, userId: previousMasterId }, () => tx.guildMember.updateMany({
        where: { guildId, userId: previousMasterId, rank: 'master' }, data: { rank: 'officer' },
      }), isPrismaAtomicRefusal, tx, undefined);
    }
    const promoted = await runRequiredMutation('domain', '195b876003d4583edaeb27ab', { stage: 'primary-write-unconfirmed', guildId, userId: newMasterId }, () => tx.guildMember.updateMany({
      where: { guildId, userId: newMasterId }, data: { rank: 'master' },
    }), isPrismaAtomicRefusal, tx, undefined);
    if (promoted.count === 0) throw new GuildError(404, 'That player is not in this guild.');
    await runRequiredMutation('domain', 'e964ef50dbc62d78d4006f18', { stage: 'primary-write-unconfirmed', guildId }, () => tx.guild.update({
      where: { id: guildId }, data: { masterId: newMasterId },
    }), isPrismaAtomicRefusal, tx, undefined);
  }), { confirmedRollback: isGuildRollback });
}

export async function transferLeadership(actorId: string, guildId: string, targetId: unknown): Promise<void> {
  return runRequiredBundle('domain', 'guildService:transfer', async () => {
    await loadLiveGuild(guildId);
    const actor = await requireRank(guildId, actorId);
    if (!isGuildMaster(actor.rank as GuildRank)) throw new GuildError(403, 'Only the Guild Master can transfer leadership.');
    if (typeof targetId !== 'string' || !UUID_RE.test(targetId) || targetId === actorId) throw new GuildError(400, 'Choose another member of the guild.');
    const target = await prisma.guildMember.findUnique({ where: { userId: targetId } });
    if (!target || target.guildId !== guildId) throw new GuildError(404, 'That player is not in this guild.');
    await setMaster(guildId, targetId, actorId);
    await audit('guild_transfer', actorId, guildId, { from: actorId, to: targetId });
    notifyUsers(await memberIdsOf(guildId), { type: 'guild:member-update', payload: { guildId, action: 'transfer', userId: targetId, previousMasterId: actorId } });
    refreshIdentities([actorId, targetId]);
  });
}

/** Officers may claim leadership after 60 days of Guild Master inactivity. */
export async function claimLeadership(actorId: string, guildId: string, now = new Date()): Promise<void> {
  return runRequiredBundle('domain', 'guildService:claim', async () => {
    const guild = await loadLiveGuild(guildId);
    const actor = await requireRank(guildId, actorId);
    if (actor.rank !== 'officer') throw new GuildError(403, 'Only Officers can claim leadership.');
    const master = guild.masterId ? await prisma.guildMember.findUnique({ where: { userId: guild.masterId } }) : null;
    const masterPresent = !!master && master.guildId === guildId;
    if (masterPresent && !isMasterInactive(master!.lastActiveAt, master!.joinedAt, now)) {
      const since = master!.lastActiveAt ?? master!.joinedAt;
      const eligible = new Date(since.getTime() + GUILD_MASTER_INACTIVE_DAYS * DAY_MS);
      throw new GuildError(409, `The Guild Master was active recently. Leadership can be claimed after ${eligible.toISOString()}.`, 'master_active');
    }
    await setMaster(guildId, actorId, masterPresent ? guild.masterId : null);
    await audit('guild_claim', actorId, guildId, { previousMasterId: guild.masterId });
    notifyUsers(await memberIdsOf(guildId), { type: 'guild:member-update', payload: { guildId, action: 'claim', userId: actorId, previousMasterId: guild.masterId } });
  });
}

// ── Disband and succession ────────────────────────────────────────────────────

/**
 * Disband: write 30-day holds for the name and tag, release the unique
 * columns, remove every member and cancel pending invites/applications.
 * Messages stay for retention, reports and staff review.
 */
export async function disbandGuild(guildId: string, actorId: string | null, opts: { staff?: boolean; reason?: string; now?: Date } = {}): Promise<void> {
  return runRequiredBundle('domain', 'guildService:disband', async () => {
    const now = opts.now ?? new Date();
    const guild = await loadLiveGuild(guildId);
    if (!opts.staff && actorId) {
      const actor = await requireRank(guildId, actorId);
      if (!isGuildMaster(actor.rank as GuildRank)) throw new GuildError(403, 'Only the Guild Master can disband the guild.');
    }
    const members = await memberIdsOf(guildId);
    const releasedAt = new Date(now.getTime() + GUILD_NAME_HOLD_DAYS * DAY_MS);
    await runRequiredTransaction('domain', '2d8dffa29035f88449d2c6d9', { stage: 'transaction-completion-unconfirmed', guildId }, () => prisma.$transaction(async (tx) => {
      bindRequiredTransactionClient(tx);
      await runRequiredMutation('domain', '4b21633d47b832734aa8c7bd', { stage: 'primary-write-unconfirmed', guildId }, () => tx.guildNameHold.create({
        data: { id: uuidv4(), guildId, nameNormalized: guild.nameNormalized, tagNormalized: guild.tagNormalized, releasedAt, createdAt: now },
      }), isPrismaAtomicRefusal, tx, undefined);
      const closed = await runRequiredMutation('domain', '5e5cbaad7f45e5cd0ba0d1e8', { stage: 'primary-write-unconfirmed', guildId }, () => tx.guild.updateMany({
        where: { id: guildId, disbandedAt: null },
        data: { disbandedAt: now, nameNormalized: null, tagNormalized: null, memberCount: 0 },
      }), isPrismaAtomicRefusal, tx, undefined);
      if (closed.count === 0) throw new GuildError(404, 'Guild not found.', 'guild_not_found');
      await runRequiredMutation('domain', '095a84c7be8d40454fe70ec2', { stage: 'primary-write-unconfirmed', guildId }, () => tx.guildMember.deleteMany({
        where: { guildId },
      }), isPrismaAtomicRefusal, tx, undefined);
      await runRequiredMutation('domain', '1b7b509b7be0a94b3fb6aeb1', { stage: 'primary-write-unconfirmed', guildId }, () => tx.guildInvite.updateMany({
        where: { guildId, status: 'pending' }, data: { status: 'cancelled', respondedAt: now },
      }), isPrismaAtomicRefusal, tx, undefined);
      await runRequiredMutation('domain', 'f100f7f33e10b24f000b12dc', { stage: 'primary-write-unconfirmed', guildId }, () => tx.guildApplication.updateMany({
        where: { guildId, status: 'pending' }, data: { status: 'cancelled', respondedAt: now },
      }), isPrismaAtomicRefusal, tx, undefined);
    }), { confirmedRollback: isGuildRollback });
    await audit(opts.staff ? 'guild_staff_disband' : 'guild_disband', actorId, guildId, { name: guild.name, tag: guild.tag, members: members.length, reason: opts.reason ?? null });
    notifyUsers(members, { type: 'guild:disbanded', payload: { guildId, name: guild.name } });
    refreshIdentities(members);
  });
}

/**
 * Leadership repair for one guild: when the master is missing, removed, or
 * permanently banned, the longest-serving Officer becomes Guild Master; with
 * no Officers the guild is disbanded. Returns what happened.
 */
export async function resolveSuccession(guildId: string, now = new Date()): Promise<'ok' | 'promoted' | 'disbanded'> {
  const guild = await prisma.guild.findUnique({ where: { id: guildId } });
  if (!guild || guild.disbandedAt) return 'ok';
  const master = guild.masterId
    ? await prisma.guildMember.findUnique({ where: { userId: guild.masterId }, include: { user: { select: { isBanned: true, bannedUntil: true } } } })
    : null;
  const masterValid = !!master && master.guildId === guildId && !(master.user.isBanned && !master.user.bannedUntil);
  if (masterValid) return 'ok';

  const successor = await prisma.guildMember.findFirst({
    where: { guildId, rank: 'officer', user: { isBanned: false } },
    orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
  });
  if (!successor) {
    await disbandGuild(guildId, null, { staff: true, reason: 'no-successor', now });
    return 'disbanded';
  }
  const previous = master && master.guildId === guildId ? guild.masterId : null;
  await setMaster(guildId, successor.userId, previous);
  await audit('guild_succession', null, guildId, { previousMasterId: guild.masterId, newMasterId: successor.userId });
  notifyUsers(await memberIdsOf(guildId), { type: 'guild:member-update', payload: { guildId, action: 'succession', userId: successor.userId, previousMasterId: guild.masterId } });
  return 'promoted';
}

/** Guilds whose master is missing, gone from the roster, or permanently banned. */
export async function findGuildsNeedingSuccession(): Promise<string[]> {
  const guilds = await prisma.guild.findMany({ where: { disbandedAt: null }, select: { id: true, masterId: true } });
  if (guilds.length === 0) return [];
  const masterIds = guilds.map(guild => guild.masterId).filter((id): id is string => !!id);
  const masters = masterIds.length
    ? await prisma.guildMember.findMany({ where: { userId: { in: masterIds } }, select: { userId: true, guildId: true, rank: true, user: { select: { isBanned: true, bannedUntil: true } } } })
    : [];
  const byUser = new Map(masters.map(row => [row.userId, row]));
  return guilds.filter(guild => {
    if (!guild.masterId) return true;
    const row = byUser.get(guild.masterId);
    return !row || row.guildId !== guild.id || row.rank !== 'master' || (row.user.isBanned && !row.user.bannedUntil);
  }).map(guild => guild.id);
}

// ── Activity (last_active_at, hourly) ─────────────────────────────────────────

const lastTouched = new Map<string, number>();

/** Record authenticated activity at most once an hour per user. Never throws. */
export function touchGuildActivity(userId: string, nowMs = Date.now()): void {
  if (!userId) return;
  const previous = lastTouched.get(userId);
  if (previous !== undefined && nowMs - previous < GUILD_ACTIVITY_TOUCH_MS) return;
  lastTouched.set(userId, nowMs);
  if (lastTouched.size > 50_000) {
    for (const [key, value] of lastTouched) if (nowMs - value >= GUILD_ACTIVITY_TOUCH_MS) lastTouched.delete(key);
  }
  runRequiredMutation('domain', '9f5212f5d5891df2281676f0', { stage: 'primary-write-unconfirmed', userId }, () => prisma.guildMember.updateMany({
    where: { userId }, data: { lastActiveAt: new Date(nowMs) },
  })).catch((err: unknown) => {
    lastTouched.delete(userId);
    logger.warn({ err, userId }, '[guilds] last-active update failed (non-fatal)');
  });
}

/** Test hook. */
export function resetGuildActivityThrottle(): void {
  lastTouched.clear();
}

// ── Staff tools ───────────────────────────────────────────────────────────────

export async function adminListGuilds(params: { q?: unknown; includeDisbanded?: unknown; cursor?: unknown; limit?: unknown }) {
  const limit = Math.min(Math.max(parseInt(String(params.limit ?? '50'), 10) || 50, 1), 200);
  const offset = Math.min(Math.max(parseInt(String(params.cursor ?? '0'), 10) || 0, 0), 100_000);
  const q = typeof params.q === 'string' ? params.q.trim().slice(0, 40) : '';
  const includeDisbanded = params.includeDisbanded === true || params.includeDisbanded === 'true';
  const rows = await prisma.guild.findMany({
    where: {
      ...(includeDisbanded ? {} : { disbandedAt: null }),
      ...(q ? { OR: [{ name: { contains: q, mode: 'insensitive' as const } }, { tag: { startsWith: q.toUpperCase() } }] } : {}),
    },
    include: { master: { select: NAME_SELECT } },
    orderBy: [{ disbandedAt: { sort: 'desc', nulls: 'first' } }, ...GUILD_DIRECTORY_ORDER],
    skip: offset,
    take: limit + 1,
  });
  return {
    guilds: rows.slice(0, limit).map(row => ({
      ...serializeGuild(row, { includeMotd: true }),
      masterId: row.masterId,
      masterName: row.master ? displayNameOf(row.master) : null,
      disbandedAt: row.disbandedAt ? row.disbandedAt.toISOString() : null,
    })),
    nextCursor: rows.length > limit ? String(offset + limit) : null,
  };
}

export async function listGuildMessages(guildId: string, params: { before?: unknown; limit?: unknown; includeDeleted?: boolean }) {
  const limit = Math.min(Math.max(parseInt(String(params.limit ?? '100'), 10) || 100, 1), 300);
  const before = typeof params.before === 'string' && !Number.isNaN(Date.parse(params.before)) ? new Date(params.before) : undefined;
  const rows = await prisma.guildMessage.findMany({
    where: { guildId, ...(params.includeDeleted ? {} : { isDeleted: false }), ...(before ? { createdAt: { lt: before } } : {}) },
    orderBy: { createdAt: 'desc' },
    take: limit,
    include: { user: { select: NAME_SELECT } },
  });
  return rows.reverse().map(row => ({
    id: row.id,
    content: row.content,
    username: row.user ? displayNameOf(row.user) : row.username,
    user_id: row.userId,
    channel_id: row.guildId,
    source: 'guild' as const,
    created_at: row.createdAt.toISOString(),
    edited_at: row.editedAt ? row.editedAt.toISOString() : null,
    is_deleted: row.isDeleted,
    avatarUrl: buildAvatarUrl(row.user?.discordId ?? null),
  }));
}

export async function adminDeleteMessage(actorId: string | null, guildId: string, messageId: string): Promise<void> {
  return runRequiredBundle('moderation', 'guildService:admin-delete-message', async () => {
    if (!UUID_RE.test(messageId) || !UUID_RE.test(guildId)) throw new GuildError(404, 'Message not found.');
    const result = await runRequiredMutation('moderation', 'f731a160493103d561f89439', { stage: 'primary-write-unconfirmed', guildId, messageId }, () => prisma.guildMessage.updateMany({
      where: { id: messageId, guildId, isDeleted: false }, data: { isDeleted: true },
    }));
    if (result.count === 0) throw new GuildError(404, 'Message not found.');
    await audit('guild_message_delete', actorId, guildId, { messageId });
    const h = handlers();
    const payload = { type: 'chat:delete', payload: { messageId, channelId: guildId, source: 'guild' } };
    if (typeof h.broadcastToGuildMembers === 'function') {
      h.broadcastToGuildMembers(payload, await memberIdsOf(guildId)).catch((err: unknown) => logger.warn({ err }, '[guilds] delete fan-out failed (non-fatal)'));
    }
  });
}

export async function adminResetTag(actorId: string | null, guildId: string): Promise<void> {
  return runRequiredBundle('domain', 'guildService:admin-reset-tag', async () => {
    const guild = await loadLiveGuild(guildId);
    await runRequiredMutation('domain', '8beb4a27d240a734dbf49102', { stage: 'primary-write-unconfirmed', guildId }, () => prisma.guild.update({
      where: { id: guildId }, data: { tag: null, tagNormalized: null, tagChangedAt: null, tagChangeTimes: [] },
    }), isPrismaAtomicRefusal);
    await audit('guild_staff_reset_tag', actorId, guildId, { previousTag: guild.tag });
    const members = await memberIdsOf(guildId);
    notifyUsers(members, { type: 'guild:updated', payload: { guildId, fields: ['tag'], guild: serializeGuild({ ...guild, tag: null, tagNormalized: null, tagChangedAt: null, tagChangeTimes: [] }, { includeMotd: true }) } });
    refreshIdentities(members);
  });
}

export async function adminResetName(actorId: string | null, guildId: string): Promise<string> {
  return runRequiredBundle('domain', 'guildService:admin-reset-name', async () => {
    const guild = await loadLiveGuild(guildId);
    const name = `Guild ${guildId.slice(0, 8).toUpperCase()}`;
    await runRequiredMutation('domain', '8d520f24318804b7f35890bf', { stage: 'primary-write-unconfirmed', guildId }, () => prisma.guild.update({
      where: { id: guildId }, data: { name, nameNormalized: name.toLowerCase() },
    }), isPrismaAtomicRefusal);
    await audit('guild_staff_reset_name', actorId, guildId, { previousName: guild.name });
    notifyUsers(await memberIdsOf(guildId), { type: 'guild:updated', payload: { guildId, fields: ['name'], guild: serializeGuild({ ...guild, name }, { includeMotd: true }) } });
    return name;
  });
}

export async function adminRemoveMember(actorId: string | null, guildId: string, targetId: unknown): Promise<void> {
  return runRequiredBundle('domain', 'guildService:admin-remove-member', async () => {
    await loadLiveGuild(guildId);
    if (typeof targetId !== 'string' || !UUID_RE.test(targetId)) throw new GuildError(400, 'userId is required.');
    await removeMember(guildId, targetId);
    await audit('guild_staff_remove_member', actorId, guildId, { userId: targetId });
    notifyUsers([...await memberIdsOf(guildId), targetId], { type: 'guild:member-update', payload: { guildId, action: 'kick', userId: targetId } });
    refreshIdentities([targetId]);
    await resolveSuccession(guildId);
  });
}

export async function adminSetCap(actorId: string | null, guildId: string, raw: unknown): Promise<number> {
  return runRequiredBundle('domain', 'guildService:admin-cap', async () => {
    const guild = await loadLiveGuild(guildId);
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < GUILD_MIN_MAX_MEMBERS || raw > GUILD_STAFF_MAX_MEMBERS) {
      throw new GuildError(400, `maxMembers must be ${GUILD_MIN_MAX_MEMBERS}-${GUILD_STAFF_MAX_MEMBERS}.`);
    }
    if (raw < guild.memberCount) throw new GuildError(400, 'maxMembers cannot be below the current member count.');
    await runRequiredMutation('domain', '4e8dc5db646ed4ceda23f4e5', { stage: 'primary-write-unconfirmed', guildId }, () => prisma.guild.update({
      where: { id: guildId }, data: { maxMembers: raw },
    }), isPrismaAtomicRefusal);
    await audit('guild_staff_set_cap', actorId, guildId, { from: guild.maxMembers, to: raw });
    notifyUsers(await memberIdsOf(guildId), { type: 'guild:updated', payload: { guildId, fields: ['maxMembers'], guild: serializeGuild({ ...guild, maxMembers: raw }, { includeMotd: true }) } });
    return raw;
  });
}

export async function adminGetGuild(guildId: string) {
  const profile = await getGuildProfile(guildId, null, { staff: true });
  const members = await listMembers(guildId, null, { staff: true });
  return { ...profile, members };
}

/** MCP / staff summary used by the read-only MCP guild list. */
export async function summarizeGuilds(limit = 100) {
  const rows = await prisma.guild.findMany({
    where: { disbandedAt: null },
    orderBy: GUILD_DIRECTORY_ORDER,
    take: Math.min(Math.max(limit, 1), 500),
    include: { master: { select: NAME_SELECT } },
  });
  return rows.map(row => ({
    id: row.id,
    name: row.name,
    tag: row.tag ?? null,
    recruitment: row.recruitment,
    memberCount: row.memberCount,
    maxMembers: row.maxMembers,
    activeMembers7d: row.activeMembers7d,
    messages7d: row.messages7d,
    activityScore: row.activityScore,
    masterName: row.master ? displayNameOf(row.master) : null,
    lastMessageAt: row.lastMessageAt ? row.lastMessageAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  }));
}
