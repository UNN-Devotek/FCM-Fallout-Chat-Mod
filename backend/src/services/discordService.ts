import { isPrismaAtomicRefusal, runRequiredBundle, runRequiredMutation } from '../lib/requiredEffects';
import { createRuntimeDiscordClient, loginRuntimeDiscordClient } from '../runtime/discordClient';
import { checkChatSlowmode, chatSlowmodeMessage } from './chatSlowmodeService';
import { runtime, producerInterval } from '../runtime';
import { discordRelayDigest } from '../runtime/discordRelayJournal';
import { safeDiagnostic } from '../runtime/failureEvidence';
import { Client, GatewayIntentBits, Partials, TextChannel, EmbedBuilder, ActivityType, type Message, type MessageCreateOptions, type Typing } from 'discord.js';
import { v4 as uuidv4 } from 'uuid';
import env from '../config/environment';
import prisma from '../config/prisma';
import messageQueue from '../queues/messagePersist';
import logger from '../config/logger';
import voiceService from './voiceService';
import reactionRoleService from './reactionRoleService';
import ticketService from './ticketService';
import supporterSyncService from './supporterSyncService';
import cosmeticsCommandService from './cosmeticsCommandService';
import chatNameCommandService from './chatNameCommandService';
import discordOverlayCommandService from './discordOverlayCommandService';
import discordCommandHelpService from './discordCommandHelpService';
import * as discordEventService from './discordEventService';
import { attachCosmetics } from './cosmetics/cosmeticsService';
import { nextRelaySeq } from './relay/relaySeq';
import { getEntry, bestMatch } from './wikiCatalogService';
import { canon } from '../utils/textCanon';
import { buildOverLengthDm } from '../utils/overLengthDm';
import {
  downloadPageUrl,
  releaseAnnouncementTitle,
  releaseAnnouncementMessage,
  releaseDownloadFieldValue,
  nexusEndorseFieldValue,
} from '../utils/releaseAnnouncement';
import type { HudModDownload, ReleaseTarget } from '../utils/releaseAnnouncement';
import { normalizeDiscordReferences, type DiscordMessageEntity } from '../utils/discordReferences';
import { outboundAllowedMentions, roleMentionAliases } from '../utils/discordMentions';
import { normalizeDiscordRelayCard, type DiscordRelayEmbed } from './discordRelayCard';
import { buildDiscordOverlayCard } from './discordOverlayCommandEmbeds';
import { getGlobalOnlineCount, noteDiscordMessageActivity } from './onlinePresenceService';
import { giveawayDiscordCard, giveawayWinnerDiscordCard, type GiveawayCard } from './giveawayDiscordCard';
import { giveawayDiscordChannelId } from './giveawayDiscordRoute';
import { v5 as uuidv5 } from 'uuid';

let discordClient: Client | null = null;
let broadcastFn: ((payload: any, excludeWs?: any) => void) | null = null; // Injected from WS handler to avoid circular deps
let broadcastUsersFn: ((payload: any, userIds: string[]) => Promise<number>) | null = null;
let discordStatus = 'disconnected';
let presenceUpdatePending = false;

// ZWS watermark -- inserted into all outbound relay messages (game->Discord)
// so inbound handler can detect and reject echo loops (defense-in-depth)
const ZWS = '\u200B';

// Discord typing is an ephemeral signal. Keep a small local cooldown so a burst
// of gateway packets cannot fan out more often than the in-app typing protocol.
const DISCORD_TYPING_THROTTLE_MS = 2_000;
const DISCORD_TYPING_IDENTITY_TTL_MS = 30_000;
const MAX_DISCORD_TYPING_STATE_ENTRIES = 4096;
const MENTIONABLE_ROLE_CACHE_TTL_MS = 60_000;
const discordTypingLastSentAt = new Map<string, number>();
const discordTypingIdentityCache = new Map<string, {
  identity: { userId: string; username: string } | null;
  expiresAt: number;
}>();
let mentionableRolesCache: Array<{ id: string; name: string }> | null = null;
let mentionableRolesCacheExpiresAt = 0;
let mentionableRolesPromise: Promise<Array<{ id: string; name: string }>> | null = null;

// Outbound rate-limit queue -- drains at 4 msg/sec (250ms interval)
const outboundQueue: Array<() => Promise<void>> = [];
const outboundInFlight = new Set<symbol>();
let drainTimer: ReturnType<typeof setInterval> | null = null;

runtime.registerParticipant('discord-outbound', {
  inspect: async () => ({ pending: outboundQueue.length + outboundInFlight.size,
    detail: { queued: outboundQueue.length, inFlight: outboundInFlight.size } }),
  close: async () => { if (drainTimer) clearInterval(drainTimer); drainTimer = null; },
});

function startDrain(): void {
  if (drainTimer) return;
  drainTimer = setInterval(async () => {
    const item = outboundQueue.shift();
    if (!item) {
      clearInterval(drainTimer!);
      drainTimer = null;
      return;
    }
    const operation = Symbol('discord-send');
    outboundInFlight.add(operation);
    try {
      // This consumer finishes accepted operations after producer freeze.
      await runtime.run('discord-outbound:operation', item, true);
    } catch (err) {
      logger.error(safeDiagnostic(err), 'Failed to send queued Discord message');
    } finally {
      outboundInFlight.delete(operation);
    }
  }, 250);
}

/**
 * Strip Discord mention patterns from content to prevent mention abuse via relay.
 * Replaces @everyone, @here, <@userId>, <@!userId>, <@&roleId>, <#channelId>.
 * Detection runs on the canonical (NFD + combining-marks-stripped) form so a
 * combining-diacritic-padded @everyone / @here can't bypass the literal check.
 */
const EVERYONE_HERE_RE = /@(everyone|here)/;

function stripMentions(text: string): string {
  // Detect on the CANONICAL form (NFD + stripped combining marks) so a
  // combining-diacritic-padded @everyone/@here can't slip a live ping through to
  // Discord. Only canonicalise the whole message when such a token is actually
  // present in canonical form — keeps innocent accented text byte-faithful. Bare
  // NFC was ineffective here because it leaves the visible accent in place.
  const canonText = canon(text);
  const base = EVERYONE_HERE_RE.test(canonText) ? canonText : text;
  return base
    .replace(/@(everyone|here)/g, '$1')
    .replace(/<@!?\d+>/g, '[user]')
    .replace(/<@&\d+>/g, '[role]')
    .replace(/<#\d+>/g, '[channel]');
}

export type RelayAuthorCosmetics = {
  /** Server-resolved supporter tiers only; arbitrary badge text is ignored. */
  badges?: readonly string[] | null;
  /** Server-resolved guild tag (2-5 chars, A-Z0-9); anything else is ignored. */
  guildTag?: string | null;
};

const GUILD_TAG = /^[A-Z0-9]{2,5}$/;

const SUPPORTER_STAR_GLYPH = '★' as const;

/**
 * Build the stable Discord author prefix used for messages originating in FCM.
 * Discord cannot colour individual characters in ordinary message content, so the
 * shared supporter identity is represented by the same immutable star glyph; the
 * colour remains a web/HUD-only presentation detail.
 */
export function buildDiscordRelayPrefix(
  channelName: string | undefined,
  username: string,
  badges?: readonly string[] | null,
  guildTag?: string | null,
): string {
  const isSupporter = badges?.includes('supporter') || badges?.includes('overseer');
  const marker = isSupporter ? `${SUPPORTER_STAR_GLYPH} ` : '';
  // Guild chip goes first in the author segment, matching the web/HUD order
  // ([GUILD], supporter marker, name). Display-only: the link/dedupe key is the
  // FCM message id, never this prefix.
  const guild = typeof guildTag === 'string' && GUILD_TAG.test(guildTag) ? `[${guildTag}] ` : '';
  const author = `${guild}${marker}${stripMentions(username)}`;
  const tag = channelName ? `**[${channelName}]** ` : '';
  return `${tag}**${guild ? clampDiscordAuthor(author) : author}**: `;
}

/**
 * Keep a guild-decorated author within Discord's 80-character display-name limit
 * (the same bound a webhook username has). Undecorated authors are left exactly as
 * before; the chip adds at most 8 characters, so only near-limit names are cut.
 */
export const DISCORD_AUTHOR_MAX = 80;
function clampDiscordAuthor(author: string): string {
  const chars = Array.from(author);
  return chars.length <= DISCORD_AUTHOR_MAX ? author : chars.slice(0, DISCORD_AUTHOR_MAX).join('');
}

/**
 * Resolve Discord user-mention tokens (<@id> / <@!id>) to readable names on the
 * INBOUND relay path (Discord → overlay). Each mentioned user id is resolved with
 * this priority:
 *   1. Our DB `users.username` if it is a real FO76 name (not 'Wanderer', not
 *      a `pending-*` / `discord:*` placeholder, not an `Overlay<digits>` auto-handle).
 *   2. Discord member's server display name / global_name / username from the
 *      message's resolved `mentions` collection.
 *
 * User rows are batched into a single `findMany` query. Discord's resolved
 * role and channel collections provide the remaining labels. @everyone and
 * @here tokens are deliberately not resolved and remain subject to the
 * outbound stripMentions() abuse guard.
 *
 * Returns the content string with every `<@id>` / `<@!id>` replaced by `@Name`.
 */
async function resolveInboundUserMentions(
  content: string,
  msg: import('discord.js').Message,
): Promise<{ content: string; entities: DiscordMessageEntity[] }> {
  // Collect every unique user-mention id present in the content string.
  const idSet = new Set<string>();
  for (const m of content.matchAll(/<@!?(\d{16,22})>/g)) {
    idSet.add(m[1]);
  }
  for (const m of content.matchAll(/<#(\d{16,22})>/g)) idSet.add(m[1]);

  const ids = [...idSet];

  // Batch-resolve DB rows for all mentioned ids in one query.
  let dbRows: Array<{ discordId: string | null; username: string }> = [];
  try {
    dbRows = await prisma.user.findMany({
      where: { discordId: { in: ids } },
      select: { discordId: true, username: true },
    });
  } catch {
    // DB error — fall through to Discord-only names.
  }

  // Build a map: discordId → real FO76 username (if valid).
  const fo76Map = new Map<string, string>();
  for (const row of dbRows) {
    if (!row.discordId) continue;
    const u = row.username;
    const isReal =
      u &&
      u !== 'Wanderer' &&
      !u.startsWith('pending-') &&
      !u.startsWith('discord:') &&
      !/^Overlay\d+$/.test(u);
    if (isReal) fo76Map.set(row.discordId, u);
  }

  // Discord.js supplies `mentions` on real Message instances, but older relay
  // callers and persisted/minimal message projections may omit it (or omit one
  // of its resolved collections). Keep normalization tolerant at that boundary.
  const mentions = msg.mentions as typeof msg.mentions | undefined;
  const users = new Map<string, string>();
  for (const id of ids) {
    const mentionedUser = mentions?.users?.get(id);
    const label = fo76Map.get(id)
      ?? mentions?.members?.get(id)?.displayName
      ?? (mentionedUser as { globalName?: string } | undefined)?.globalName
      ?? mentionedUser?.username;
    if (label) users.set(id, label);
  }
  const channels = new Map<string, string>();
  mentions?.channels?.forEach((channel, id) => {
    if ('name' in channel && typeof channel.name === 'string') channels.set(id, channel.name);
  });
  const roles = new Map<string, string>();
  mentions?.roles?.forEach((role, id) => roles.set(id, role.name));
  return normalizeDiscordReferences(content, { users, roles, channels, guildId: msg.guildId });
}

/**
 * Check whether a message contains our ZWS watermark (echo from own relay).
 * Uses includes() so it catches the watermark wherever it sits (legacy builds
 * inserted it at index 1; we now append it so it can't split a leading mention).
 */
function hasZwsWatermark(text: string): boolean {
  return text.includes(ZWS);
}

/**
 * Wrap raw URLs in `[truncatedDisplay](url)` so Discord bot messages render them
 * as proper clickable hyperlinks with a compact label (e.g. "youtube.com/…")
 * instead of dumping the full URL. Discord renders markdown link syntax in bot
 * messages and also suppresses the bulky link-preview embed when the URL lives
 * inside a markdown link — matching the overlay's truncated-link UX.
 */
function markdownifyLinks(text: string): string {
  return text.replace(/https?:\/\/[^\s<>"')]+/gi, (raw) => {
    const trimmed = raw.replace(/[.,;:!?\]}'"]+$/, '');
    const trailing = raw.slice(trimmed.length);
    try {
      const u = new URL(trimmed);
      const host = u.hostname.replace(/^www\./i, '');
      const hasPath = (u.pathname && u.pathname !== '/') || u.search || u.hash;
      let disp = hasPath ? `${host}/…` : host;
      if (disp.length > 32) disp = disp.slice(0, 31) + '…';
      // Escape every markdown-label metacharacter so nothing can break out of the
      // `[label]` span. Backslash MUST be escaped first (otherwise the escapes we
      // add for [ and ] could be neutralised by a pre-existing trailing backslash),
      // then the bracket pair that delimits the label.
      disp = disp.replace(/[\\[\]]/g, '\\$&');
      return `[${disp}](${trimmed})${trailing}`;
    } catch {
      return raw;
    }
  });
}

/**
 * Convert in-app @name tokens into real Discord mentions (<@discordId>) for any
 * linked user whose FO76 username / Discord username / Discord display name
 * matches (case-insensitive). Unmatched @tokens are left as plain text.
 * Single-token names only (\w.-) — multi-word display names match their first token.
 */
async function resolveAppMentions(text: string): Promise<string> {
  if (!text.includes('@')) return text;
  // Multi-word display names (e.g. "Devotek The Great") can't be captured by a
  // single \w-only regex, so do a greedy longest-match against ALL linked users'
  // names. Scales linearly with linked user count; cache if this gets hot.
  const users = await prisma.user.findMany({
    where: { discordId: { not: null } },
    select: { discordId: true, username: true, discordUsername: true, discordDisplayName: true },
  });
  if (users.length === 0) return text;

  type Cand = { name: string; id: string };
  const candidates: Cand[] = [];
  for (const u of users) {
    if (!u.discordId) continue;
    for (const n of [u.username, u.discordUsername, u.discordDisplayName]) {
      if (!n) continue;
      const trimmed = n.trim();
      if (
        trimmed.length < 2
        || trimmed === 'Wanderer'
        || trimmed.startsWith('pending-')
        || trimmed.startsWith('discord:')
      ) continue;
      candidates.push({ name: trimmed, id: u.discordId });
    }
  }
  // Longest first → multi-word names win over single-token names that are also a prefix.
  candidates.sort((a, b) => b.name.length - a.name.length);
  const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  let result = text;
  for (const c of candidates) {
    // @<name> with a non-word/end boundary AFTER, case-insensitive. The lookbehind
    // (?<![\w]) avoids matching inside an existing word (e.g. email-like "x@foo").
    const re = new RegExp(`(?<![A-Za-z0-9])@${escapeRe(c.name)}(?![A-Za-z0-9])`, 'gi');
    result = result.replace(re, `<@${c.id}>`);
  }

  // Roles are resolved after people so existing user-mention behaviour wins if
  // a user and role share an identical display name. Only roles the bot can
  // assign are eligible: this prevents the overlay/HUD from manufacturing a
  // mention for @everyone, integration roles, or roles above the bot.
  const roles = await getMentionableRoles();
  const roleCandidates = roles
    .flatMap((role) => roleMentionAliases(role.name)
      .filter((alias) => alias.length >= 2)
      .map((alias) => ({ id: role.id, alias })))
    .sort((a, b) => b.alias.length - a.alias.length);
  for (const role of roleCandidates) {
    const re = new RegExp(`(?<![A-Za-z0-9])@${escapeRe(role.alias)}(?![A-Za-z0-9])`, 'gi');
    result = result.replace(re, `<@&${role.id}>`);
  }
  return result;
}

// Relay mapping cache -- refreshed every 60s to pick up admin dashboard changes
let mappingsCache: Map<string, string> | null = null;
let mappingsLastLoaded = 0;
let mappingsPromise: Promise<Map<string, string>> | null = null; // in-flight guard prevents stampede

// Default channel ID cache -- rarely changes; refreshed every 5 minutes
let defaultChannelIdCache: string | null | undefined = undefined;
let defaultChannelLastLoaded = 0;
let defaultChannelPromise: Promise<string | null> | null = null; // in-flight guard

function setBroadcast(
  fn: (payload: any, excludeWs?: any) => void,
  broadcastUsers?: (payload: any, userIds: string[]) => Promise<number>,
): void {
  broadcastFn = fn;
  broadcastUsersFn = broadcastUsers ?? null;
}
function getStatus(): string { return discordStatus; }

function isSyntheticRelayUsername(username: string | null | undefined): boolean {
  return !username
    || username === 'Wanderer'
    || username.startsWith('pending-')
    || username.startsWith('discord:')
    || /^overlay\d+$/i.test(username);
}

function typingDisplayName(typing: Typing): string {
  const memberName = typing.member?.displayName?.trim();
  if (memberName) return memberName;
  const user = typing.user as { globalName?: string | null; username?: string | null };
  return user.globalName?.trim() || user.username?.trim() || typing.user.id;
}

function pruneDiscordTypingState(now: number): void {
  for (const [key, sentAt] of discordTypingLastSentAt) {
    if (now - sentAt > DISCORD_TYPING_IDENTITY_TTL_MS) discordTypingLastSentAt.delete(key);
  }
  for (const [key, cached] of discordTypingIdentityCache) {
    if (cached.expiresAt <= now) discordTypingIdentityCache.delete(key);
  }
  while (discordTypingLastSentAt.size > MAX_DISCORD_TYPING_STATE_ENTRIES) {
    const first = discordTypingLastSentAt.keys().next().value as string | undefined;
    if (!first) break;
    discordTypingLastSentAt.delete(first);
  }
  while (discordTypingIdentityCache.size > MAX_DISCORD_TYPING_STATE_ENTRIES) {
    const first = discordTypingIdentityCache.keys().next().value as string | undefined;
    if (!first) break;
    discordTypingIdentityCache.delete(first);
  }
}

async function resolveDiscordTypingIdentity(
  typing: Typing,
): Promise<{ userId: string; username: string } | null> {
  const discordId = typing.user.id;
  const now = Date.now();
  const cached = discordTypingIdentityCache.get(discordId);
  if (cached && cached.expiresAt > now) return cached.identity;

  let identity: { userId: string; username: string } | null = null;
  try {
    // Do not create a database user for a typing event alone. The normal inbound
    // message path creates synthetic Discord users when they actually post.
    const linked = await prisma.user.findFirst({
      where: { discordId },
      select: {
        id: true,
        username: true,
        chatName: true,
        discordUsername: true,
        discordDisplayName: true,
      },
    });
    if (linked) {
      const fallbackName = typingDisplayName(typing);
      const username = linked.chatName?.trim()
        || (!isSyntheticRelayUsername(linked.username) ? linked.username.trim() : '')
        || linked.discordDisplayName?.trim()
        || linked.discordUsername?.trim()
        || fallbackName;
      if (username) identity = { userId: linked.id, username };
    }
  } catch (err) {
    logger.debug({ err, discordId }, '[discord-typing] identity lookup failed');
  }

  discordTypingIdentityCache.set(discordId, {
    identity,
    expiresAt: now + DISCORD_TYPING_IDENTITY_TTL_MS,
  });
  pruneDiscordTypingState(now);
  return identity;
}

/** Relay a Discord typing event through the existing overlay typing protocol. */
async function relayDiscordTyping(typing: Typing): Promise<boolean> {
  if (!broadcastFn || !env.DISCORD_SERVER_ID || !typing.guild || typing.guild.id !== env.DISCORD_SERVER_ID) return false;
  if (!typing.channel?.id || !typing.user?.id || typing.user.bot) return false;

  const key = `${typing.channel.id}:${typing.user.id}`;
  const now = Date.now();
  const lastSentAt = discordTypingLastSentAt.get(key) ?? 0;
  if (lastSentAt + DISCORD_TYPING_THROTTLE_MS > now) return false;
  // Set the cooldown before the async mapping/identity lookups so concurrent
  // gateway packets cannot race and duplicate the fan-out.
  discordTypingLastSentAt.set(key, now);
  pruneDiscordTypingState(now);

  const mappings = await loadRelayMappings().catch(() => new Map<string, string>());
  let channelId = mappings.get(typing.channel.id);
  if (!channelId && typing.channel.id === env.DISCORD_CHANNEL_ID) {
    channelId = await getDefaultChannelId().catch(() => null) || undefined;
  }
  // Only configured relay channels may expose activity to the overlay.
  if (!channelId) return false;

  const identity = await resolveDiscordTypingIdentity(typing);
  if (!identity) return false;

  broadcastFn({
    type: 'chat:typing',
    payload: {
      channelId,
      username: identity.username,
      userId: identity.userId,
      source: 'discord',
    },
  });
  return true;
}

/**
 * Shared global activity count: connected HUD/overlay accounts plus humans who
 * posted in linked Discord channels within fifteen minutes, deduplicated.
 */
async function updatePresence(): Promise<void> {
  if (!discordClient?.user || presenceUpdatePending) return;
  presenceUpdatePending = true;
  try {
    let activity: string;
    try {
      const n = await getGlobalOnlineCount();
      activity = `Watching ${n} ${n === 1 ? 'dweller' : 'dwellers'}`;
    } catch { activity = 'Active user count unavailable'; }
    discordClient.user.setPresence({
      status: 'online',
      // Custom status renders the literal name string without a verb prefix —
      // ActivityType.Watching was being shown without its "Watching " verb on
      // some Discord clients, so we bake the verb into the text ourselves.
      activities: [{ name: activity, type: ActivityType.Custom, state: activity }],
    });
  } catch (err) {
    logger.warn({ err }, 'Failed to update Discord presence');
  } finally { presenceUpdatePending = false; }
}

async function loadRelayMappings(): Promise<Map<string, string>> {
  const now = Date.now();
  if (mappingsCache && now - mappingsLastLoaded < 60_000) return mappingsCache;

  if (!mappingsPromise) {
    mappingsPromise = Promise.all([
      prisma.channel.findMany({
        where: { discordRelay: true, discordChannelId: { not: null } },
        select: { id: true, discordChannelId: true },
      }),
      prisma.discordRelayMapping.findMany({
        select: { inGameChannelId: true, discordChannelId: true },
      }),
    ])
      .then(([channels, explicitMappings]) => {
        const map = new Map<string, string>();
        // Channel.discordChannelId entries load first (lower priority)
        for (const ch of channels) {
          if (ch.discordChannelId) map.set(ch.discordChannelId, ch.id);
        }
        // Explicit DiscordRelayMapping entries overwrite if there's a conflict
        for (const row of explicitMappings) {
          map.set(row.discordChannelId, row.inGameChannelId);
        }
        mappingsCache = map;
        mappingsLastLoaded = Date.now();
        return map;
      })
      .finally(() => { mappingsPromise = null; });
  }
  return mappingsPromise;
}

async function getDefaultChannelId(): Promise<string | null> {
  const now = Date.now();
  if (defaultChannelIdCache !== undefined && now - defaultChannelLastLoaded < 5 * 60_000) {
    return defaultChannelIdCache;
  }

  if (!defaultChannelPromise) {
    defaultChannelPromise = prisma.channel.findFirst({
      where: { name: 'General' },
      select: { id: true },
    })
      .then((result) => {
        defaultChannelIdCache = result?.id || null;
        defaultChannelLastLoaded = Date.now();
        return defaultChannelIdCache;
      })
      .finally(() => { defaultChannelPromise = null; });
  }
  return defaultChannelPromise;
}

type DiscordRelayLink = {
  messageId: string;
  discordMessageId: string;
  discordChannelId: string;
  discordPrefix: string;
  isBotMessage: boolean;
};

async function saveDiscordMessageLink(link: DiscordRelayLink): Promise<void> {
  return runRequiredBundle('domain', 'discordService:50168c7db227', async () => {
  try {
    await runRequiredMutation('domain', 'd23dc979c7abbe1378f168d7', { stage: 'primary-write-unconfirmed' }, () => prisma.discordMessageLink.upsert({
      where: { messageId: link.messageId },
      update: {
        discordMessageId: link.discordMessageId,
        discordChannelId: link.discordChannelId,
        discordPrefix: link.discordPrefix,
        isBotMessage: link.isBotMessage,
      },
      create: link,
    }), isPrismaAtomicRefusal, undefined, undefined);
  } catch (err) {
    runtime.recordFailure('discord:relay-link', err, link);
    logger.warn({ ...safeDiagnostic(err), messageId: link.messageId, discordMessageId: link.discordMessageId }, 'Failed to persist Discord relay message link');
    throw err;
  }

  });
}

function queueDiscordSend(
  discordChannel: TextChannel,
  message: string | MessageCreateOptions,
  link?: Omit<DiscordRelayLink, 'discordMessageId'>,
  relayOperationId?: string,
): Promise<void> {
  runtime.assertAdmission();
  return new Promise((resolve, reject) => {
    outboundQueue.push(async () => {
      let sentId: string | undefined;
      try {
        if (relayOperationId) runtime.discordRelays.attempt(relayOperationId);
        const sent = await discordChannel.send(message) as Message;
        sentId = sent.id;
        if (relayOperationId) runtime.discordRelays.returned(relayOperationId, sent.id);
        if (link) {
          await saveDiscordMessageLink({ ...link, discordMessageId: sent.id });
          if (relayOperationId) {
            const verified = await prisma.discordMessageLink.findUnique({ where: { messageId: link.messageId } });
            if (!verified || verified.discordMessageId !== sent.id || verified.discordChannelId !== link.discordChannelId
              || verified.discordPrefix !== link.discordPrefix || verified.isBotMessage !== true) {
              throw new Error('Discord relay link completion could not be verified');
            }
          }
        }
        if (relayOperationId) runtime.discordRelays.complete(relayOperationId, sent.id);
        resolve();
      } catch (err) {
        runtime.recordFailure('discord:queued-send', err, { messageId: link?.messageId,
          discordChannelId: discordChannel.id, discordMessageId: sentId,
          stage: sentId ? 'send-succeeded-link-unconfirmed' : 'send-result-unknown' });
        reject(err);
        throw err;
      }
    });
    startDrain();
  });
}

/** Convert typed FCM card metadata into Discord's public embed transport. */
function discordCardMessage(metadata: Record<string, unknown> | null | undefined): MessageCreateOptions | null {
  if (!metadata) return null;
  const card = buildDiscordOverlayCard(metadata);
  if (!card) return null;

  const embed = new EmbedBuilder()
    .setTitle(card.title)
    .setColor(card.color)
    .setFooter({ text: card.footerText })
    .addFields(card.fields.slice(0, 25));
  if (card.description) embed.setDescription(card.description);
  if (card.url) embed.setURL(card.url);
  if (card.thumbnailUrl) embed.setThumbnail(card.thumbnailUrl);
  if (card.imageUrl) embed.setImage(card.imageUrl);
  return {
    embeds: [embed],
    allowedMentions: { parse: [] },
  } satisfies MessageCreateOptions;
}

const DISCORD_LINK_RETRY_DELAYS_MS = [0, 100, 250, 500, 1000] as const;

/**
 * Outbound Discord sends are rate-limited through a separate queue, so the
 * relay link can be created shortly after the local message is visible. Give
 * an immediate edit a bounded chance to find that link before treating the
 * message as having no bot-authored Discord counterpart.
 */
async function findDiscordMessageLinkWithRetry(messageId: string): Promise<DiscordRelayLink | null> {
  for (let attempt = 0; attempt < DISCORD_LINK_RETRY_DELAYS_MS.length; attempt++) {
    const delay = DISCORD_LINK_RETRY_DELAYS_MS[attempt];
    if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay));

    const link = await prisma.discordMessageLink.findUnique({ where: { messageId } });
    if (link) return link;
  }
  return null;
}

/**
 * Edit the bot-authored Discord copy of an in-app message, when one exists.
 * Discord does not allow the bot to edit a user's original Discord message,
 * so inbound user messages are linked for reverse sync but are intentionally
 * skipped here.
 */
async function editDiscordRelayMessage(
  messageId: string,
  content: string,
  clientOverride?: import('discord.js').Client | null,
): Promise<boolean> {
  const client = clientOverride ?? discordClient;
  if (!client || (clientOverride === undefined && discordStatus !== 'connected')) return false;

  const link = await findDiscordMessageLinkWithRetry(messageId);
  if (!link || !link.isBotMessage) return false;

  const stripped = stripMentions(content);
  const safeContent = markdownifyLinks(await resolveAppMentions(stripped));
  const watermarked = safeContent.length > 0 ? safeContent + ZWS : safeContent;
  const discordChannel = await client.channels.fetch(link.discordChannelId);
  if (!discordChannel?.isTextBased()) return false;
  const discordMessage = await (discordChannel as TextChannel).messages.fetch(link.discordMessageId);
  await discordMessage.edit({
    content: `${link.discordPrefix}${watermarked}`,
    allowedMentions: outboundAllowedMentions(safeContent),
  });
  return true;
}

/** Apply a human Discord message edit to its linked overlay row. */
async function syncDiscordMessageUpdate(rawMessage: Message | any): Promise<boolean> {
  let msg = rawMessage;
  if (msg?.partial && typeof msg.fetch === 'function') msg = await msg.fetch();
  if (!msg?.id || msg.author?.bot || msg.webhookId) return false;

  const link = await prisma.discordMessageLink.findUnique({
    where: {
      discordMessageId_discordChannelId: {
        discordMessageId: msg.id,
        discordChannelId: msg.channelId,
      },
    },
  });
  if (!link || link.isBotMessage) return false;

  let content = typeof msg.content === 'string' ? msg.content : '';
  if (!content.trim() || content.length > 255) return false;
  content = (await resolveInboundUserMentions(content, msg)).content;

  const existing = await prisma.message.findFirst({
    where: { id: link.messageId, isDeleted: false },
    select: { userId: true, channelId: true },
  });
  if (!existing) return false;

  try {
    const { engineEvaluate } = require('./autoModEngine') as typeof import('./autoModEngine');
    const result = await engineEvaluate(content.trim(), existing.channelId, { id: existing.userId, username: 'discord' } as any);
    if (result.block) return false;
  } catch (err) {
    logger.warn({ err, messageId: link.messageId }, '[discord-relay] edit automod error — allowing edit (fail-open)');
  }

  const editedAt = new Date();
  const updated = await runtime.required('discord:inbound-edit', () => prisma.$executeRaw`
    UPDATE messages
    SET content = ${content.trim()}, edited_at = ${editedAt}
    WHERE id = ${link.messageId}::uuid
      AND channel_id = ${existing.channelId}::uuid
      AND NOT is_deleted`, { canonicalId: link.messageId, discordMessageId: msg.id,
        discordChannelId: msg.channelId, stage: 'discord-edit-observed-local-update-unconfirmed' });
  if (updated === 0) return false;

  broadcastFn?.({
    type: 'chat:edit',
    payload: {
      messageId: link.messageId,
      userId: existing.userId,
      content: content.trim(),
      source: 'discord',
      channelId: existing.channelId,
      editedAt: editedAt.toISOString(),
    },
  });
  return true;
}

async function start(onStatusChange?: (status: string) => void): Promise<void> {
  if (runtime.isFrozen()) return;
  if (!env.DISCORD_TOKEN) {
    logger.warn('DISCORD_TOKEN not set -- Discord bridge disabled');
    return;
  }

  const intents: GatewayIntentBits[] = [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildMessageTyping, // Discord → overlay typing indicators
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildVoiceStates, // temp "join-to-create" voice channels
      GatewayIntentBits.GuildMessageReactions, // reaction roles
      // PRIVILEGED intent. Required for guildMemberUpdate/guildMemberRemove, which is
      // how supporterSyncService learns that Discord granted or removed a Server
      // Subscription tier role. Must be enabled in the Discord Developer Portal for
      // EACH application — dev and prod are separate apps, so this is done twice.
      // Without it the gateway connection is rejected outright, not silently degraded.
      GatewayIntentBits.GuildMembers,
      // Scheduled-event lifecycle and native Interested synchronization.
      GatewayIntentBits.GuildScheduledEvents,
  ];

  discordClient = createRuntimeDiscordClient(runtime, {
    intents,
    // Partials let reaction events fire for messages posted before the last
    // restart (uncached) — required for reaction roles to survive a redeploy.
    partials: [Partials.Message, Partials.Channel, Partials.Reaction],
  });

  // Attach feature listeners to this same client — no second login. Their
  // ready/voiceStateUpdate/interactionCreate/messageReaction* handlers register here.
  voiceService.register(discordClient);
  reactionRoleService.register(discordClient);
  ticketService.register(discordClient);
  supporterSyncService.register(discordClient);
  cosmeticsCommandService.register(discordClient);
  chatNameCommandService.register(discordClient);
  discordOverlayCommandService.register(discordClient);
  discordCommandHelpService.register(discordClient);
  discordEventService.register(
    discordClient,
    (payload) => { broadcastFn?.(payload); },
    (payload, userIds) => broadcastUsersFn?.(payload, userIds) ?? Promise.resolve(0),
  );

  // Invalidate the shared Discord-context emoji cache whenever the guild's emoji
  // set changes. Lazy-require avoids a module-load cycle with discordService.
  const invalidate = (): void => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { invalidateEmojiCache } = require('./discordContextService') as {
        invalidateEmojiCache: () => void;
      };
      invalidateEmojiCache();
    } catch {
      // Context service not loaded yet — nothing to invalidate.
    }
    // Push a refresh signal to every connected client so their emoji picker
    // re-fetches almost immediately when an emoji is added/removed/renamed —
    // instead of waiting out the client-side cache. broadcastFn is injected
    // from the WS handler.
    try {
      broadcastFn?.({ type: 'emojis:updated', payload: { at: new Date().toISOString() } });
    } catch { /* non-fatal */ }
  };
  discordClient.on('emojiCreate', invalidate);
  discordClient.on('emojiDelete', invalidate);
  discordClient.on('emojiUpdate', invalidate);
  discordClient.on('roleCreate', invalidateMentionableRolesCache);
  discordClient.on('roleDelete', invalidateMentionableRolesCache);
  discordClient.on('roleUpdate', invalidateMentionableRolesCache);

  discordClient.once('ready', () => {
    discordStatus = 'connected';
    logger.info({ tag: discordClient!.user!.tag }, 'Discord bot ready');
    if (onStatusChange) onStatusChange('connected');
    // Refresh the same global count consumed by website/overlay every minute.
    // An in-flight guard prevents overlapping aggregation/presence updates.
    updatePresence();
    // Repair in-flight Events cards when Discord reconnects after backend startup.
    void import('./giveawayService.js').then((service) => service.repairDiscordCards())
      .catch((err) => logger.warn({ err }, 'Giveaway Discord reconnect repair failed'));
    producerInterval('discord-presence', updatePresence, 60_000).unref?.();
  });

  discordClient.on('messageCreate', async (msg) => {
  return runRequiredBundle('domain', 'discordService:d12dd6fe73bb', async () => {
    // Ignore only OUR bot. Compatible Fallout cards sent by another bot or a
    // webhook still need to cross into FCM as typed card metadata. The outbound
    // FCM bot is also marked with a ZWS watermark for plain-text echo defense.
    if (msg.author.id === discordClient?.user?.id) return;
    const embeddedCard = normalizeDiscordRelayCard(msg.embeds as readonly DiscordRelayEmbed[]);
    // Do not broaden the ordinary bridge to third-party bot chatter. The only
    // bot/webhook messages admitted are recognized, bounded FCM card embeds.
    if ((msg.author.bot || msg.webhookId) && !embeddedCard) return;

    const mappings = await loadRelayMappings().catch(() => new Map<string, string>());
    let channelId = mappings.get(msg.channelId);

    // Fall back to default relay channel from env
    if (!channelId && msg.channelId === env.DISCORD_CHANNEL_ID) {
      channelId = await getDefaultChannelId() || undefined;
    }

    if (!channelId) return;

    // Enforce only mapped/default FCM chat channels, never unrelated Discord channels.
    // Discord delivers typed messages after publication: remove blocked posts and
    // privately notify the author. Relay remains blocked even if deletion/DM fails.
    if (!msg.author.bot && !msg.webhookId) {
      const status = await checkChatSlowmode({ id: msg.author.id, discordId: msg.author.id });
      if (!status.allowed) {
        try { await msg.delete(); }
        catch (err) { logger.warn({ err, channelId: msg.channelId }, 'Slowmode delete failed (Manage Messages required)'); }
        try { await msg.author.send(chatSlowmodeMessage(status.retryAfterMs)); }
        catch (err) { logger.debug({ err }, 'Slowmode DM failed'); }
        return;
      }
    }

    // Echo defense does not exempt human posts from Discord flood control.
    // Otherwise a pasted invisible watermark could evade cooldown deletion.
    if (msg.content && hasZwsWatermark(msg.content)) return;

    // Activity counts participation, not message acceptance. Media-only/filtered
    // posts still indicate a human is active; automated embeds never do.
    if (!msg.author.bot && !msg.webhookId) await noteDiscordMessageActivity(msg.author.id);

    // (see buildOverLengthDm above for the DM copy-back behaviour)
    // Hard length cap for the bridged channel. Messages of MORE than
    // MAX_RELAY_CHARS characters are deleted and NOT relayed to the in-game
    // overlay — long posts flood the small transparent overlay window and bypass
    // the overlay's own send limit. The author is notified privately by DM.
    // (Discord has NO way to show a channel message visible only to the author
    // for a TYPED message — ephemeral replies exist only for interactions — so a
    // DM is the private notification.) NOTE: deleting requires the bot to have
    // the **Manage Messages** permission in this channel.
    const MAX_RELAY_CHARS = 255;
    if (msg.content && msg.content.length > MAX_RELAY_CHARS) {
      // Capture the content BEFORE deleting. discord.js keeps `content` on the
      // local object after delete(), but reading it first makes that explicit
      // rather than load-bearing on library behaviour.
      const originalContent = msg.content;
      try {
        await msg.delete();
      } catch (err) {
        logger.warn({ err, channelId: msg.channelId }, 'Over-length relay message: delete failed (bot missing Manage Messages?)');
      }
      try {
        await msg.author.send(buildOverLengthDm(originalContent, MAX_RELAY_CHARS));
      } catch (err) {
        logger.warn({ err, userId: msg.author.id }, 'Over-length relay message: DM to author failed (DMs likely closed)');
      }
      return; // never relay an over-length message
    }

    // Per-channel media policy: public/main channels disallow images AND GIFs
    // (parties are NOT Discord-bridged, so this relay code only ever targets main
    // channels). Default to "not allowed" when the channel row can't be read
    // (conservative — matches the toggle's default OFF state).
    let gifsAllowed = false;
    let chRow: { allowGifs: boolean; name: string } | null = null;
    try {
      chRow = await prisma.channel.findUnique({ where: { id: channelId }, select: { allowGifs: true, name: true } });
      gifsAllowed = chRow?.allowGifs ?? false;
    } catch { gifsAllowed = false; }
    // Images are NEVER allowed in the relay for main/public channels.
    const imagesAllowed = false;

    const isGifUrl = (url: string, contentType?: string | null): boolean => {
      if (contentType && contentType.toLowerCase().includes('gif')) return true;
      try {
        const u = new URL(url);
        if (/\.gif(\?|$)/i.test(u.pathname)) return true;
        const host = u.host.toLowerCase();
        return /(^|\.)tenor\.com$/.test(host) || /(^|\.)giphy\.com$/.test(host);
      } catch {
        return /\.gif(\?|$)/i.test(url) || /tenor\.com|giphy\.com/i.test(url);
      }
    };

    const isImageUrl = (url: string, contentType?: string | null): boolean => {
      if (contentType && contentType.toLowerCase().startsWith('image/')) return true;
      try {
        const u = new URL(url);
        return /\.(png|jpe?g|webp|bmp|tiff?|svg|avif|ico)(\?|$)/i.test(u.pathname);
      } catch {
        return /\.(png|jpe?g|webp|bmp|tiff?|svg|avif|ico)(\?|$)/i.test(url);
      }
    };

    // Returns true when a URL should be dropped from the relay (image or GIF
    // in a channel that disallows them).
    const isBlockedMediaUrl = (url: string, contentType?: string | null): boolean => {
      if (!imagesAllowed && (isImageUrl(url, contentType) || isGifUrl(url, contentType))) return true;
      if (!gifsAllowed && isGifUrl(url, contentType)) return true;
      return false;
    };

    // Typed Fallout cards are intentionally exempt from the public-channel
    // image ban: their images are presentation data stored in FCM metadata, not
    // arbitrary in-game media. This check occurs before media trimming so a
    // map-bearing wiki card is not deleted before it can be normalized.
    const inboundCard = embeddedCard;

    // -------------------------------------------------------------------------
    // Feed-channel trim: when the incoming Discord message was posted in the
    // bridged feed channel AND it carries image/GIF attachments or media embeds,
    // delete it from Discord (mirrors the over-length delete pattern). If the
    // message had text alongside the media, keep the text; if it was media-only,
    // DM the author that images/GIFs are party-only.
    // ONLY act in the bridged feed channel (msg.channelId == env.DISCORD_CHANNEL_ID
    // or channels that map to a relay target). Wrapped in try/catch so a missing
    // Manage Messages perm never crashes the handler.
    // -------------------------------------------------------------------------
    const hasBlockedAttachment = [...msg.attachments.values()].some(
      att => att.url && isBlockedMediaUrl(att.url, att.contentType),
    );
    const hasBlockedEmbed = !inboundCard && msg.embeds.some(emb => {
      const candidate = emb.image?.url || emb.thumbnail?.url || emb.video?.url || emb.url;
      return candidate ? isBlockedMediaUrl(candidate) : false;
    });
    if (hasBlockedAttachment || hasBlockedEmbed) {
      const textContent = msg.content?.trim() ?? '';
      try {
        await msg.delete();
        logger.info(
          { channelId: msg.channelId, userId: msg.author.id, hasText: !!textContent },
          'Feed-channel trim: deleted message with image/GIF media',
        );
      } catch (err) {
        logger.warn({ err, channelId: msg.channelId }, 'Feed-channel trim: delete failed (bot missing Manage Messages?)');
      }
      if (!textContent) {
        // Media-only — DM the author
        try {
          await msg.author.send(
            'Your message in the in-game chat channel contained an image or GIF and was not posted. ' +
            'Images and GIFs are only available in party chats, not the main channels.',
          );
        } catch (dmErr) {
          logger.warn({ dmErr, userId: msg.author.id }, 'Feed-channel trim: DM to author failed (DMs likely closed)');
        }
        return; // nothing left to relay
      }
      // Text was present — continue relaying the text-only portion (fall through;
      // attachment/embed loops below will skip blocked media naturally).
    }

    // Preserve URLs in the relayed/stored content so the overlay can render
    // them as truncated clickable hyperlinks. Append attachment URLs (images /
    // files) and embed URLs (link previews) that the user shared, so each
    // attached file/link still reaches the chat as a real URL.
    let content = inboundCard?.content ?? msg.content;
    for (const att of msg.attachments.values()) {
      if (!att.url) continue;
      if (isBlockedMediaUrl(att.url, att.contentType)) continue; // drop image/GIF attachment
      content += (content ? ' ' : '') + att.url;
    }

    // Discord resolves embeds (Tenor / Giphy / YouTube link previews) ASYNCHRONOUSLY
    // — they typically arrive 0.5-2 s AFTER the messageCreate event. If we relay
    // immediately we get the bare page URL (tenor.com/view/...) instead of the
    // resolved media URL (media1.tenor.com/...gif). When a URL is present but no
    // embeds, briefly wait and re-fetch the message so the embed has time to land.
    let embeds: ReadonlyArray<{ url?: string | null; image?: { url?: string | null } | null; video?: { url?: string | null } | null; thumbnail?: { url?: string | null } | null }> = msg.embeds;
    if (embeds.length === 0 && /https?:\/\//i.test(msg.content)) {
      try {
        await new Promise(r => setTimeout(r, 1800));
        const refreshed = await msg.channel.messages.fetch(msg.id);
        if (refreshed.embeds.length > 0) embeds = refreshed.embeds;
      } catch (err) {
        logger.debug({ err }, 'Embed re-fetch failed (non-fatal)');
      }
    }

    for (const emb of embeds) {
      if (inboundCard) break;
      // Pick a URL the overlay can ACTUALLY render. Tenor embeds usually have:
      //   image: null
      //   video: media\d*.tenor.com/{TOKEN}/file.mp4    (SkiaSharp can't decode)
      //   thumbnail: media\d*.tenor.com/{TOKEN}/file.png (often a static PNG,
      //                                                   but Tenor sometimes
      //                                                   serves it as a GIF)
      // The animated GIF lives at a sibling URL with a different format token.
      // Swap the MP4 token's last 4 chars to 'AAAd' and extension to '.gif' to
      // get the animated GIF that SKCodec CAN decode.
      const tenorMp4ToGif = (mp4: string): string | null => {
        const m = mp4.match(/^(https?:\/\/media\d*\.tenor\.com\/)([A-Za-z0-9_-]{12})[A-Za-z0-9_-]{4}\/([^?]+)\.mp4(\?.*)?$/);
        return m ? `${m[1]}${m[2]}AAAd/${m[3]}.gif${m[4] ?? ''}` : null;
      };
      const videoUrl = emb.video?.url ?? undefined;
      const tenorGif = videoUrl ? tenorMp4ToGif(videoUrl) : null;
      const eUrl = emb.image?.url || tenorGif || emb.thumbnail?.url || videoUrl || emb.url;
      if (!eUrl || content.includes(eUrl)) continue;
      // Drop image/GIF embed URLs in main/public channels.
      if (isBlockedMediaUrl(eUrl)) continue;
      content += (content ? ' ' : '') + eUrl;
    }

    // Strip any image/GIF URLs the user typed directly into the message text
    // (e.g. a pasted tenor.com or imgur link) when the destination channel
    // disallows them.
    if (/https?:\/\//i.test(content)) {
      content = content
        .split(/\s+/)
        .filter(tok => !(/^https?:\/\//i.test(tok) && isBlockedMediaUrl(tok)))
        .join(' ');
    }
    if (!content.trim()) return;

    // Resolve Discord user-mention tokens (<@id>) to readable names BEFORE
    // automod / broadcast, so the overlay sees "@FO76Name" or "@DiscordName"
    // instead of the raw snowflake token.
    const normalizedReferences = await resolveInboundUserMentions(content, msg);
    content = normalizedReferences.content;

    if (content.length > 500) content = content.slice(0, 497) + '...';

    const messageId = uuidv4();
    const createdAt = new Date().toISOString();

    // Resolve the display name properly.
    //  • Discord DISPLAY name (server nickname / global name), NOT the @handle.
    //  • If this Discord ID is linked to a website account WITH a real FO76 name,
    //    relay UNDER that account so the user's FO76 name + normal styling show
    //    (and history resolves correctly too). The overlay adds the purple
    //    [Discord] tag from source:'discord'.
    // msg.member (and its server nickname) is often absent from the gateway
    // payload — and we don't run the GuildMembers intent — so the relay was
    // falling through to the @handle (username). Fetch the member over REST
    // (works without the intent) to get the server nickname / display name.
    let relayMember = msg.member;
    if (!relayMember && msg.guild) {
      relayMember = await msg.guild.members.fetch(msg.author.id).catch(() => null);
    }
    const discordDisplay =
      relayMember?.displayName
      ?? (msg.author as { globalName?: string }).globalName
      ?? msg.author.username;

    let relayUserId: string | undefined;
    let relayUsername: string;
    try {
      const linked = await prisma.user.findFirst({
        where: { discordId: msg.author.id },
        select: { id: true, username: true, chatName: true },
      });
      const hasFo76Name =
        !!linked?.username && !isSyntheticRelayUsername(linked.username);

      if (linked && (hasFo76Name || linked.chatName)) {
        relayUserId = linked.id;
        relayUsername = linked.chatName ?? linked.username;
      } else {
        // Synthetic Discord-relay user. username = `pending-discord-<id>` so
        // resolveDisplayName() skips it and falls through to discordDisplayName.
        // We now set discordId so a later real install linking this Discord account
        // will merge into this row (via mergeUserInto) rather than orphaning it.
        // Guard: if a canonical row already owns this discordId (e.g. the user just
        // linked from the desktop before their Discord message was processed), prefer
        // that canonical row — don't create a duplicate.
        const canonicalByDiscordId = await prisma.user.findFirst({
          where: { discordId: msg.author.id },
          select: { id: true },
        });
        let synth: { id: string };
        if (canonicalByDiscordId) {
          // A canonical row already claims this discordId — update its display name
          // and use it directly as the relay user so there's no duplicate.
          await runRequiredMutation('domain', '66164f872fb9dbefcde808e3', { stage: 'primary-write-unconfirmed', rowId: canonicalByDiscordId.id }, () => prisma.user.update({
            where: { id: canonicalByDiscordId.id },
            data: { discordDisplayName: discordDisplay, discordUsername: msg.author.username },
          }), isPrismaAtomicRefusal, undefined, undefined);
          synth = { id: canonicalByDiscordId.id };
        } else {
          synth = await runRequiredMutation('domain', 'e193fd90a5cc48bd5e25e496', { stage: 'primary-write-unconfirmed', discordId: msg.author.id }, () => prisma.user.upsert({
            where: { installToken: `discord:${msg.author.id}` },
            update: { discordDisplayName: discordDisplay, discordUsername: msg.author.username },
            create: {
              username: `pending-discord-${msg.author.id}`,
              installToken: `discord:${msg.author.id}`,
              discordId: msg.author.id,   // ← set so future install merges into this row
              discordDisplayName: discordDisplay,
              discordUsername: msg.author.username,
            },
            select: { id: true },
          }), isPrismaAtomicRefusal, undefined, undefined);
        }
        relayUserId = synth.id;
        relayUsername = discordDisplay;
      }
    } catch {
      return;
    }

    if (!relayUserId) return;

    // Run our automod engine on the incoming Discord message before relaying it
    // to the in-game overlay or persisting it. Discord's own AutoMod does NOT
    // scan messages posted by our bot (bot/webhook messages bypass it), and it
    // also doesn't enforce our custom word-filter rules. Any content that would
    // be blocked if typed in-game must also be blocked when bridged from Discord.
    // Uses a lazy require to avoid circular module-load ordering issues.
    try {
      const { engineEvaluate } = require('./autoModEngine') as typeof import('./autoModEngine');
      const discordRelayUser = {
        id: relayUserId,
        username: relayUsername,
        discordUsername: msg.author.username,
        discordId: msg.author.id,
      };
      const engineResult = await engineEvaluate(content, channelId, discordRelayUser, { spamPolicy: 'shared-chat' });
      if (engineResult.block) {
        logger.info(
          { userId: relayUserId, discordUserId: msg.author.id, channelId },
          '[discord-relay] message blocked by automod engine — not relayed to overlay',
        );
        // Optionally notify the Discord author via DM that their message was blocked.
        try {
          await msg.author.send(
            'Your message in the in-game chat channel was blocked by the content filter and was not posted.',
          );
        } catch {
          // DMs may be closed — non-fatal.
        }
        return;
      }
    } catch (err) {
      // Non-fatal: if the engine errors, log and allow through (fail-open) rather
      // than silently dropping all Discord messages on an engine crash.
      logger.warn({ err }, '[discord-relay] automod engine error — relaying message without filter (fail-open)');
    }

    // ── Inbound wiki URL detection ─────────────────────────────────────────────
    // When a Discord message contains a fallout.fandom.com/wiki/<page> (or
    // fallout.wiki/w/<page>) URL, resolve it against our wiki catalog.  On a hit,
    // attach metadata = { type:'wiki_share', ... } and rewrite the content to
    // "[WIKI] <name>" so the overlay renders the wiki card. Never breaks relay.
    let inboundMetadata: Record<string, unknown> | null = inboundCard?.metadata ?? (normalizedReferences.entities.length > 0
      ? { type: 'chat_entities', entities: normalizedReferences.entities }
      : null);
    let broadcastContent = inboundCard?.content ?? content;
    if (!inboundCard) {
      try {
        const wikiResolved = await resolveWikiUrlFromContent(content);
        if (wikiResolved) {
          const { entry, rawUrl } = wikiResolved;
          inboundMetadata = {
            type: 'wiki_share',
            wikiEntryId: entry.id,
            name: entry.name,
            kind: entry.kind,
            wikiTitle: entry.wikiTitle,
          };
          // Replace the raw URL in content with the "[WIKI] name" token so the
          // overlay card renderer takes over and the bare link isn't shown twice.
          broadcastContent = content.replace(rawUrl, '').replace(/\s{2,}/g, ' ').trim();
          broadcastContent = broadcastContent
            ? `[WIKI] ${entry.name} — ${broadcastContent}`
            : `[WIKI] ${entry.name}`;
        }
      } catch (err) {
        // Non-fatal — relay message normally without wiki metadata
        logger.debug({ err }, '[discord-relay] wiki URL resolution error (non-fatal)');
      }
    }

    // Discord-originated messages are part of the native relay stream too. Allocate
    // the same monotonic cursor used by HUD/WS messages before broadcasting or
    // persisting; the relay subscriber and history query both require relaySeq.
    let relaySeq: number;
    try {
      relaySeq = await nextRelaySeq();
    } catch (err) {
      // Without Redis there is no safe cursor, so do not create a Discord message
      // that the HUD cannot deliver or recover through history.
      logger.warn({ err, discordMessageId: msg.id }, '[discord-relay] relay cursor allocation failed — message not relayed');
      return;
    }

    const discordPayload: Record<string, unknown> = {
      id: messageId,
      content: broadcastContent,
      username: relayUsername,
      userId: relayUserId,
      channelId,
      source: 'discord',
      timestamp: createdAt,
      metadata: inboundMetadata,
      relaySeq,
    };

    // Discord-originated messages must use the exact same resolved cosmetics as
    // messages typed in-game or in the dashboard. History resolves cosmetics on
    // read, but the live broadcast needs the decoration before it leaves this
    // process or supporters see an unstyled message until a reload.
    await attachCosmetics(discordPayload);

    if (broadcastFn) {
      broadcastFn({
        type: 'chat:message',
        payload: discordPayload,
      });
    }

    await messageQueue.add({
      id: messageId,
      content: broadcastContent,
      userId: relayUserId,
      channelId,
      source: 'discord',
      createdAt,
      metadata: inboundMetadata,
      relaySeq,
    }).catch((err: Error) => logger.error({ err }, 'Failed to queue Discord message'));

    await runRequiredMutation('domain', '7afb26c3bc9029ea76048202', { stage: 'primary-write-unconfirmed' }, () => prisma.discordMessageLink.upsert({
      where: {
        discordMessageId_discordChannelId: {
          discordMessageId: msg.id,
          discordChannelId: msg.channelId,
        },
      },
      update: { messageId, isBotMessage: false, discordPrefix: '' },
      create: {
        messageId,
        discordMessageId: msg.id,
        discordChannelId: msg.channelId,
        discordPrefix: '',
        isBotMessage: false,
      },
    }), isPrismaAtomicRefusal, undefined, undefined).catch((err: Error) => {
      runtime.recordFailure('discord:inbound-link', err, { messageId, discordMessageId: msg.id, discordChannelId: msg.channelId });
      logger.warn({ err, discordMessageId: msg.id }, 'Failed to link inbound Discord message');
    });


  });
});

  discordClient.on('messageUpdate', (_oldMessage, newMessage) => {
    syncDiscordMessageUpdate(newMessage).catch((err) => {
      logger.warn({ err, discordMessageId: newMessage?.id }, 'Failed to sync Discord message edit to overlay');
    });
  });

  discordClient.on(
    'typingStart',
    (typing) => relayDiscordTyping(typing).catch((err) => {
      logger.warn({ err, discordChannelId: typing.channel?.id, discordUserId: typing.user?.id }, '[discord-typing] relay failed');
    }),
  );

  discordClient.on('error', (err: Error) => {
    logger.error({ err }, 'Discord client error');
    discordStatus = 'error';
    if (onStatusChange) onStatusChange('error');
  });

  discordClient.on('shardDisconnect', (closeEvent, shardId) => {
    logger.warn({ code: closeEvent.code, shardId }, 'Discord shard disconnected');
    discordStatus = 'disconnected';
    if (onStatusChange) onStatusChange('disconnected');
  });

  // Bound Discord login by a timeout. If Discord's gateway is unreachable,
  // .login() awaits indefinitely — blocking server.ts startup so server.listen()
  // never fires and the HTTP server never binds the port. Discord's availability
  // must not gate the entire chat platform's availability.
  const LOGIN_TIMEOUT_MS = 15_000;
  try {
    await loginRuntimeDiscordClient(runtime, discordClient, env.DISCORD_TOKEN, LOGIN_TIMEOUT_MS);
  } catch (err) {
    logger.warn({ err }, 'Discord login failed — continuing startup without Discord (bridge will reconnect via shard events)');
    discordStatus = 'error';
    if (onStatusChange) onStatusChange('error');
    // Do NOT rethrow — let server.ts continue past this await so the HTTP
    // server can bind. discord.js will continue retrying connections in the
    // background via its own reconnect logic.
  }
}

/**
 * Relay an in-game message to Discord.
 * Called from WS chat:send handler when a channel has discord_relay enabled.
 * channelName is prepended as a tag: [ChannelName] **Username**: message
 */
/** Apply the client-supplied {name, discordId} list directly: replace each
 *  `@name` token with `<@discordId>`. Exact name match, case-insensitive,
 *  word-boundary. Beats fuzzy matching because the client knows which names
 *  came from the autocomplete (so they're guaranteed to correspond to a
 *  linked Discord user). Anything left unmatched falls through to
 *  resolveAppMentions for legacy/free-typed @-text. */
function applyExplicitMentions(text: string, mentions?: Array<{ name: string; discordId: string }>): string {
  if (!mentions || mentions.length === 0 || !text.includes('@')) return text;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Longest-name first so multi-word names beat prefixes.
  const sorted = [...mentions].filter(m => m.name && m.discordId).sort((a, b) => b.name.length - a.name.length);
  let result = text;
  for (const m of sorted) {
    const re = new RegExp(`(?<![A-Za-z0-9])@${esc(m.name)}(?![A-Za-z0-9])`, 'gi');
    result = result.replace(re, `<@${m.discordId}>`);
  }
  return result;
}

// ── Wiki URL helpers ──────────────────────────────────────────────────────────

/**
 * Parse a fallout.fandom.com/wiki/<page> or fallout.wiki/w/<page> URL and
 * return the decoded page title (underscores → spaces). Returns null when the
 * URL does not match either pattern.
 */
function parseWikiUrl(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    let pagePath: string | null = null;
    if (host === 'fallout.fandom.com' && u.pathname.startsWith('/wiki/')) {
      pagePath = u.pathname.slice('/wiki/'.length);
    } else if (host === 'fallout.wiki' && u.pathname.startsWith('/w/')) {
      pagePath = u.pathname.slice('/w/'.length);
    }
    if (!pagePath) return null;
    return decodeURIComponent(pagePath).replace(/_/g, ' ');
  } catch {
    return null;
  }
}

/**
 * Given a Discord message's text content, find the first fallout wiki URL and
 * resolve it to a wiki catalog entry. Returns the entry + the raw URL matched,
 * or null if no wiki URL is present or resolution fails.
 */
async function resolveWikiUrlFromContent(text: string): Promise<{
  entry: { id: string; name: string; kind: string | null; wikiTitle: string };
  rawUrl: string;
} | null> {
  // Quick rejection before regex work
  if (!/fallout\.(fandom\.com\/wiki|wiki\/w)\//i.test(text)) return null;
  const urlMatch = text.match(/https?:\/\/(fallout\.fandom\.com\/wiki|fallout\.wiki\/w)\/[^\s<>"')]+/i);
  if (!urlMatch) return null;
  const rawUrl = urlMatch[0].replace(/[.,;:!?\]}'"]+$/, ''); // strip trailing punctuation
  const pageTitle = parseWikiUrl(rawUrl);
  if (!pageTitle) return null;

  // Try direct getEntry first; fall back to bestMatch on not-found
  try {
    const entry = await getEntry(pageTitle);
    return { entry: { id: entry.id, name: entry.name, kind: entry.kind, wikiTitle: entry.wikiTitle }, rawUrl };
  } catch (err: any) {
    // getEntry throws a 404-style error when not found — try fuzzy match
    if (err?.status === 404 || err?.message?.includes('404') || err?.statusCode === 404) {
      try {
        const match = await bestMatch(pageTitle);
        if (match) {
          return { entry: { id: match.id, name: match.name, kind: match.kind, wikiTitle: match.wikiTitle }, rawUrl };
        }
      } catch {
        // bestMatch failure — non-fatal
      }
    }
    return null;
  }
}

// ── Outbound relay ────────────────────────────────────────────────────────────

async function relayToDiscord(...args: Parameters<typeof relayAdmittedToDiscord>): Promise<void> {
  await runtime.required('discord:relay', () => relayAdmittedToDiscord(...args));
}

async function relayAdmittedToDiscord(channelId: string, username: string, content: string, channelName?: string, mentions?: Array<{ name: string; discordId: string }>, metadata?: Record<string, unknown> | null, sourceMessageId?: string, authorCosmetics?: RelayAuthorCosmetics, sourceCreatedAt?: string): Promise<void> {
  // Only explicitly disabled integration and synthetic health probes are exempt.
  // A configured bridge that has not connected still owes the ordinary effect.
  if (!env.DISCORD_TOKEN) return;
  if (/^\s*\[TEST-ROUNDTRIP/i.test(content) || /^TestBot\d+$/i.test(username.trim())) return;

  let payloadDigest: string | undefined;
  let operationId: string | undefined;
  try {
    // Hold the original structured arguments across asynchronous mapping and
    // mention resolution; a caller cannot mutate the protected input in flight.
    const input = structuredClone({ channelId, username, content, channelName: channelName ?? null,
      mentions: mentions ?? null, metadata: metadata ?? null, authorCosmetics: authorCosmetics ?? null });
    const cardMessage = discordCardMessage(input.metadata);
    const discordPrefix = cardMessage ? '' : buildDiscordRelayPrefix(input.channelName ?? undefined, input.username,
      input.authorCosmetics?.badges, input.authorCosmetics?.guildTag);
    const retained = runtime.discordRelays.retain(sourceMessageId ?? '', sourceCreatedAt ?? '', {
      ...input, discordPrefix,
    });
    payloadDigest = retained.payloadDigest;
    operationId = retained.operationId;
    // Resolve the sole configured destination before any connection/fetch skip.
    // Lookup failure is unknown configuration, never an authoritative empty map.
    const mappings = await loadRelayMappings();
    const explicit = [...mappings].find(([, inGameChannelId]) => inGameChannelId === channelId);
    const discordChannelId = explicit ? explicit[0] : env.DISCORD_CHANNEL_ID;
    if (!discordChannelId) throw new Error('Configured Discord relay has no destination');
    const configDigest = discordRelayDigest(['ordinary-discord-relay-v1', env.DISCORD_SERVER_ID ?? '',
      env.DISCORD_CHANNEL_ID ?? '', [...mappings].sort(([a], [b]) => a.localeCompare(b)), discordChannelId]);
    if (!runtime.discordRelays.expect({ operationId, canonicalId: sourceMessageId ?? '', createdAt: sourceCreatedAt ?? '',
      channelId, discordChannelId, configDigest, payloadDigest })) return;
    if (!discordClient || discordStatus !== 'connected') throw new Error('Configured Discord relay is disconnected');
    const existingLink = await prisma.discordMessageLink.findUnique({ where: { messageId: sourceMessageId } });
    if (existingLink) {
      runtime.recordFailure('discord:retained-link', new Error('Existing Discord link requires private verification'), {
        canonicalId: sourceMessageId, discordMessageId: existingLink.discordMessageId,
        discordChannelId: existingLink.discordChannelId, stage: 'prior-discord-link-requires-verification',
      });
      throw new Error('Existing Discord link requires private verification');
    }

    // Preserve native cards, supporter prefixes, mention guards and watermark.
    const stripped = stripMentions(input.content);
    const withExplicit = applyExplicitMentions(stripped, input.mentions ?? undefined);
    const safeContent = markdownifyLinks(await resolveAppMentions(withExplicit));
    const watermarked = safeContent.length > 0 ? safeContent + ZWS : safeContent;
    const formatted = `${discordPrefix}${watermarked}`;
    const outboundMessage: string | MessageCreateOptions = cardMessage ?? {
      content: formatted,
      allowedMentions: outboundAllowedMentions(safeContent),
    } satisfies MessageCreateOptions;

    const discordChannel = await discordClient.channels.fetch(discordChannelId);
    if (!discordChannel?.isTextBased() || !('send' in discordChannel)) {
      throw new Error('Configured Discord relay destination is unavailable');
    }
    await queueDiscordSend(discordChannel as TextChannel, outboundMessage, {
      messageId: sourceMessageId ?? '', discordChannelId, discordPrefix, isBotMessage: true,
    }, operationId);
  } catch (err) {
    runtime.recordFailure('discord:relay', err, { channelId, canonicalId: sourceMessageId, createdAt: sourceCreatedAt, operationId,
      sha256: payloadDigest, stage: 'expected-discord-relay-unconfirmed' });
    logger.error(safeDiagnostic(err), 'Failed to relay message to Discord');
    // Ordinary callers intentionally log/catch relay rejection. Keep SDK request
    // bodies, tokens and arbitrary response URLs out of those outer logs too.
    throw new Error('Required Discord relay did not complete; private recovery required');
  }
}

type DiscordGiveaway = GiveawayCard & { id: string; channelId: string };
const pendingGiveawayPosts = new Map<string, Promise<void>>();
const pendingGiveawayResults = new Map<string, Promise<void>>();

function giveawayResultLinkId(giveawayId: string): string {
  return uuidv5(`fcm:giveaway:result:${giveawayId}`, uuidv5.URL);
}

async function giveawayChannel(channelId: string, preferredDiscordChannelId?: string): Promise<TextChannel | null> {
  if (!discordClient || discordStatus !== 'connected') return null;
  const mappings = await loadRelayMappings();
  const discordChannelId = giveawayDiscordChannelId(mappings, channelId, preferredDiscordChannelId);
  if (!discordChannelId) return null;
  const channel = await discordClient.channels.fetch(discordChannelId);
  return channel?.isTextBased() && 'send' in channel ? channel as TextChannel : null;
}

/** Publish the card in the mapped Discord channel once, retaining its ID for live edits. */
export async function postGiveawayCard(giveaway: DiscordGiveaway): Promise<void> {
  const pending = pendingGiveawayPosts.get(giveaway.id);
  if (pending) return pending;
  const publish = (async () => {
    if (await prisma.discordMessageLink.findUnique({ where: { messageId: giveaway.id } })) return;
    const channel = await giveawayChannel(giveaway.channelId);
    if (!channel) return;
    await queueDiscordSend(channel, giveawayDiscordCard(giveaway), {
      messageId: giveaway.id,
      discordChannelId: channel.id,
      discordPrefix: '',
      isBotMessage: true,
    });
  })();
  pendingGiveawayPosts.set(giveaway.id, publish);
  try { await publish; } finally { pendingGiveawayPosts.delete(giveaway.id); }
}

/** Refresh count/buttons from the authoritative row and publish the final result. */
export async function updateGiveawayDiscordCard(giveaway: DiscordGiveaway, announceResult = false): Promise<void> {
  const link = await prisma.discordMessageLink.findUnique({ where: { messageId: giveaway.id } });
  if (link) {
    try {
      const channel = await giveawayChannel(giveaway.channelId, link.discordChannelId);
      if (channel) {
        const message = await channel.messages.fetch(link.discordMessageId);
        const card = giveawayDiscordCard(giveaway);
        await message.edit({ embeds: card.embeds, components: card.components, allowedMentions: card.allowedMentions });
      }
    } catch (err) {
      logger.warn({ err, giveawayId: giveaway.id }, 'Failed to edit Discord giveaway card');
    }
  }
  if (announceResult && giveaway.status !== 'active') {
    await postGiveawayResult(giveaway, link?.discordChannelId);
  }
}

async function postGiveawayResult(giveaway: DiscordGiveaway, preferredDiscordChannelId?: string): Promise<void> {
  const resultId = giveawayResultLinkId(giveaway.id);
  const pending = pendingGiveawayResults.get(resultId);
  if (pending) return pending;
  const publish = (async () => {
    if (await prisma.discordMessageLink.findUnique({ where: { messageId: resultId } })) return;
    // Reconnect repair only announces giveaways whose original card reached Discord.
    if (!await prisma.discordMessageLink.findUnique({ where: { messageId: giveaway.id } })) return;
    const channel = await giveawayChannel(giveaway.channelId, preferredDiscordChannelId);
    if (!channel) return;
    await queueDiscordSend(channel, giveawayWinnerDiscordCard(giveaway), {
      messageId: resultId,
      discordChannelId: channel.id,
      discordPrefix: '',
      isBotMessage: true,
    });
  })();
  pendingGiveawayResults.set(resultId, publish);
  try { await publish; } finally { pendingGiveawayResults.delete(resultId); }
}

// ── Electron download URL helpers ────────────────────────────────────────────
// Filenames MUST match the electron-builder output (productName "Fallout Chat
// Mod", WITH spaces). A mismatch serves a 404 error page → "file corrupted" on
// install. Exported so the publish pipeline can VERIFY both platform downloads
// exist before announcing (releasesController).
// Human-download ZIP URLs for Discord release announcements now live in the
// ENVIRONMENT-AWARE utils/releaseAnnouncement + releaseDownloadUrls modules
// (RELEASE_DOWNLOAD_HOST), so dev/QA announcements link to the dev host instead
// of prod — see releaseDownloadFieldValue().

// Discord "Updates" channel — release announcements are posted here.
const UPDATES_CHANNEL_ID = process.env.DISCORD_UPDATES_CHANNEL_ID || '1479531502567166066';

/**
 * Post a release-announcement embed to the Updates channel. THROWS on failure
 * after retries — the release publisher relies on this being mandatory, so
 * silent skips are unacceptable. Retries with backoff to absorb transient
 * Discord-bridge unavailability (the bot may still be connecting when the
 * publish lands).
 */
async function postReleaseAnnouncement(
  version: string,
  releaseNotes: string,
  hudMod: HudModDownload | undefined,
  options: { target: ReleaseTarget; suppressNotifications?: boolean; portableDownloadUrl?: string },
): Promise<void> {
  const attemptDelays = [0, 500, 1500, 3000, 5000]; // 5 tries, ~10s total
  let lastErr: unknown = null;
  const target = options.target;
  const suppressNotifications = options.suppressNotifications ?? false;

  for (let i = 0; i < attemptDelays.length; i++) {
    if (attemptDelays[i] > 0) await new Promise((r) => setTimeout(r, attemptDelays[i]));

    if (!discordClient || discordStatus !== 'connected') {
      lastErr = new Error(`Discord bot not connected (status=${discordStatus})`);
      continue;
    }
    try {
      const channel = await discordClient.channels.fetch(UPDATES_CHANNEL_ID);
      if (!channel?.isTextBased()) {
        throw new Error(`Updates channel ${UPDATES_CHANNEL_ID} is not a text channel`);
      }
      const embed = new EmbedBuilder()
        .setTitle(releaseAnnouncementTitle(version, target, hudMod))
        .setURL(downloadPageUrl())
        .setColor(0xF1C40F) // gold/yellow — matches the Securitron role color
        .setDescription((releaseNotes || 'A new version is available.').slice(0, 4000))
        .addFields(
          { name: '📥 Download', value: releaseDownloadFieldValue(version, target, hudMod, options.portableDownloadUrl) },
          { name: '❤️ Endorse on Nexus', value: nexusEndorseFieldValue() },
        )
        .setTimestamp(new Date());
      const message = {
        embeds: [embed],
        ...releaseAnnouncementMessage(target, {
          overlayRoleId: env.OVERLAY_UPDATE_NOTIFICATION_ROLE_ID,
          hudRoleId: env.HUD_MOD_UPDATE_NOTIFICATION_ROLE_ID,
        }, suppressNotifications),
      } satisfies MessageCreateOptions;
      await (channel as TextChannel).send(message);
      logger.info({ version, target, channelId: UPDATES_CHANNEL_ID, attempt: i + 1, suppressNotifications }, 'Posted release announcement to Discord');
      return; // success
    } catch (err) {
      lastErr = err;
      logger.warn({ err, version, attempt: i + 1 }, 'Release announcement attempt failed; will retry');
    }
  }

  const errMsg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new Error(`postReleaseAnnouncement failed after ${attemptDelays.length} attempts: ${errMsg}`);
}

// ---------------------------------------------------------------------------
// Embed builder support (dashboard "Discord Embeds" feature)
// ---------------------------------------------------------------------------

/** Shape of an embed as configured in the dashboard / stored in discord_embeds.data. */
export interface EmbedData {
  title?: string;
  description?: string;
  url?: string;
  color?: string | number; // hex string ("#18FF62") or int
  authorName?: string;
  authorIconUrl?: string;
  authorUrl?: string;
  thumbnailUrl?: string;
  imageUrl?: string;
  footerText?: string;
  footerIconUrl?: string;
  timestamp?: boolean;
  fields?: Array<{ name: string; value: string; inline?: boolean }>;
  /** Optional plain-text content sent alongside the embed. */
  content?: string;
}

function parseColor(color?: string | number): number | undefined {
  if (color === undefined || color === null || color === '') return undefined;
  if (typeof color === 'number') return color;
  const hex = color.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return undefined;
  return parseInt(hex, 16);
}

/** Build a discord.js EmbedBuilder from stored EmbedData, applying Discord's limits. */
function buildEmbed(data: EmbedData): EmbedBuilder {
  const embed = new EmbedBuilder();
  if (data.title) embed.setTitle(data.title.slice(0, 256));
  if (data.description) embed.setDescription(data.description.slice(0, 4096));
  if (data.url) embed.setURL(data.url);
  const color = parseColor(data.color);
  if (color !== undefined) embed.setColor(color);
  if (data.authorName) {
    embed.setAuthor({
      name: data.authorName.slice(0, 256),
      iconURL: data.authorIconUrl || undefined,
      url: data.authorUrl || undefined,
    });
  }
  if (data.thumbnailUrl) embed.setThumbnail(data.thumbnailUrl);
  if (data.imageUrl) embed.setImage(data.imageUrl);
  if (data.footerText || data.footerIconUrl) {
    embed.setFooter({ text: (data.footerText || '​').slice(0, 2048), iconURL: data.footerIconUrl || undefined });
  }
  if (data.timestamp) embed.setTimestamp(new Date());
  if (Array.isArray(data.fields) && data.fields.length > 0) {
    embed.addFields(
      data.fields
        .filter((f) => f && f.name && f.value)
        .slice(0, 25)
        .map((f) => ({ name: f.name.slice(0, 256), value: f.value.slice(0, 1024), inline: !!f.inline })),
    );
  }
  return embed;
}

/**
 * Post a dashboard-configured embed to a Discord channel. Throws on failure so the
 * caller (REST controller) can surface the error to the admin.
 */
async function postEmbed(channelId: string, data: EmbedData): Promise<Message> {
  if (!discordClient || discordStatus !== 'connected') {
    throw new Error('Discord bot is not connected');
  }
  const channel = await discordClient.channels.fetch(channelId);
  if (!channel?.isTextBased()) {
    throw new Error('Target channel is not a text channel');
  }
  const message = await (channel as TextChannel).send({
    content: data.content ? data.content.slice(0, 2000) : undefined,
    embeds: [buildEmbed(data)],
  });
  logger.info({ channelId, messageId: message.id }, 'Posted dashboard embed to Discord');
  return message;
}

/**
 * List the roles the bot can actually assign in the configured guild — excludes
 * @everyone, managed/integration roles, and any role at or above the bot's own
 * highest role (Discord won't let it grant those). Used by the reaction-role picker.
 */
async function listAssignableRoles(): Promise<Array<{ id: string; name: string; color: number }>> {
  if (!discordClient || discordStatus !== 'connected') return [];
  const guildId = env.DISCORD_SERVER_ID;
  if (!guildId) return [];
  try {
    const guild = await discordClient.guilds.fetch(guildId);
    const me = await guild.members.fetchMe();
    const botTop = me.roles.highest.position;
    const roles = await guild.roles.fetch();
    return [...roles.values()]
      .filter((r) => r.id !== guild.id && !r.managed && r.position < botTop)
      .sort((a, b) => b.position - a.position)
      .map((r) => ({ id: r.id, name: r.name, color: r.color }));
  } catch (err) {
    logger.warn({ err }, 'Failed to list assignable Discord roles');
    return [];
  }
}

function invalidateMentionableRolesCache(): void {
  mentionableRolesCache = null;
  mentionableRolesCacheExpiresAt = 0;
}

async function getMentionableRoles(): Promise<Array<{ id: string; name: string }>> {
  if (mentionableRolesCache && mentionableRolesCacheExpiresAt > Date.now()) {
    return mentionableRolesCache;
  }
  if (!mentionableRolesPromise) {
    mentionableRolesPromise = listAssignableRoles()
      .then((roles) => roles.map(({ id, name }) => ({ id, name })))
      .catch((err) => {
        logger.warn({ err }, 'Failed to resolve mentionable Discord roles');
        return [];
      })
      .then((roles) => {
        mentionableRolesCache = roles;
        mentionableRolesCacheExpiresAt = Date.now() + MENTIONABLE_ROLE_CACHE_TTL_MS;
        return roles;
      })
      .finally(() => {
        mentionableRolesPromise = null;
      });
  }
  return mentionableRolesPromise;
}

/** List the bot's text channels in the configured guild, for the dashboard picker. */
async function listTextChannels(): Promise<Array<{ id: string; name: string }>> {
  if (!discordClient || discordStatus !== 'connected') return [];
  const guildId = env.DISCORD_SERVER_ID;
  if (!guildId) return [];
  try {
    const guild = await discordClient.guilds.fetch(guildId);
    const channels = await guild.channels.fetch();
    return [...channels.values()]
      .filter((c): c is TextChannel => !!c && c.isTextBased() && 'name' in c)
      .map((c) => ({ id: c.id, name: c.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch (err) {
    logger.warn({ err }, 'Failed to list Discord text channels');
    return [];
  }
}

/**
 * Returns the raw discord.js Client instance (or null if not yet initialised).
 * Used by discordEmojisController to access guild.emojis.cache without creating
 * a circular import at module-load time.
 */
function getDiscordClient(): import('discord.js').Client | null {
  return discordClient;
}

// Cached mod-log channel ID — refreshed every 60s from moderation_settings.
let modLogChannelIdCache: string | null = null;
let modLogChannelCacheAt = 0;
const MOD_LOG_CHANNEL_DEFAULT = '1509345764654977035'; // #vault-security

async function getModLogChannelId(): Promise<string> {
  if (modLogChannelIdCache && Date.now() - modLogChannelCacheAt < 60_000) return modLogChannelIdCache;
  try {
    const row = await prisma.moderationSetting.findUnique({ where: { key: 'mod_log_channel_id' } });
    modLogChannelIdCache = row?.value || MOD_LOG_CHANNEL_DEFAULT;
  } catch {
    modLogChannelIdCache = MOD_LOG_CHANNEL_DEFAULT;
  }
  modLogChannelCacheAt = Date.now();
  return modLogChannelIdCache;
}

/** Invalidate the mod-log channel ID cache (call after updateSettings saves mod_log_channel_id). */
function invalidateModLogCache(): void {
  modLogChannelIdCache = null;
  modLogChannelCacheAt = 0;
}

/**
 * Post a mod-log alert embed to the configured mod-log Discord channel.
 * Fire-and-forget: errors are warn-logged and NEVER thrown to the caller —
 * alerting must not break a ban, mute, report, or automod action.
 */
async function postModAlert(embed: EmbedData): Promise<void> {
  try {
    const channelId = await getModLogChannelId();
    await postEmbed(channelId, embed);
  } catch (err) {
    logger.warn({ err }, 'postModAlert: failed to post mod-log embed (non-fatal)');
  }
}

/**
 * Set a guild member's server nickname to their FO76 character name.
 *
 * Called from the register controller after a successful username upsert when the
 * user has a linked discordId. Failures are ALWAYS non-fatal: log + return false.
 *
 * Known Discord limits this will encounter (caught + logged, never thrown):
 *   - Bot needs the "Manage Nicknames" permission in the guild.
 *   - Discord forbids changing the nickname of the server OWNER (DiscordAPIError 50013).
 *   - Discord forbids changing members whose top role is >= the bot's top role
 *     (DiscordAPIError 50013 "Missing Permissions" — role hierarchy).
 *   - If nickname is null/empty, the member's nickname is CLEARED (reverts to
 *     their Discord username). We pass the FO76 name, so this is intentional.
 */
async function setMemberNickname(
  discordId: string,
  nickname: string,
  reason = 'FO76 character name sync',
): Promise<boolean> {
  if (!discordClient || discordStatus !== 'connected') {
    logger.debug({ discordId }, '[nickname-sync] bot not connected, skipping nickname set');
    return false;
  }
  const guildId = env.DISCORD_SERVER_ID;
  if (!guildId) {
    logger.debug({ discordId }, '[nickname-sync] DISCORD_SERVER_ID not set, skipping');
    return false;
  }
  try {
    const guild = await discordClient.guilds.fetch(guildId);
    // Discord never lets a bot rename the guild owner, even when the bot has every
    // relevant permission. Treat it as an expected no-op rather than a 50013 error.
    if (guild.ownerId === discordId) {
      logger.debug({ discordId }, '[nickname-sync] skipped — Discord does not permit renaming the guild owner');
      return false;
    }
    const member = await guild.members.fetch(discordId);
    // Discord's 32-character cap applies to Unicode characters, not UTF-16 units.
    const truncated = Array.from(nickname).slice(0, 32).join('');
    if ((member.nickname ?? '') === truncated) {
      logger.debug({ discordId, nickname: truncated }, '[nickname-sync] nickname already current');
      return true;
    }
    await member.setNickname(truncated || null, reason);
    logger.info({ discordId, nickname: truncated }, '[nickname-sync] set guild member nickname');
    return true;
  } catch (err: any) {
    // 50013 = Missing Permissions (server owner or role hierarchy block).
    const code = err?.code ?? err?.rawError?.code;
    const isHierarchyBlock = code === 50013;
    if (isHierarchyBlock) {
      // Expected for any member who outranks the bot (or is the server owner) —
      // Discord forbids the rename regardless of permissions. Not actionable, so
      // keep it at debug instead of spamming prod logs for every higher-role user.
      logger.debug({ discordId, code }, '[nickname-sync] skipped — member outranks the bot or is the owner (expected)');
    } else {
      logger.warn({ err, discordId, code }, '[nickname-sync] failed to set guild member nickname (non-fatal — check Manage Nicknames permission and role hierarchy)');
    }
    return false;
  }
}

function invalidateRelayMappingsCache(): void {
  mappingsCache = null;
  mappingsLastLoaded = 0;
}

export { start, setBroadcast, getStatus, getDiscordClient, relayToDiscord, editDiscordRelayMessage, syncDiscordMessageUpdate, invalidateRelayMappingsCache, loadRelayMappings, relayDiscordTyping, postReleaseAnnouncement, postEmbed, postModAlert, invalidateModLogCache, getModLogChannelId, listTextChannels, listAssignableRoles, setMemberNickname, stripMentions };
export type { };
module.exports = { start, setBroadcast, getStatus, getDiscordClient, relayToDiscord, postGiveawayCard, updateGiveawayDiscordCard, buildDiscordRelayPrefix, editDiscordRelayMessage, syncDiscordMessageUpdate, invalidateRelayMappingsCache, loadRelayMappings, relayDiscordTyping, postReleaseAnnouncement, postEmbed, postModAlert, invalidateModLogCache, getModLogChannelId, listTextChannels, listAssignableRoles, setMemberNickname, stripMentions };
