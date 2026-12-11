/**
 * Guild chat for the in-game HUD widget.
 *
 * The HUD sends guild chat with `/c <message>` (the GUILD tab adds the prefix for
 * plain text); the relay already routes that through the shared command path into
 * guildChatService. This module covers the other direction: guild rows reach a HUD
 * as private `system` events, the same carrier the HUD already uses for PMs:
 *
 *   FCMHUD/1;m=<guild message id>;gm=in|out;gn=<sender chat name>[;gh=1][;n=..;s=1;c=..;t=..]
 *
 * `gm` is the direction from the viewer's side, `gn` the sender's name and `gh=1`
 * a backfilled history row (never counted as unread). The sender's supporter cosmetics
 * follow in the same keys a public row uses (name colour, star, star colour, tag), so a
 * guild row looks like that player's public rows. The guild chip is left out: every row
 * on the GUILD tab is the viewer's own guild. A membership marker tells the
 * widget which guild (if any) the viewer belongs to, so the GUILD tab can show the
 * guild or a "join a guild" notice:
 *
 *   FCMHUD/1;gs=1;gst=<tag>;gsn=<guild name>[;gp=<n>]     or     FCMHUD/1;gs=0[;gp=<n>]
 *
 * Owners, admins and moderators also get other guilds' rows as `gm=obs;gn=<sender>;gt=<tag>`
 * (General feed only), minus the guilds they muted with `/guild mute`.
 *
 * `gp` is the overlay's badge count: pending applications for an Officer or Guild Master,
 * pending invites for a player in no guild. The guild system itself (directory, roster,
 * settings, actions) lives in hudGuildCommands.ts.
 *
 * Only widgets at or above MIN_HUD_GUILD_MESSAGES_VERSION receive these events.
 */

import prisma from '../../config/prisma';
import { getBlockedIds } from '../blockService';
import { GUILD_INVITE_EXPIRY_DAYS, canManageRecruits, type GuildRank } from '../guilds/guildPolicy';
import { attachCosmeticsToHistory } from '../cosmetics/cosmeticsService';
import {
  HUD_COSMETICS_TRANSPORT_PREFIX, encodeHudCarrierText, relayHudCosmeticFields, relayHudCosmetics,
  type RelayHudCosmetics,
} from './relayCosmetics';
import { HUD_PM_EVENT } from './hudPrivateMessages';

/** Recent guild rows replayed to a capable widget at subscribe time and on static resync. */
export const HUD_GUILD_BACKFILL_LIMIT = 12;
/** A guild-capable widget also gets fewer PM rows so both fit the xScal queue. */
export const HUD_GUILD_PM_BACKFILL_LIMIT = 12;
/** Private rows a guild-capable snapshot may add: PMs, guild rows and one membership marker. */
export const HUD_GUILD_PRIVATE_ROW_BUDGET = HUD_GUILD_PM_BACKFILL_LIMIT + HUD_GUILD_BACKFILL_LIMIT + 1;
/** Body of the membership marker; the widget reads only its carrier. */
export const HUD_GUILD_STATE_BODY = 'FCMCTL/1/GUILD-STATE';

export interface HudGuildMessage {
  id: string;
  guildId: string;
  senderId: string;
  senderName: string;
  content: string;
  createdAt: string;
  /** The sender's HUD-safe cosmetics, when the source payload carried them. */
  cosmetics?: RelayHudCosmetics;
}

export interface HudGuildMembership {
  guildId: string;
  name: string;
  tag: string | null;
}

/**
 * The viewer's guild plus the count the overlay badges: pending applications for an
 * Officer or Guild Master (ROSTER), pending invites for a player in no guild (DIRECTORY).
 */
export interface HudGuildStatus {
  membership: HudGuildMembership | null;
  pending: number;
}

/** Validate a guild `chat:message` payload (local hook or Redis broadcast). */
export function readHudGuildMessage(value: unknown): HudGuildMessage | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const { id, channelId, userId, username, content, createdAt, source } = record;
  if (source !== 'guild') return null;
  if (typeof id !== 'string' || !id || typeof channelId !== 'string' || !channelId
    || typeof userId !== 'string' || !userId || typeof content !== 'string' || !content
    || typeof createdAt !== 'string') return null;
  const cosmetics = relayHudCosmetics(record);
  return {
    id, guildId: channelId, senderId: userId,
    senderName: typeof username === 'string' && username.trim() ? username.trim() : 'unknown',
    content, createdAt,
    ...(Object.keys(cosmetics).length > 0 ? { cosmetics } : {}),
  };
}

/** The sender's cosmetic carrier fields, prefixed with `;`, or '' when there are none. */
function senderCosmeticSuffix(message: HudGuildMessage): string {
  const fields = message.cosmetics
    ? relayHudCosmeticFields(message.cosmetics, { includeGuild: false, includeLink: false }) : [];
  return fields.length > 0 ? `;${fields.join(';')}` : '';
}

/** Build the private system event one viewer receives for one guild row. */
export function hudGuildMessageEvent(
  message: HudGuildMessage,
  viewerId: string,
  cursor: number,
  history = false,
): Record<string, unknown> {
  const direction = message.senderId === viewerId ? 'out' : 'in';
  const carrier = `${HUD_COSMETICS_TRANSPORT_PREFIX}m=${encodeURIComponent(message.id)};gm=${direction};`
    + `gn=${encodeHudCarrierText(message.senderName, 64)}${history ? ';gh=1' : ''}${senderCosmeticSuffix(message)}`;
  return {
    id: cursor,
    kind: 'chat.message',
    channel: 'system',
    messageId: message.id,
    senderUserId: 'system',
    senderDisplayName: 'FCM',
    targetUserId: carrier,
    body: message.content,
    createdAt: message.createdAt,
    // Same marker as PM events: replay paths must not re-encode this carrier as cosmetics.
    [HUD_PM_EVENT]: true,
  };
}

/**
 * Build the row a moderator's HUD receives for another guild's message (`gm=obs`). `gt` names
 * the guild (its tag, else its name) so the widget can label the General-feed row; observed
 * rows never enter the GUILD tab, unread counts or history.
 */
export function hudGuildObserverEvent(message: HudGuildMessage, guildLabel: string, cursor: number): Record<string, unknown> {
  const carrier = `${HUD_COSMETICS_TRANSPORT_PREFIX}m=${encodeURIComponent(message.id)};gm=obs;`
    + `gn=${encodeHudCarrierText(message.senderName, 64)};gt=${encodeHudCarrierText(guildLabel, 32)}`
    + senderCosmeticSuffix(message);
  return {
    id: cursor,
    kind: 'chat.message',
    channel: 'system',
    messageId: message.id,
    senderUserId: 'system',
    senderDisplayName: 'FCM',
    targetUserId: carrier,
    body: message.content,
    createdAt: message.createdAt,
    [HUD_PM_EVENT]: true,
  };
}

/** The label an observed row carries: the guild's tag, else its name; null once disbanded. */
export async function hudGuildObserverLabel(guildId: string): Promise<string | null> {
  const guild = await prisma.guild.findUnique({ where: { id: guildId }, select: { name: true, tag: true, disbandedAt: true } });
  if (!guild || guild.disbandedAt) return null;
  return guild.tag || guild.name;
}

/** Build the membership marker for one viewer; `gp` carries a non-zero pending count. */
export function hudGuildStateEvent(status: HudGuildStatus, cursor: number): Record<string, unknown> {
  const { membership } = status;
  const pending = Number.isInteger(status.pending) && status.pending > 0 ? `;gp=${Math.min(status.pending, 99)}` : '';
  const carrier = (membership
    ? `${HUD_COSMETICS_TRANSPORT_PREFIX}gs=1;gst=${encodeURIComponent(membership.tag ?? '')};`
      + `gsn=${encodeHudCarrierText(membership.name, 64)}`
    : `${HUD_COSMETICS_TRANSPORT_PREFIX}gs=0`) + pending;
  return {
    id: cursor,
    kind: 'chat.message',
    channel: 'system',
    messageId: `guild-state-${cursor}`,
    senderUserId: 'system',
    senderDisplayName: 'FCM',
    targetUserId: carrier,
    body: HUD_GUILD_STATE_BODY,
    createdAt: new Date().toISOString(),
    [HUD_PM_EVENT]: true,
  };
}

/** The viewer's live guild, or null when they are in none (or it was disbanded). */
export async function hudGuildMembership(userId: string): Promise<HudGuildMembership | null> {
  const row = await prisma.guildMember.findUnique({
    where: { userId },
    select: { guild: { select: { id: true, name: true, tag: true, disbandedAt: true } } },
  });
  if (!row || row.guild.disbandedAt) return null;
  return { guildId: row.guild.id, name: row.guild.name, tag: row.guild.tag };
}

/** Pending invites and applications expire after this many days (GUILD_INVITE_EXPIRY_DAYS). */
const PENDING_EXPIRY_MS = GUILD_INVITE_EXPIRY_DAYS * 24 * 60 * 60 * 1000;

/** Membership plus the overlay's badge count for the HUD marker. */
export async function hudGuildStatus(userId: string, now = new Date()): Promise<HudGuildStatus> {
  const row = await prisma.guildMember.findUnique({
    where: { userId },
    select: { rank: true, guild: { select: { id: true, name: true, tag: true, disbandedAt: true } } },
  });
  const cutoff = new Date(now.getTime() - PENDING_EXPIRY_MS);
  if (!row || row.guild.disbandedAt) {
    const pending = await prisma.guildInvite.count({
      where: { inviteeId: userId, status: 'pending', createdAt: { gt: cutoff }, guild: { disbandedAt: null } },
    });
    return { membership: null, pending };
  }
  const membership = { guildId: row.guild.id, name: row.guild.name, tag: row.guild.tag };
  if (!canManageRecruits(row.rank as GuildRank)) return { membership, pending: 0 };
  const pending = await prisma.guildApplication.count({
    where: { guildId: row.guild.id, status: 'pending', createdAt: { gt: cutoff } },
  });
  return { membership, pending };
}

/** Newest guild rows for a HUD backfill, oldest first, with blocked senders removed. */
export async function recentGuildMessagesForHud(
  userId: string,
  guildId: string,
  limit = HUD_GUILD_BACKFILL_LIMIT,
): Promise<HudGuildMessage[]> {
  const [blocked, rows] = await Promise.all([
    getBlockedIds(userId),
    prisma.guildMessage.findMany({
      where: { guildId, isDeleted: false },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: { id: true, userId: true, username: true, content: true, createdAt: true },
    }),
  ]);
  const kept = rows.reverse().filter(row => !blocked.has(row.userId));
  // Current cosmetics, resolved once per sender (history follows a player's latest look).
  const decorated = await attachCosmeticsToHistory(kept.map(row => ({ userId: row.userId } as Record<string, unknown>)));
  return kept.map((row, index) => {
    const cosmetics = relayHudCosmetics(decorated[index]);
    return {
      id: row.id, guildId, senderId: row.userId, senderName: row.username || 'unknown',
      content: row.content, createdAt: row.createdAt.toISOString(),
      ...(Object.keys(cosmetics).length > 0 ? { cosmetics } : {}),
    };
  });
}

type HudGuildMessageDelivery = (message: HudGuildMessage, memberUserIds: string[]) => void;
let registeredDelivery: HudGuildMessageDelivery = () => {};

/** The relay registers its subscriber delivery without guildChatService importing relayHandler. */
export function registerHudGuildMessageDelivery(delivery: HudGuildMessageDelivery): void {
  registeredDelivery = delivery;
}

/** Called after a guild row is stored and broadcast on this instance. Never throws. */
export function notifyHudGuildMessage(payload: unknown, memberUserIds: string[]): void {
  const message = readHudGuildMessage(payload);
  if (!message) return;
  try { registeredDelivery(message, memberUserIds); } catch { /* HUD delivery must not break guild chat */ }
}

type HudGuildStatusDelivery = (userIds: string[]) => void;
let registeredStatusDelivery: HudGuildStatusDelivery = () => {};

/** The relay registers its membership-marker refresh (local subscribers only). */
export function registerHudGuildStatusDelivery(delivery: HudGuildStatusDelivery): void {
  registeredStatusDelivery = delivery;
}

/**
 * Called by guildService for every guild event fan-out (`guild:*`) on this instance, so a
 * HUD learns about joins, kicks, invites, applications, renames and disbands made anywhere.
 * Other instances react to the same event's Redis `scope:'users'` broadcast. Never throws.
 */
export function notifyHudGuildStatus(userIds: string[], eventType: string): void {
  if (!eventType.startsWith('guild:')) return;
  const ids = [...new Set(userIds.filter(id => typeof id === 'string' && id.length > 0))];
  if (ids.length === 0) return;
  try { registeredStatusDelivery(ids); } catch { /* HUD delivery must not break guild actions */ }
}
