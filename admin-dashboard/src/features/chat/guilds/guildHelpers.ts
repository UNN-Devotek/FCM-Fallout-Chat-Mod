/**
 * Pure guild helpers shared by ChatOverlay and GuildPanel. Everything here is
 * side-effect free so it can be unit-tested without rendering the overlay
 * (see __tests__/guildHelpers.test.ts). Rules come from docs/product/guilds.md.
 */
import { guildColorHex, safeGuildHex } from './guildColors';
import type {
  GuildDetail, GuildDirectoryPage, GuildInvite, GuildInviteCandidate, GuildMe, GuildMember, GuildOwnApplication,
  GuildRank, GuildRecruitment, GuildReviewApplication, GuildSummary,
} from './guildTypes';

/** Synthetic main-tab id for the Guild tab (replaces the old Party tab id). */
export const GUILD_MAIN_ID = '__guild__';

export const GUILD_TAG_MIN = 2;
export const GUILD_TAG_MAX = 5;
export const GUILD_NAME_MIN = 3;
export const GUILD_NAME_MAX = 24;
export const GUILD_DESCRIPTION_MAX = 300;
export const GUILD_MOTD_MAX = 200;
export const GUILD_APPLICATION_MAX = 200;
export const GUILD_MEMBER_CAP_MIN = 2;
export const GUILD_MEMBER_CAP_MAX = 50;

export const GUILD_RANK_LABELS: Record<GuildRank, string> = {
  master: 'Guild Master',
  officer: 'Officer',
  member: 'Member',
};

export const GUILD_RECRUITMENT_LABELS: Record<GuildRecruitment, string> = {
  open: 'Open',
  apply: 'Apply',
  invite: 'Invite only',
};

const RANK_ORDER: Record<GuildRank, number> = { master: 0, officer: 1, member: 2 };

// ── Tag and name input ───────────────────────────────────────────────────────

/** Live tag input filter: uppercase, `A-Z0-9` only, at most 5 characters. */
export function normalizeGuildTagInput(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, GUILD_TAG_MAX);
}

/** Client-side format check. The server still runs reserved/blocklist/uniqueness checks. */
export function validateGuildTag(tag: string): string | null {
  if (tag.length === 0) return 'Pick a tag (2-5 letters or numbers).';
  if (!/^[A-Z0-9]+$/.test(tag)) return 'Tags use A-Z and 0-9 only.';
  if (tag.length < GUILD_TAG_MIN) return `Tags need at least ${GUILD_TAG_MIN} characters.`;
  if (tag.length > GUILD_TAG_MAX) return `Tags are at most ${GUILD_TAG_MAX} characters.`;
  return null;
}

export function validateGuildName(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed.length < GUILD_NAME_MIN) return `Names need at least ${GUILD_NAME_MIN} characters.`;
  if (trimmed.length > GUILD_NAME_MAX) return `Names are at most ${GUILD_NAME_MAX} characters.`;
  return null;
}

export function clampGuildMemberCap(value: number): number {
  if (!Number.isFinite(value)) return GUILD_MEMBER_CAP_MAX;
  return Math.max(GUILD_MEMBER_CAP_MIN, Math.min(GUILD_MEMBER_CAP_MAX, Math.round(value)));
}

/**
 * Friendly text for a server rejection. The backend answers with RFC 7807
 * Problem Details plus a machine `code` (GuildError codes in
 * backend/src/services/guilds/guildService.ts). Codes listed here get stable
 * wording; every other code (for example `not_eligible`, whose `detail` names
 * the exact reason) shows the server `detail` verbatim.
 */
const GUILD_ERROR_CODES: Record<string, string> = {
  tag_format: 'Tags must be 2-5 characters, A-Z and 0-9 only.',
  tag_reserved: 'That tag is reserved.',
  tag_blocked: 'That tag is not allowed.',
  tag_prohibited: 'That tag is not allowed.',
  tag_taken: 'Another guild already uses that tag.',
  tag_held: 'That tag belonged to a guild disbanded in the last 30 days and is on hold.',
  tag_cooldown: 'Tags can be changed at most 3 times every 30 days.',
  name_taken: 'Another guild already uses that name.',
  name_held: 'That name belonged to a guild disbanded in the last 30 days and is on hold.',
  name_blocked: 'That name is not allowed.',
  already_in_guild: 'You are already in a guild.',
  guild_full: 'This guild is full.',
  application_limit: 'You can have at most 3 pending applications.',
  already_applied: 'You already applied to this guild.',
  already_invited: 'That player already has a pending invite.',
  target_in_guild: 'That player is already in a guild.',
};

export function guildErrorMessage(err: unknown, fallback = 'Something went wrong.'): string {
  if (!err || typeof err !== 'object') return fallback;
  const e = err as { message?: unknown; data?: { code?: unknown; detail?: unknown } };
  const code = typeof e.data?.code === 'string' ? e.data.code : null;
  if (code && GUILD_ERROR_CODES[code]) return GUILD_ERROR_CODES[code];
  if (typeof e.data?.detail === 'string' && e.data.detail) return e.data.detail;
  if (typeof e.message === 'string' && e.message) return e.message;
  return fallback;
}

// ── Rank permissions ─────────────────────────────────────────────────────────

export interface GuildPermissions {
  canChat: boolean;
  /** Officers may claim leadership after 60 days of Guild Master inactivity (server-checked). */
  canClaim: boolean;
  canLeave: boolean;
  canInvite: boolean;
  canReviewApplications: boolean;
  canSetMotd: boolean;
  canEditSettings: boolean;
  canPromote: boolean;
  canTransfer: boolean;
  canDisband: boolean;
}

/** Spec "Rank permissions" table. A null rank (not a member) gets nothing. */
export function guildPermissions(rank: GuildRank | null | undefined): GuildPermissions {
  const isMaster = rank === 'master';
  const isOfficerPlus = rank === 'master' || rank === 'officer';
  return {
    canChat: !!rank,
    canClaim: rank === 'officer',
    canLeave: rank === 'officer' || rank === 'member',
    canInvite: isOfficerPlus,
    canReviewApplications: isOfficerPlus,
    canSetMotd: isOfficerPlus,
    canEditSettings: isMaster,
    canPromote: isMaster,
    canTransfer: isMaster,
    canDisband: isMaster,
  };
}

/** Officers may kick Members only; the GM may kick anyone but themself. */
export function canKickGuildMember(
  actor: { userId: string; rank: GuildRank | null | undefined },
  target: { userId: string; rank: GuildRank },
): boolean {
  if (!actor.rank || actor.userId === target.userId) return false;
  if (actor.rank === 'master') return true;
  if (actor.rank === 'officer') return target.rank === 'member';
  return false;
}

export type GuildMemberAction = 'promote' | 'demote' | 'transfer' | 'kick';

/** Actions the actor can take on one roster row, in menu order. */
export function guildMemberActions(
  actor: { userId: string; rank: GuildRank | null | undefined },
  target: { userId: string; rank: GuildRank },
): GuildMemberAction[] {
  const out: GuildMemberAction[] = [];
  if (actor.userId === target.userId) return out;
  if (actor.rank === 'master') {
    if (target.rank === 'member') out.push('promote');
    if (target.rank === 'officer') out.push('demote');
    out.push('transfer');
  }
  if (canKickGuildMember(actor, target)) out.push('kick');
  return out;
}

/** Roster order: Guild Master, Officers, Members; online first; then name. */
export function sortGuildRoster<T extends Pick<GuildMember, 'rank' | 'online' | 'username'>>(members: readonly T[]): T[] {
  return [...members].sort((a, b) =>
    (RANK_ORDER[a.rank] - RANK_ORDER[b.rank])
    || (Number(b.online) - Number(a.online))
    || a.username.localeCompare(b.username, undefined, { sensitivity: 'base' }));
}

// ── Directory ────────────────────────────────────────────────────────────────

/**
 * Client-side search/filter over a directory page. The server already ranks the
 * list (activity score, member count, age) and accepts `q`/`recruitment`; this
 * keeps the visible list consistent while a debounced request is in flight and
 * never reorders it.
 */
export function filterGuildDirectory<T extends Pick<GuildSummary, 'name' | 'tag' | 'recruitment'>>(
  guilds: readonly T[],
  opts: { q?: string; recruitment?: GuildRecruitment | 'all' },
): T[] {
  const q = (opts.q ?? '').trim().toLowerCase();
  const rec = opts.recruitment ?? 'all';
  return guilds.filter(g => {
    if (rec !== 'all' && g.recruitment !== rec) return false;
    if (!q) return true;
    return g.name.toLowerCase().includes(q) || (g.tag ?? '').toLowerCase().includes(q);
  });
}

export type GuildDirectoryAction = 'view' | 'member' | 'join' | 'apply' | 'applied' | 'invited' | 'invite-only' | 'full';

/** Which control a directory row shows for the viewer. Public mode never offers actions. */
export function guildDirectoryAction(
  guild: Pick<GuildSummary, 'id' | 'recruitment' | 'memberCount' | 'maxMembers'>,
  viewer: {
    isPublicMode: boolean;
    myGuildId: string | null;
    appliedGuildIds: readonly string[];
    invitedGuildIds: readonly string[];
  },
): GuildDirectoryAction {
  if (viewer.isPublicMode) return 'view';
  if (viewer.myGuildId === guild.id) return 'member';
  if (viewer.invitedGuildIds.includes(guild.id)) return 'invited';
  if (viewer.myGuildId) return 'view';
  if (guild.maxMembers > 0 && guild.memberCount >= guild.maxMembers) return 'full';
  if (guild.recruitment === 'open') return 'join';
  if (guild.recruitment === 'apply') return viewer.appliedGuildIds.includes(guild.id) ? 'applied' : 'apply';
  return 'invite-only';
}

// ── Feed inclusion ───────────────────────────────────────────────────────────

/** Pure gate shared by rendering and live-notification paths. */
export function isGuildMutedForModerator(
  m: { channelId: string; source?: string },
  ctx: { isMod: boolean; isPublicMode: boolean; mutedGuildIds?: readonly string[] | ReadonlySet<string> },
): boolean {
  if (!ctx.isMod || ctx.isPublicMode || m.source !== 'guild') return false;
  const muted = ctx.mutedGuildIds ?? [];
  return Array.isArray(muted) ? muted.includes(m.channelId) : (muted as ReadonlySet<string>).has(m.channelId);
}

/**
 * Whether a message belongs in the main feed (website Feed tab / overlay General).
 * First match wins:
 *  1. The feed-parent channel itself, or one of its child sub-channels.
 *  2. A moderator's muted guild ids are excluded from this aggregate view (before
 *     own-guild inclusion, so a moderator can mute their own guild as well).
 *  3. The viewer's own guild chat (`source: 'guild'`, `channelId` = guild id).
 *  4. Privileged observer visibility: moderators (never in public mode) see every
 *     guild message the server sends them. Regular users never receive foreign
 *     guild frames, so this cannot leak.
 */
export function shouldShowInMainFeed(
  m: { channelId: string; source?: string },
  ctx: {
    feedParentId: string;
    childIds: readonly string[];
    myGuildId: string | null;
    isMod: boolean;
    isPublicMode: boolean;
    mutedGuildIds?: readonly string[];
  },
): boolean {
  if (m.channelId === ctx.feedParentId) return true;
  if (ctx.childIds.includes(m.channelId)) return true;
  if (m.source !== 'guild') return false;
  if (ctx.isPublicMode) return false;
  if (isGuildMutedForModerator(m, ctx)) return false;
  if (ctx.myGuildId && m.channelId === ctx.myGuildId) return true;
  return ctx.isMod;
}

// ── /c command ───────────────────────────────────────────────────────────────

export type GuildCommandResult =
  | { kind: 'send'; content: string }
  | { kind: 'no-guild' }
  | { kind: 'empty' };

/**
 * `/c <message>` sends to the caller's guild. The client routes it to
 * `guild:send` itself (instant local feedback, no channel round-trip); the
 * backend's own `/c` handler stays a fallback for other clients. Returns null
 * when the text is not a `/c` command.
 */
export function resolveGuildCommand(text: string, hasGuild: boolean): GuildCommandResult | null {
  const match = /^\/c(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  const content = (match[1] ?? '').trim();
  if (!hasGuild) return { kind: 'no-guild' };
  if (!content) return { kind: 'empty' };
  return { kind: 'send', content };
}

// ── /guild command ───────────────────────────────────────────────────────────

export type GuildTextCommand =
  /** Open a Guild view (directory search text for `find`). */
  | { kind: 'view'; view: GuildTabView; query: string }
  /** Moderator: mute or unmute one guild's chat in the General feed. */
  | { kind: 'mute'; muted: boolean; ref: string }
  /** Everything else runs on the server (same command set as the HUD and Discord). */
  | { kind: 'server' };

const GUILD_VIEW_VERBS: Record<string, GuildTabView> = {
  roster: 'roster', members: 'roster', settings: 'settings', info: 'settings',
  directory: 'directory', list: 'directory', find: 'directory', search: 'directory',
};

/**
 * `/guild <verb> ...` in the overlay. View verbs switch the Guild tab locally (the HUD
 * gets the same views as text); moderator mute verbs also update the overlay's own
 * mute list. Null when the text is not a `/guild` command.
 */
export function resolveGuildTextCommand(text: string, opts: { isMod: boolean }): GuildTextCommand | null {
  const match = /^[/.]guild(?:\s+(\S+)(?:\s+([\s\S]*))?)?$/i.exec(text.trim());
  if (!match) return null;
  const verb = (match[1] ?? '').toLowerCase();
  const rest = (match[2] ?? '').trim();
  const view = GUILD_VIEW_VERBS[verb];
  if (view) return { kind: 'view', view, query: view === 'directory' ? rest : '' };
  if (opts.isMod && (verb === 'mute' || verb === 'unmute') && rest) {
    return { kind: 'mute', muted: verb === 'mute', ref: rest.replace(/^["']|["']$/g, '') };
  }
  return { kind: 'server' };
}

/**
 * The wire form of a guild command: `.guild ...` becomes `/guild ...`. The server only runs
 * text that starts with `/` as a command, so a `.guild` alias sent as-is would be posted as
 * an ordinary chat message.
 */
export function slashGuildText(text: string): string {
  return text.trim().replace(/^\.guild\b/i, '/guild');
}

/** Find a known guild by tag (case-insensitive) or exact name. */
export function findGuildByRef<G extends { tag: string | null; name: string }>(guilds: Iterable<G>, ref: string): G | null {
  const wanted = ref.trim().toLowerCase();
  if (!wanted) return null;
  let byName: G | null = null;
  for (const guild of guilds) {
    if (guild.tag && guild.tag.toLowerCase() === wanted) return guild;
    if (!byName && guild.name.toLowerCase() === wanted) byName = guild;
  }
  return byName;
}

// ── Name row composition ─────────────────────────────────────────────────────

export type NameRowPart =
  | { kind: 'guild'; text: string; color: string | null }
  | { kind: 'tag'; text: string }
  | { kind: 'star' }
  | { kind: 'name'; text: string };

/**
 * Render order everywhere a name is shown: `[GUILD]` chip in the guild color,
 * then the supporter `[tag]`, then the star badge, then the name.
 */
export function composeNameRow(input: {
  name: string;
  guildTag?: string | null;
  guildColor?: string | null;
  tag?: string | null;
  hasStar?: boolean;
}): NameRowPart[] {
  const parts: NameRowPart[] = [];
  const guildTag = typeof input.guildTag === 'string' ? input.guildTag.trim() : '';
  if (guildTag) parts.push({ kind: 'guild', text: `[${guildTag}]`, color: safeGuildHex(input.guildColor) });
  if (input.tag) parts.push({ kind: 'tag', text: `[${input.tag}]` });
  if (input.hasStar) parts.push({ kind: 'star' });
  parts.push({ kind: 'name', text: input.name });
  return parts;
}

// ── Normalizers (tolerant readers for the REST contract) ─────────────────────

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const rank = (v: unknown): GuildRank | null => (v === 'master' || v === 'officer' || v === 'member' ? v : null);
const recruitment = (v: unknown): GuildRecruitment => (v === 'open' || v === 'apply' || v === 'invite' ? v : 'invite');

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw | null => (v && typeof v === 'object' ? v as Raw : null);

/**
 * `serializeGuild` on the backend sends the preset id as `color` and its hex as
 * `colorHex`. A `color` that is already a hex is accepted as the hex.
 */
export function normalizeGuildSummary(raw: unknown): GuildSummary | null {
  const g = obj(raw);
  if (!g || !str(g.id) || !str(g.name)) return null;
  const rawColor = str(g.color);
  const colorIsHex = !!safeGuildHex(rawColor);
  const colorPresetId = colorIsHex ? null : rawColor;
  const tag = str(g.tag);
  return {
    id: g.id as string,
    name: g.name as string,
    tag: tag ? tag.toUpperCase() : null,
    colorPresetId,
    color: safeGuildHex(g.colorHex) ?? (colorIsHex ? safeGuildHex(rawColor) : null) ?? guildColorHex(colorPresetId),
    description: str(g.description),
    emblemUrl: str(g.emblemUrl),
    recruitment: recruitment(g.recruitment),
    memberCount: num(g.memberCount),
    maxMembers: num(g.maxMembers, GUILD_MEMBER_CAP_MAX),
    activeMembers7d: num(g.activeMembers7d),
  };
}

export function normalizeGuildDetail(raw: unknown): GuildDetail | null {
  const base = normalizeGuildSummary(raw);
  if (!base) return null;
  const g = raw as Raw;
  return {
    ...base,
    motd: str(g.motd),
    tagChangedAt: str(g.tagChangedAt),
    tagChangesLeft: typeof g.tagChangesLeft === 'number' && Number.isFinite(g.tagChangesLeft) ? Math.max(0, Math.floor(g.tagChangesLeft)) : null,
    nextTagChangeAt: str(g.nextTagChangeAt),
    createdAt: str(g.createdAt),
  };
}

export function normalizeGuildMember(raw: unknown): GuildMember | null {
  const m = obj(raw);
  const userId = m ? str(m.userId) ?? str(m.user_id) : null;
  const r = m ? rank(m.rank) : null;
  if (!m || !userId || !r) return null;
  return {
    userId,
    username: str(m.displayName) ?? str(m.username) ?? 'Unknown',
    rank: r,
    online: m.online === true,
    joinedAt: str(m.joinedAt) ?? str(m.joined_at),
    avatarUrl: str(m.avatarUrl),
  };
}

/**
 * A pending invite from `GET /api/guilds/me` (`id`) or a live `guild:invite`
 * frame (`inviteId`). The guild color arrives as `guildColorHex`.
 */
export function normalizeGuildInvite(raw: unknown): GuildInvite | null {
  const i = obj(raw);
  const id = i ? str(i.id) ?? str(i.inviteId) : null;
  if (!i || !id || !str(i.guildId)) return null;
  return {
    id,
    guildId: i.guildId as string,
    guildName: str(i.guildName) ?? 'A guild',
    guildTag: str(i.guildTag),
    guildColor: safeGuildHex(i.guildColorHex) ?? safeGuildHex(i.guildColor),
    inviterName: str(i.inviterName) ?? 'Someone',
    createdAt: str(i.createdAt),
  };
}

export function normalizeOwnApplication(raw: unknown): GuildOwnApplication | null {
  const a = obj(raw);
  if (!a || !str(a.id) || !str(a.guildId)) return null;
  return {
    id: a.id as string,
    guildId: a.guildId as string,
    guildName: str(a.guildName) ?? 'A guild',
    guildTag: str(a.guildTag),
    message: str(a.message),
    createdAt: str(a.createdAt),
  };
}

export function normalizeReviewApplication(raw: unknown): GuildReviewApplication | null {
  const a = obj(raw);
  if (!a || !str(a.id) || !str(a.applicantId)) return null;
  return {
    id: a.id as string,
    applicantId: a.applicantId as string,
    applicantName: str(a.applicantName) ?? 'Unknown',
    message: str(a.message),
    createdAt: str(a.createdAt),
  };
}

const list = <T>(v: unknown, f: (x: unknown) => T | null): T[] =>
  (Array.isArray(v) ? v.map(f).filter((x): x is T => x !== null) : []);

export function normalizeGuildMe(raw: unknown): GuildMe {
  const m = obj(raw) ?? {};
  const guild = normalizeGuildDetail(m.guild);
  return {
    guild,
    rank: guild ? rank(m.rank) ?? 'member' : null,
    pendingApplicationCount: guild ? num(m.pendingApplicationCount) : 0,
    invites: list(m.invites, normalizeGuildInvite),
    applications: list(m.applications, normalizeOwnApplication),
  };
}

export function normalizeGuildDirectory(raw: unknown): GuildDirectoryPage {
  const d = obj(raw) ?? {};
  return { guilds: list(d.guilds, normalizeGuildSummary), nextCursor: str(d.nextCursor) };
}

export function normalizeGuildMembers(raw: unknown): GuildMember[] {
  return list(obj(raw)?.members, normalizeGuildMember);
}

export function normalizeReviewApplications(raw: unknown): GuildReviewApplication[] {
  return list(obj(raw)?.applications, normalizeReviewApplication);
}

function normalizeInviteCandidate(raw: unknown): GuildInviteCandidate | null {
  const u = obj(raw);
  const userId = u ? str(u.userId) : null;
  const displayName = u ? str(u.displayName) : null;
  if (!u || !userId || !displayName) return null;
  return { userId, displayName, avatarUrl: str(u.avatarUrl), inGuild: u.inGuild === true };
}

/** `GET /api/guilds/:id/invite-search` -> `{ users }`. */
export function normalizeInviteCandidates(raw: unknown): GuildInviteCandidate[] {
  return list(obj(raw)?.users, normalizeInviteCandidate);
}

/** Path for the Officer+ invite search (2+ characters; the server returns up to 10). */
export function guildInviteSearchPath(guildId: string, q: string): string {
  return `/api/guilds/${encodeURIComponent(guildId)}/invite-search?q=${encodeURIComponent(q.trim())}`;
}

/** Guild identity carried on a chat message or `user:identity_updated` frame. */
export function guildIdentityFromPayload(payload: Record<string, unknown> | null | undefined): { guildTag: string | null; guildColor: string | null } {
  const tag = typeof payload?.guildTag === 'string' && payload.guildTag.trim() ? payload.guildTag.trim().toUpperCase() : null;
  return { guildTag: tag, guildColor: tag ? safeGuildHex(payload?.guildColor) : null };
}

/**
 * When the tag may next be changed (spec: at most 3 times in any 30 days), or null
 * if now. The server sends `nextTagChangeAt`; `tagChangedAt` + 30 days is the same
 * moment, so it serves as the fallback for a server that predates that field.
 */
export function nextGuildTagChangeAt(
  guild: Pick<GuildDetail, 'tagChangedAt'> & Partial<Pick<GuildDetail, 'nextTagChangeAt'>>,
  now: number = Date.now(),
): Date | null {
  const next = guild.nextTagChangeAt
    ? Date.parse(guild.nextTagChangeAt)
    : guild.tagChangedAt ? Date.parse(guild.tagChangedAt) + 30 * 24 * 60 * 60 * 1000 : NaN;
  if (Number.isNaN(next)) return null;
  return next > now ? new Date(next) : null;
}

export type GuildTabView = 'chat' | 'roster' | 'settings' | 'directory';

/**
 * Sub-tabs of the Guild main tab. Members get their guild chat, roster and
 * settings (read-only info + leave for Members) before the directory; everyone
 * else, and every public visitor, only gets the directory.
 */
export function guildSubTabs(opts: { hasGuild: boolean; isPublicMode: boolean }): GuildTabView[] {
  if (opts.isPublicMode || !opts.hasGuild) return ['directory'];
  return ['chat', 'roster', 'settings', 'directory'];
}

/** Keep the current view when it is still offered, else fall back to the first tab. */
export function resolveGuildView(current: GuildTabView, opts: { hasGuild: boolean; isPublicMode: boolean }): GuildTabView {
  const tabs = guildSubTabs(opts);
  return tabs.includes(current) ? current : tabs[0];
}

// ── Socket frames and history rows ───────────────────────────────────────────

/** `guild:send` frame. The server resolves the guild from the session. */
export function guildSendFrame(content: string, now: Date = new Date()) {
  return { type: 'guild:send' as const, payload: { content, clientCreatedAt: now.toISOString() } };
}

/** `guild:history` frame; `before` pages older messages. */
export function guildHistoryFrame(before?: string) {
  return { type: 'guild:history' as const, payload: before ? { before } : {} };
}

type HistoryRow = Record<string, unknown>;

/**
 * Channel id of a `chat:history` row. Guild history (the reply to
 * `guild:history`) sends `channel_id` = guild id plus `source: 'guild'`, the
 * same shape as channel history; `guild_id` is accepted as a fallback only.
 */
export function historyRowChannelId(m: HistoryRow): string {
  const v = m.channel_id ?? m.channelId ?? m.guild_id ?? m.guildId;
  return typeof v === 'string' ? v : '';
}

/** Row source; the server always sends it (`'guild'` for guild history). */
export function historyRowSource(m: HistoryRow): string {
  if (typeof m.source === 'string' && m.source) return m.source;
  if ((m.guild_id ?? m.guildId) && !(m.channel_id ?? m.channelId)) return 'guild';
  return 'game';
}

/**
 * Stored web-overlay settings migration (parties -> guilds). Party ids do not
 * map to guilds, so `mutedPartyIds` is dropped rather than carried over, and
 * `mutedGuildIds` is sanitised to a string array. Idempotent: running it on
 * already-migrated settings returns an equal object.
 */
export function migrateLegacyPartySettings<T extends Record<string, unknown>>(stored: T): Omit<T, 'mutedPartyIds'> & { mutedGuildIds: string[] } {
  const { mutedPartyIds: _dropped, ...rest } = stored as T & { mutedPartyIds?: unknown };
  void _dropped;
  const raw = (rest as { mutedGuildIds?: unknown }).mutedGuildIds;
  const mutedGuildIds = Array.isArray(raw)
    ? [...new Set(raw.filter((id): id is string => typeof id === 'string' && id.length > 0))]
    : [];
  return { ...(rest as Omit<T, 'mutedPartyIds'>), mutedGuildIds };
}
