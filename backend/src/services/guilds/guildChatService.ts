/**
 * Guild chat: the one send path shared by the `guild:send` socket frame and the
 * `/c <message>` command (website, overlay, HUD relay and Discord `/fcm
 * command` all reach it through commandService). History for `guild:history`
 * lives here too so both paths decorate names identically.
 */
import { v4 as uuidv4 } from 'uuid';
import prisma from '../../config/prisma';
import logger from '../../config/logger';
import { runRequiredLookup, runRequiredMutation } from '../../lib/requiredEffects';
import { engineEvaluate } from '../autoModEngine';
import { buildAvatarUrl } from '../avatarService';
import { getBlockedIds } from '../blockService';
import { attachCosmetics, attachCosmeticsToHistory } from '../cosmetics/cosmeticsService';
import { emojifyShortcodes } from '../../utils/emoji';
import { notifyHudGuildMessage } from '../relay/hudGuildMessages';
import { GUILD_MESSAGE_MAX } from './guildPolicy';
import { displayNameOf, getMembership } from './guildService';

export type GuildSendResult =
  | { ok: true; messageId: string; guildId: string; createdAt: string; payload: Record<string, unknown> }
  | { ok: false; reason: 'not_member' | 'muted' | 'banned' | 'invalid' | 'too_long' | 'blocked'; message: string;
    mute?: { until: string | null; reason: string | null; category: string | null } };

export const NOT_IN_GUILD_MESSAGE = 'You are not in a guild.';

type HandlersModule = typeof import('../../websocket/handlers');
function handlers(): Partial<HandlersModule> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('../../websocket/handlers') as HandlersModule;
  } catch {
    return {};
  }
}

/**
 * Validate, moderate, persist and fan out one guild chat message.
 *
 * Order matches the old party path: mute/ban, content checks, membership,
 * automod, then persist and broadcast. The live frame is decorated with the
 * author's cosmetics (including the guild tag) before it leaves, unlike the
 * old party broadcast. Rate limiting and client-timestamp checks stay with the
 * transport (the socket handler or the command caller).
 */
export async function sendGuildMessage(input: {
  userId: string;
  content: unknown;
  displayName?: string;
  clientCreatedAt?: unknown;
}): Promise<GuildSendResult> {
  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: {
      id: true, username: true, chatName: true, discordId: true, discordUsername: true, discordDisplayName: true,
      steamDisplayName: true, installToken: true, isBanned: true, isMuted: true, muteExpiresAt: true, muteReason: true, muteCategory: true,
    },
  });
  if (!user) return { ok: false, reason: 'not_member', message: NOT_IN_GUILD_MESSAGE };
  if (user.isBanned) return { ok: false, reason: 'banned', message: 'You are banned.' };
  const now = new Date();
  if (user.isMuted && (!user.muteExpiresAt || user.muteExpiresAt.getTime() > now.getTime())) {
    return {
      ok: false, reason: 'muted', message: 'You are muted.',
      mute: { until: user.muteExpiresAt ? user.muteExpiresAt.toISOString() : null, reason: user.muteReason ?? null, category: user.muteCategory ?? null },
    };
  }

  if (typeof input.content !== 'string' || input.content.trim().length === 0) {
    return { ok: false, reason: 'invalid', message: 'Invalid message content.' };
  }
  if (input.content.length > GUILD_MESSAGE_MAX) {
    return { ok: false, reason: 'too_long', message: `Message too long (max ${GUILD_MESSAGE_MAX} chars).` };
  }
  const content = emojifyShortcodes(input.content).trim();

  const membership = await getMembership(user.id);
  if (!membership) return { ok: false, reason: 'not_member', message: NOT_IN_GUILD_MESSAGE };
  const guildId = membership.guildId;

  const verdict = await engineEvaluate(content, guildId, {
    id: user.id, username: user.username, discordDisplayName: user.discordDisplayName, discordUsername: user.discordUsername, discordId: user.discordId,
  });
  if (verdict.block) return { ok: false, reason: 'blocked', message: verdict.customMessage || 'Message blocked by content filter.' };

  const displayName = input.displayName || displayNameOf(user);
  const messageId = uuidv4();
  const createdAt = now.toISOString();

  await runRequiredMutation('publication', 'd1058c3d46d98a69d4b8eaaa', { stage: 'primary-write-unconfirmed', rowId: messageId, guildId, userId: user.id }, () => prisma.guildMessage.create({
    data: { id: messageId, guildId, userId: user.id, username: displayName, content, source: 'guild', createdAt: now },
  }));
  runRequiredMutation('publication', '493702b93d64902ced3e3f06', { stage: 'primary-write-unconfirmed', rowId: guildId }, () => prisma.guild.update({
    where: { id: guildId }, data: { lastMessageAt: now },
  })).catch((err: unknown) => logger.warn({ err, guildId }, '[guild:send] lastMessageAt bump failed (non-fatal)'));

  const payload: Record<string, unknown> = {
    id: messageId,
    channelId: guildId,
    content,
    username: displayName,
    userId: user.id,
    source: 'guild',
    createdAt,
    avatarUrl: buildAvatarUrl(user.discordId ?? null),
  };
  await attachCosmetics(payload);

  const members = await runRequiredLookup('publication', 'guild-send:member-discovery', () => prisma.guildMember.findMany({
    where: { guildId }, select: { userId: true },
  }), 'required');
  const broadcast = handlers().broadcastToGuildMembers;
  if (typeof broadcast === 'function') {
    broadcast({ type: 'chat:message', payload }, members.map(row => row.userId)).catch((err: unknown) => {
      logger.warn({ err, guildId }, '[guild:send] broadcast failed (non-fatal)');
    });
  }
  // Guild-capable in-game HUDs on this instance; other instances react to the Redis envelope.
  notifyHudGuildMessage(payload, members.map(row => row.userId));
  return { ok: true, messageId, guildId, createdAt, payload };
}

/** Newest-last guild history for a member, block-filtered and decorated. */
export async function loadGuildHistory(userId: string, params: { before?: unknown; limit?: unknown } = {}) {
  const membership = await getMembership(userId);
  if (!membership) return { guildId: null as string | null, messages: [] as Record<string, unknown>[] };
  const guildId = membership.guildId;
  const limit = Math.min(Math.max(parseInt(String(params.limit ?? '300'), 10) || 300, 1), 300);
  const before = typeof params.before === 'string' && !Number.isNaN(Date.parse(params.before)) ? new Date(params.before) : undefined;
  const rows = await prisma.guildMessage.findMany({
    where: { guildId, isDeleted: false, ...(before ? { createdAt: { lt: before } } : {}) },
    orderBy: { createdAt: 'desc' },
    take: limit,
    include: {
      user: { select: { username: true, chatName: true, discordId: true, discordUsername: true, discordDisplayName: true, steamDisplayName: true, installToken: true } },
    },
  });
  let blocked = new Set<string>();
  try { blocked = await getBlockedIds(userId); } catch { /* non-fatal */ }
  // snake_case per-message fields match the channel chat:history shape clients normalize.
  const messages: Record<string, unknown>[] = rows.reverse()
    .filter(row => !blocked.has(row.userId))
    .map(row => ({
      id: row.id,
      content: row.content,
      username: row.user ? displayNameOf(row.user) : row.username,
      user_id: row.userId,
      channel_id: guildId,
      source: 'guild' as const,
      created_at: row.createdAt.toISOString(),
      edited_at: row.editedAt ? row.editedAt.toISOString() : null,
      avatarUrl: buildAvatarUrl(row.user?.discordId ?? null),
    }));
  await attachCosmeticsToHistory(messages);
  return { guildId, messages };
}
