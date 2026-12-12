/**
 * Private messages (PMs) for the in-game HUD widget.
 *
 * The HUD sends `/w <name> <message>` (aliases `/pm`, `/msg`, `/whisper`) or
 * `/re <message>` (`/reply`) on any channel. The relay intercepts those bodies,
 * resolves the recipient here, and sends through the same governed private-message
 * path as the overlay/website, so HUD and overlay PMs are one conversation history.
 *
 * Delivery to a HUD is a private `system` channel event, the same channel and
 * carrier combination already proven for FCMACK receipts on ZFE and xScal. PM
 * metadata travels in the FCMHUD/1 carrier in `targetUserId`:
 *
 *   FCMHUD/1;m=<pm id>;pm=in|out;pn=<peer display name>[;ph=1][;n=..;s=1;c=..;gt=..;gc=..;t=..]
 *
 * `pm` is the direction from the viewer's side, `pn` the other party's chat name,
 * and `ph=1` marks a backfilled history row (never counted as unread). The row shows
 * the peer's name ("Dana" or "To Dana"), so the peer's supporter cosmetics follow in
 * the same keys a public row uses: the name on a PM row looks like it does in public chat. Only widgets
 * at or above MIN_HUD_PRIVATE_MESSAGES_VERSION receive these events.
 */

import prisma from '../../config/prisma';
import { getBlockedIds, getBlockerIds } from '../blockService';
import { DISPLAY_NAME_SELECT, resolveUserDisplayName } from '../../utils/userDisplayName';
import {
  HUD_COSMETICS_TRANSPORT_PREFIX, encodeHudCarrierText, relayHudCosmeticFields, relayHudCosmetics,
  type RelayHudCosmetics,
} from './relayCosmetics';

/** Recent PMs replayed to a capable widget at subscribe time and on static resync. */
export const HUD_PM_BACKFILL_LIMIT = 20;
/** Longest recipient name accepted from a HUD command. */
export const HUD_PM_MAX_NAME_LENGTH = 64;
/** The private feedback key (`g=`) is bounded by the widget's notice row. */
export const HUD_PM_FEEDBACK_MAX = 180;

export type HudPrivateMessageCommand =
  | { kind: 'send'; name: string; content: string }
  | { kind: 'reply'; content: string }
  | { kind: 'usage'; feedback: string };

const SEND_COMMAND = /^\/(?:w|pm|msg|whisper)(?:\s+([\s\S]*))?$/i;
const REPLY_COMMAND = /^\/(?:re|reply)(?:\s+([\s\S]*))?$/i;

export const HUD_PM_SEND_USAGE = 'Usage: /w <name> <message>';
export const HUD_PM_REPLY_USAGE = 'Usage: /re <message>';

/**
 * Parse a HUD PM command. Returns null for anything that is not a PM command, so
 * ordinary chat (including `/r` Raids and `/c` guild chat) is untouched. A quoted
 * name allows spaces: `/w "Some Name" hello`.
 */
export function parseHudPrivateMessageCommand(body: unknown): HudPrivateMessageCommand | null {
  if (typeof body !== 'string') return null;
  const text = body.trim();
  const reply = REPLY_COMMAND.exec(text);
  if (reply) {
    const content = (reply[1] ?? '').trim();
    return content ? { kind: 'reply', content } : { kind: 'usage', feedback: HUD_PM_REPLY_USAGE };
  }
  const send = SEND_COMMAND.exec(text);
  if (!send) return null;
  const rest = (send[1] ?? '').trim();
  let name = '';
  let content = '';
  if (rest.startsWith('"')) {
    const close = rest.indexOf('"', 1);
    if (close > 1) {
      name = rest.slice(1, close).trim();
      content = rest.slice(close + 1).trim();
    }
  } else {
    const match = /^(\S+)\s+([\s\S]+)$/.exec(rest);
    if (match) {
      name = match[1];
      content = match[2].trim();
    }
  }
  if (!name || !content || name.length > HUD_PM_MAX_NAME_LENGTH) {
    return { kind: 'usage', feedback: HUD_PM_SEND_USAGE };
  }
  return { kind: 'send', name, content };
}

/** The `g=` carrier the widget renders as private command feedback. */
export function hudPrivateMessageFeedbackTarget(feedback: string): string {
  return `${HUD_COSMETICS_TRANSPORT_PREFIX}g=${encodeHudCarrierText(feedback, HUD_PM_FEEDBACK_MAX)}`;
}

export const hudPmFeedback = {
  noMatch: (name: string) => `No FCM player named ${name}.`,
  ambiguous: (name: string) => `More than one FCM player is named ${name}. Use the overlay to message them.`,
  noReplyTarget: 'No one to reply to yet.',
};

/** The minimal PM shape both the websocket broadcast and the relay understand. */
export interface HudPrivateMessage {
  id: string;
  senderId: string;
  recipientId: string;
  content: string;
  createdAt: string;
}

/** Validate a `pm:message` websocket payload (local hook or Redis broadcast). */
export function readHudPrivateMessage(value: unknown): HudPrivateMessage | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const { id, senderId, recipientId, content, createdAt } = record;
  if (typeof id !== 'string' || !id || typeof senderId !== 'string' || !senderId
    || typeof recipientId !== 'string' || !recipientId || senderId === recipientId
    || typeof content !== 'string' || typeof createdAt !== 'string') return null;
  return { id, senderId, recipientId, content, createdAt };
}

/**
 * Marks a built PM event so replay paths never re-encode its carrier as a cosmetic
 * envelope. Symbols are not serialized, so the wire event is unchanged.
 */
export const HUD_PM_EVENT = Symbol('hudPrivateMessageEvent');

export function isHudPrivateMessageEvent(event: unknown): boolean {
  return typeof event === 'object' && event !== null
    && (event as { [HUD_PM_EVENT]?: boolean })[HUD_PM_EVENT] === true;
}

/** Build the private system event one viewer receives for one PM. */
export function hudPrivateMessageEvent(
  pm: HudPrivateMessage,
  viewerId: string,
  peerName: string,
  cursor: number,
  history = false,
  peerCosmetics: RelayHudCosmetics = {},
): Record<string, unknown> {
  const direction = pm.senderId === viewerId ? 'out' : 'in';
  const cosmetics = relayHudCosmeticFields(peerCosmetics, { includeLink: false });
  const carrier = `${HUD_COSMETICS_TRANSPORT_PREFIX}m=${encodeURIComponent(pm.id)};pm=${direction};`
    + `pn=${encodeURIComponent(peerName)}${history ? ';ph=1' : ''}`
    + (cosmetics.length > 0 ? `;${cosmetics.join(';')}` : '');
  return {
    id: cursor,
    kind: 'chat.message',
    channel: 'system',
    messageId: pm.id,
    senderUserId: 'system',
    senderDisplayName: 'FCM',
    targetUserId: carrier,
    body: pm.content,
    createdAt: pm.createdAt,
    [HUD_PM_EVENT]: true,
  };
}

/**
 * Current HUD-safe cosmetics for each user, resolved once per user. A user whose lookup
 * fails (or who has none) maps to `{}`; this never throws, so cosmetics can never stop a PM.
 */
export async function hudCosmeticsForUsers(userIds: string[]): Promise<Map<string, RelayHudCosmetics>> {
  const ids = [...new Set(userIds.filter(id => typeof id === 'string' && id.length > 0))];
  const result = new Map<string, RelayHudCosmetics>();
  try {
    // Loaded on first use: cosmeticsService pulls in the supporter/Redis graph, which modules
    // that only build guild/PM carriers (and their isolated runtime fixtures) must not load.
    const { attachCosmeticsToHistory } = require('../cosmetics/cosmeticsService') as typeof import('../cosmetics/cosmeticsService');
    const decorated = await attachCosmeticsToHistory(ids.map(userId => ({ userId } as Record<string, unknown>)));
    decorated.forEach((source, index) => result.set(ids[index], relayHudCosmetics(source)));
  } catch { /* a PM still delivers without cosmetics */ }
  return result;
}

/** The other participant from the viewer's side. */
export function privateMessagePeer(pm: HudPrivateMessage, viewerId: string): string {
  return pm.senderId === viewerId ? pm.recipientId : pm.senderId;
}

type NamedUser = {
  id: string;
  chatName?: string | null;
  hudPairingTokensLinked?: Array<{ fo76Name: string }>;
} & Parameters<typeof resolveUserDisplayName>[0];

const LINKED_TOKEN_NAMES = {
  where: { revokedAt: null },
  orderBy: [{ lastUsedAt: { sort: 'desc' as const, nulls: 'last' as const } }],
  select: { fo76Name: true },
};

/** The chat name FCM shows for a user in-game: chat name, newest linked FO76 name, then profile. */
function chatDisplayName(user: NamedUser): string {
  const chatName = user.chatName?.trim();
  if (chatName) return chatName;
  const fo76Name = user.hudPairingTokensLinked?.map(token => token.fo76Name.trim()).find(Boolean);
  return fo76Name ?? resolveUserDisplayName(user);
}

/** Every name a user is shown under in chat; a HUD `/w` name must equal one of them. */
function shownNames(user: NamedUser): string[] {
  const chatName = user.chatName?.trim();
  if (chatName) return [chatName];
  const names = (user.hudPairingTokensLinked ?? []).map(token => token.fo76Name.trim()).filter(Boolean);
  names.push(resolveUserDisplayName(user));
  return names;
}

export async function chatDisplayNames(userIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(userIds)];
  const users = ids.length === 0 ? [] : await prisma.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, ...DISPLAY_NAME_SELECT, hudPairingTokensLinked: LINKED_TOKEN_NAMES },
  });
  const names = new Map<string, string>();
  for (const user of users as NamedUser[]) names.set(user.id, chatDisplayName(user));
  for (const id of ids) if (!names.has(id)) names.set(id, 'unknown');
  return names;
}

export type RecipientResolution =
  | { kind: 'none' }
  | { kind: 'one'; userId: string; name: string }
  | { kind: 'many' };

/**
 * Resolve a HUD `/w` name to one FCM account by exact, case-insensitive match on the
 * names FCM shows in chat. Self-matches are kept so the PM service returns its own
 * "You cannot message yourself." rule.
 */
export async function resolvePrivateMessageRecipient(name: string): Promise<RecipientResolution> {
  const wanted = name.trim();
  if (!wanted) return { kind: 'none' };
  const equals = { equals: wanted, mode: 'insensitive' as const };
  const candidates = await prisma.user.findMany({
    where: {
      OR: [
        { chatName: equals },
        { username: equals },
        { steamDisplayName: equals },
        { discordDisplayName: equals },
        { discordUsername: equals },
        { fo76CharacterName: equals },
        { fo76AccountName: equals },
        { hudPairingTokensLinked: { some: { revokedAt: null, fo76Name: equals } } },
      ],
    },
    select: { id: true, ...DISPLAY_NAME_SELECT, hudPairingTokensLinked: LINKED_TOKEN_NAMES },
    take: 10,
  });
  const key = wanted.toLowerCase();
  const matches = (candidates as NamedUser[])
    .filter(user => shownNames(user).some(shown => shown.toLowerCase() === key));
  if (matches.length === 0) return { kind: 'none' };
  if (matches.length > 1) return { kind: 'many' };
  return { kind: 'one', userId: matches[0].id, name: chatDisplayName(matches[0]) };
}

/** The partner of the user's most recent PM, sent or received. */
export async function lastPrivateMessagePartner(userId: string): Promise<string | null> {
  const conversation = await prisma.privateConversation.findFirst({
    where: { OR: [{ userAId: userId }, { userBId: userId }], lastMessageAt: { not: null } },
    orderBy: { lastMessageAt: 'desc' },
    select: { userAId: true, userBId: true },
  });
  if (!conversation) return null;
  return conversation.userAId === userId ? conversation.userBId : conversation.userAId;
}

/** Newest visible PMs for a HUD backfill, oldest first, with blocked pairs removed. */
export async function recentPrivateMessagesForHud(
  userId: string,
  limit = HUD_PM_BACKFILL_LIMIT,
): Promise<HudPrivateMessage[]> {
  const [blocked, blockers] = await Promise.all([getBlockedIds(userId), getBlockerIds(userId)]);
  const rows = await prisma.privateMessage.findMany({
    where: { isDeleted: false, conversation: { OR: [{ userAId: userId }, { userBId: userId }] } },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: {
      id: true, senderId: true, content: true, createdAt: true,
      conversation: { select: { userAId: true, userBId: true } },
    },
  });
  const messages: HudPrivateMessage[] = [];
  for (const row of rows) {
    const other = row.conversation.userAId === userId ? row.conversation.userBId : row.conversation.userAId;
    if (blocked.has(other) || blockers.has(other)) continue;
    messages.push({
      id: row.id,
      senderId: row.senderId,
      recipientId: row.senderId === userId ? other : userId,
      content: row.content,
      createdAt: row.createdAt.toISOString(),
    });
  }
  return messages.reverse();
}

type HudPrivateMessageDelivery = (pm: HudPrivateMessage) => void;
let registeredDelivery: HudPrivateMessageDelivery = () => {};

/** The relay registers its subscriber delivery without handlers.ts importing relayHandler. */
export function registerHudPrivateMessageDelivery(delivery: HudPrivateMessageDelivery): void {
  registeredDelivery = delivery;
}

/** Called after a PM is stored and broadcast on this instance. Never throws. */
export function notifyHudPrivateMessage(payload: unknown): void {
  const pm = readHudPrivateMessage(payload);
  if (!pm) return;
  try { registeredDelivery(pm); } catch { /* HUD delivery must not break overlay PMs */ }
}
