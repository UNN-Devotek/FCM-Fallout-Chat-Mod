/**
 * Guild rules that need no database: limits, rank permissions, tag and name
 * validation, colour resolution and directory ranking. Everything here is pure
 * so the policy is unit-tested once and every surface (REST, WS, `/c`, staff
 * tools, the activity job) applies the same rules.
 *
 * Spec: docs/product/guilds.md.
 */
import { FREE_COLORS } from '../cosmetics/presets';

// ── Limits ────────────────────────────────────────────────────────────────────

export const GUILD_DEFAULT_MAX_MEMBERS = 50;
/** Guild Masters may set the cap between these bounds; staff may raise it further. */
export const GUILD_MIN_MAX_MEMBERS = 2;
export const GUILD_GM_MAX_MEMBERS = 50;
export const GUILD_STAFF_MAX_MEMBERS = 500;
export const GUILD_MAX_PENDING_APPLICATIONS = 3;
export const GUILD_INVITE_EXPIRY_DAYS = 7;
export const GUILD_NAME_HOLD_DAYS = 30;
export const GUILD_TAG_CHANGE_DAYS = 30;
/** Tag changes allowed in any rolling GUILD_TAG_CHANGE_DAYS window. */
export const GUILD_TAG_CHANGES_PER_WINDOW = 3;
export const GUILD_MASTER_INACTIVE_DAYS = 60;
export const GUILD_MIN_ACCOUNT_AGE_DAYS = 3;
/** last_active_at is written at most this often per member. */
export const GUILD_ACTIVITY_TOUCH_MS = 60 * 60 * 1000;
export const GUILD_NAME_MIN = 3;
export const GUILD_NAME_MAX = 24;
export const GUILD_DESCRIPTION_MAX = 300;
export const GUILD_MOTD_MAX = 200;
export const GUILD_APPLICATION_MESSAGE_MAX = 200;
export const GUILD_MESSAGE_MAX = 500;
/** Activity: each member's 7-day message contribution is capped. */
export const GUILD_ACTIVITY_MEMBER_MESSAGE_CAP = 50;
export const GUILD_ACTIVITY_ACTIVE_MEMBER_WEIGHT = 25;

export const DAY_MS = 24 * 60 * 60 * 1000;

// ── Ranks ─────────────────────────────────────────────────────────────────────

export type GuildRank = 'master' | 'officer' | 'member';
export type GuildRecruitment = 'open' | 'apply' | 'invite';
export const GUILD_RECRUITMENT_MODES: readonly GuildRecruitment[] = ['open', 'apply', 'invite'];

const RANK_ORDER: Record<GuildRank, number> = { member: 1, officer: 2, master: 3 };

export function rankAtLeast(rank: GuildRank | null | undefined, required: GuildRank): boolean {
  return !!rank && RANK_ORDER[rank] >= RANK_ORDER[required];
}

/** Invite users and approve/deny applications: Officers and the Guild Master. */
export function canManageRecruits(rank: GuildRank | null | undefined): boolean {
  return rankAtLeast(rank, 'officer');
}

/** Set the message of the day: Officers and the Guild Master. */
export function canSetMotd(rank: GuildRank | null | undefined): boolean {
  return rankAtLeast(rank, 'officer');
}

/** Name, tag, colour, description, emblem, recruitment, cap, ranks, transfer, disband. */
export function isGuildMaster(rank: GuildRank | null | undefined): boolean {
  return rank === 'master';
}

/**
 * Kick rules: an Officer may remove Members only; the Guild Master may remove
 * anyone but themself; Members may remove nobody.
 */
export function canKick(actorRank: GuildRank | null | undefined, targetRank: GuildRank, isSelf: boolean): boolean {
  if (isSelf || !actorRank) return false;
  if (actorRank === 'master') return targetRank !== 'master';
  if (actorRank === 'officer') return targetRank === 'member';
  return false;
}

/** Members and Officers leave freely; the Guild Master must transfer or disband first. */
export function canLeave(rank: GuildRank): boolean {
  return rank !== 'master';
}

/** The Guild Master is "inactive" once their last authenticated activity is 60+ days old. */
export function isMasterInactive(lastActiveAt: Date | null, joinedAt: Date, now: Date): boolean {
  const seen = lastActiveAt ?? joinedAt;
  return now.getTime() - seen.getTime() >= GUILD_MASTER_INACTIVE_DAYS * DAY_MS;
}

export function accountOldEnough(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() >= GUILD_MIN_ACCOUNT_AGE_DAYS * DAY_MS;
}

export interface TagChangeAllowance {
  /** Changes inside the current rolling window, oldest first. */
  recent: Date[];
  changesLeft: number;
  /** Earliest time the tag may change again, or null when it may change now. */
  nextChangeAt: Date | null;
}

/**
 * A guild may change its tag GUILD_TAG_CHANGES_PER_WINDOW times in any rolling
 * GUILD_TAG_CHANGE_DAYS window. `history` holds the change times; guilds whose tag
 * changed before the history existed carry only `legacyChangedAt`, which counts as
 * one change.
 */
export function tagChangeAllowance(history: readonly Date[] | null | undefined, legacyChangedAt: Date | null, now: Date): TagChangeAllowance {
  const windowStart = now.getTime() - GUILD_TAG_CHANGE_DAYS * DAY_MS;
  const all = history && history.length > 0 ? [...history] : legacyChangedAt ? [legacyChangedAt] : [];
  const recent = all
    .filter(at => at.getTime() > windowStart)
    .sort((a, b) => a.getTime() - b.getTime())
    .slice(-GUILD_TAG_CHANGES_PER_WINDOW);
  const changesLeft = GUILD_TAG_CHANGES_PER_WINDOW - recent.length;
  const nextChangeAt = changesLeft > 0 ? null : new Date(recent[0].getTime() + GUILD_TAG_CHANGE_DAYS * DAY_MS);
  return { recent, changesLeft, nextChangeAt };
}

// ── Colour ────────────────────────────────────────────────────────────────────

/** Guild colours are the free name-colour presets, stored by id. */
export function resolveGuildColor(presetId: string | null | undefined): string | null {
  if (!presetId) return null;
  return FREE_COLORS.find(color => color.id === presetId)?.hex ?? null;
}

export function isValidGuildColor(presetId: unknown): presetId is string {
  return typeof presetId === 'string' && FREE_COLORS.some(color => color.id === presetId);
}

export const DEFAULT_GUILD_COLOR = FREE_COLORS[0].id;

// ── Names ─────────────────────────────────────────────────────────────────────

// eslint-disable-next-line no-control-regex
const CONTROL_RE = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\ufeff]');

/** Trim and collapse internal whitespace. */
export function cleanGuildName(raw: string): string {
  return raw.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

/** Comparison key for "unique ignoring case". */
export function normalizeGuildName(raw: string): string {
  return cleanGuildName(raw).toLowerCase();
}

export type NameRejection = 'name_required' | 'name_length' | 'name_characters';

export function checkGuildNameFormat(raw: unknown): { ok: true; name: string; normalized: string } | { ok: false; reason: NameRejection } {
  if (typeof raw !== 'string') return { ok: false, reason: 'name_required' };
  const name = cleanGuildName(raw);
  if (!name) return { ok: false, reason: 'name_required' };
  if (CONTROL_RE.test(name)) return { ok: false, reason: 'name_characters' };
  if (name.length < GUILD_NAME_MIN || name.length > GUILD_NAME_MAX) return { ok: false, reason: 'name_length' };
  return { ok: true, name, normalized: name.toLowerCase() };
}

// ── Tags ──────────────────────────────────────────────────────────────────────

export const GUILD_TAG_RE = /^[A-Z0-9]{2,5}$/;

/**
 * Staff/brand impersonation. Staff extend this at runtime through the
 * `guild_reserved_tags` system setting (see guildService.getReservedTags).
 */
export const BASE_RESERVED_GUILD_TAGS: readonly string[] = [
  'FCM', 'MOD', 'MODS', 'ADMIN', 'ADMN', 'ADM', 'STAFF', 'STAF', 'DEV', 'DEVS', 'OWNER', 'OWNR',
  'BETH', 'BGS', 'FO76', 'HELP', 'SYS', 'SYSOP', 'BOT', 'BOTS', 'NEXUS', 'FCMOD', 'SUPRT',
];

/**
 * Curated short-tag blocklist: slurs and profanity that fit in five characters.
 * Stored base64-encoded (comma-separated, uppercase) so the source does not
 * carry the words as plain text. Entries are matched after the leetspeak fold,
 * both as the whole tag and as a substring.
 */
const SHORT_TAG_BLOCKLIST_B64 =
  'RlVDSyxGVUssRkNLLEZVUSxGVkNLLEZVS0ssU0hJVCxTSFQsQ1VOVCxLVU5ULFRXQVQsRElDSyxDT0NLLEtPQ0ssUFVTU1ksUFVTWSxTTFVULFdIT1JFLEhPQVIsQ1VNLEpJWlosSklaLFRJVFMsVElUVFksQklUQ0gsQlRDSCxCSUNILFBFTklTLFBPUk4sRElMRE8sQk9PQixXQU5LLFdBTktSLFBSSUNLLE1JTEYsVEhPVCxDVUNLLEZBUCxOSUdHLE5JR0EsTklHUixOSUdFUixOSUdHQSxOSUdMVCxORUdSTyxGQUcsRkFHRyxGQUdPVCxGR1QsS0lLRSxLWUtFLFNQSUMsU1BJSyxDSElOSyxDSE5LLEdPT0ssQ09PTixKSUdBLERZS0UsVFJBTlksVFJBTk4sUkVUUkQsUlRBUkQsU1BBWixOQVpJLEhFSUwsSElUTFIsSFRMUixLS0ssMTQ4OCxQRURPLE5PTkNFLFJBUFNU';

let decodedBlocklist: string[] | null = null;
export function shortTagBlocklist(): string[] {
  if (!decodedBlocklist) {
    decodedBlocklist = Buffer.from(SHORT_TAG_BLOCKLIST_B64, 'base64').toString('utf8')
      .split(',').map(entry => foldLeetspeak(entry.trim().toUpperCase())).filter(Boolean);
  }
  return decodedBlocklist;
}

const LEET_FOLD: Record<string, string> = { '0': 'O', '1': 'I', '3': 'E', '4': 'A', '5': 'S', '7': 'T', '8': 'B' };

/** 0->O, 1->I, 3->E, 4->A, 5->S, 7->T, 8->B on an uppercase tag. */
export function foldLeetspeak(tag: string): string {
  return tag.replace(/[0134578]/g, digit => LEET_FOLD[digit] ?? digit);
}

export function normalizeGuildTag(raw: string): string {
  return raw.trim().toUpperCase();
}

export type TagRejection = 'tag_format' | 'tag_reserved' | 'tag_blocked' | 'tag_prohibited';

export const TAG_REJECTION_MESSAGES: Record<TagRejection | 'tag_taken' | 'tag_held' | 'tag_cooldown', string> = {
  tag_format: 'Tags are 2-5 characters, letters A-Z and digits 0-9 only.',
  tag_reserved: 'That tag is reserved.',
  tag_blocked: 'That tag is not allowed.',
  tag_prohibited: 'That tag is not allowed.',
  tag_taken: 'Another guild already uses that tag.',
  tag_held: 'That tag belonged to a recently disbanded guild and cannot be reused yet.',
  tag_cooldown: 'The guild tag can be changed at most 3 times every 30 days.',
};

/**
 * Steps 1-4 of tag moderation (format, reserved, blocklist, prohibited phrases).
 * Uniqueness and holds (step 5) need the database and live in guildService.
 * `findProhibitedPhrase` is injected so this stays pure and testable.
 */
export async function checkGuildTag(
  raw: unknown,
  deps: {
    reserved: Iterable<string>;
    findProhibitedPhrase: (text: string) => Promise<string | null> | string | null;
  },
): Promise<{ ok: true; tag: string } | { ok: false; reason: TagRejection }> {
  if (typeof raw !== 'string') return { ok: false, reason: 'tag_format' };
  const tag = normalizeGuildTag(raw);
  if (!GUILD_TAG_RE.test(tag)) return { ok: false, reason: 'tag_format' };

  const folded = foldLeetspeak(tag);
  const reserved = new Set([...deps.reserved].map(value => normalizeGuildTag(value)));
  if (reserved.has(tag) || reserved.has(folded)) return { ok: false, reason: 'tag_reserved' };

  for (const entry of shortTagBlocklist()) {
    if (folded === entry || folded.includes(entry) || tag.includes(entry)) return { ok: false, reason: 'tag_blocked' };
  }

  if (await deps.findProhibitedPhrase(tag) || (folded !== tag && await deps.findProhibitedPhrase(folded))) {
    return { ok: false, reason: 'tag_prohibited' };
  }
  return { ok: true, tag };
}

// ── Activity ranking ──────────────────────────────────────────────────────────

/** Sum each member's 7-day messages with a per-member cap. */
export function cappedMessageTotal(perMemberCounts: Iterable<number>): number {
  let total = 0;
  for (const count of perMemberCounts) total += Math.min(Math.max(0, count), GUILD_ACTIVITY_MEMBER_MESSAGE_CAP);
  return total;
}

export function activityScore(activeMembers7d: number, messages7d: number): number {
  return activeMembers7d * GUILD_ACTIVITY_ACTIVE_MEMBER_WEIGHT + messages7d;
}

export interface RankableGuild { id: string; activityScore: number; memberCount: number; createdAt: Date | string }

/** Directory order: activity_score desc, member_count desc, created_at asc (id breaks ties). */
export function compareGuildRank(a: RankableGuild, b: RankableGuild): number {
  if (b.activityScore !== a.activityScore) return b.activityScore - a.activityScore;
  if (b.memberCount !== a.memberCount) return b.memberCount - a.memberCount;
  const created = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  if (created !== 0) return created;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Prisma orderBy matching compareGuildRank. */
export const GUILD_DIRECTORY_ORDER = [
  { activityScore: 'desc' as const },
  { memberCount: 'desc' as const },
  { createdAt: 'asc' as const },
  { id: 'asc' as const },
];

export interface GuildActivityStats {
  memberCount: number;
  activeMembers7d: number;
  messages7d: number;
  activityScore: number;
}

/**
 * Aggregate 7-day activity per guild. A member counts their guild-chat
 * messages in their current guild plus their public-chat messages; each
 * member's total is capped before summing so one spammer cannot carry a guild.
 */
export function computeGuildActivity(
  members: Array<{ guildId: string; userId: string }>,
  guildMessageCounts: Array<{ guildId: string; userId: string; count: number }>,
  publicMessageCounts: Array<{ userId: string; count: number }>,
): Map<string, GuildActivityStats> {
  const guildChat = new Map<string, number>();
  for (const row of guildMessageCounts) guildChat.set(`${row.guildId}:${row.userId}`, (guildChat.get(`${row.guildId}:${row.userId}`) ?? 0) + row.count);
  const publicChat = new Map<string, number>();
  for (const row of publicMessageCounts) publicChat.set(row.userId, (publicChat.get(row.userId) ?? 0) + row.count);

  const perGuild = new Map<string, { members: number; active: number; counts: number[] }>();
  for (const member of members) {
    const entry = perGuild.get(member.guildId) ?? { members: 0, active: 0, counts: [] };
    const total = (guildChat.get(`${member.guildId}:${member.userId}`) ?? 0) + (publicChat.get(member.userId) ?? 0);
    entry.members += 1;
    if (total > 0) entry.active += 1;
    entry.counts.push(total);
    perGuild.set(member.guildId, entry);
  }
  const result = new Map<string, GuildActivityStats>();
  for (const [guildId, entry] of perGuild) {
    const messages7d = cappedMessageTotal(entry.counts);
    result.set(guildId, {
      memberCount: entry.members,
      activeMembers7d: entry.active,
      messages7d,
      activityScore: activityScore(entry.active, messages7d),
    });
  }
  return result;
}
