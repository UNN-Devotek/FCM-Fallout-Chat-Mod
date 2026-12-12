import { bindRequiredTransactionClient, createRequiredAudit, isPrismaAtomicRefusal, isRowCountNoChange, runRequiredBundle, runRequiredLookup, runRequiredMutation, runRequiredPublicationPrerequisite, runRequiredTransaction } from '../../lib/requiredEffects';
import { cancelProducerTimer, runtime, producerInterval } from '../../runtime';
import { accountSocket } from '../../runtime/ingress';
/**
 * relayHandler.ts — ZFE chat.v1 JSON-frame op dispatcher.
 *
 * Handles a single WebSocket connection on the /relay path. Supports two
 * connection modes:
 *   - Short-lived RPC: one request frame → one response frame (register, hello,
 *     send, poll, report, moderationAction).
 *   - Long-lived push: subscribe → acknowledgement + live event push.
 *
 * Identity model:
 *   - register: server mints userId + token; stores argon2id hash; returns token
 *     ONCE (never again). User is "limited" until linked (no Discord/Nexus/Steam account).
 *   - hello: token re-auth; may update displayName. Never returns the token.
 *   - Every subsequent op re-validates the token per frame.
 *
 * World/roster controls:
 *   Reserved control messages are intercepted before ingestMessage. The authenticated
 *   relay token supplies the actor identity; payloads are bounded HUD metadata and
 *   are never broadcast or persisted as chat.
 *
 * Production guard: default-off until RELAY_PRODUCTION_ENABLED is explicitly enabled.
 */

import { chatSlowmodeMessage } from '../chatSlowmodeService';
import type WebSocket from 'ws';
import type http from 'http';
import { v4 as uuidv4 } from 'uuid';
import { Prisma } from '@prisma/client';
import { getRedisClient, getSubscriberClient } from '../../config/redis';
import prisma from '../../config/prisma';
import logger from '../../config/logger';
import env from '../../config/environment';
import { registerLocalPresenceSource, flushLocalPresenceToRedis } from '../onlinePresenceService';
import { INSTANCE_ID } from '../../config/instanceIdentity';
import { clientIp } from '../../utils/clientIp';
import { mintToken, verifyToken, updateDisplayName, markRelayTokenLinked } from './tokenService';
import { slugToChannelId, channelIdToSlug, ALL_SLUGS, SLUG_TO_UUID } from './channelMap';
import { repairChannel, repairBody, readWireDisplayName } from './wireSanitize';
import { setWorldId, getWorldId } from './worldIdService';
import { readRoster } from './worldRosterService';
import { coordinateRooms, clearRoomMembership, observeNativeRoster, registerNativeRoomHooks } from './roomCoordinator';
import { nextRelaySeq } from './relaySeq';
import {
  rememberClientVersion,
} from './clientCapability';
import {
  rememberTokenClientVersionDurable,
  tokenSupportsHudCosmeticsTransportDurable,
  tokenSupportsHudGuildMessagesDurable,
  tokenSupportsHudPrivateMessagesDurable,
} from './clientCapabilityStore';
import {
  HUD_PM_BACKFILL_LIMIT,
  chatDisplayNames,
  hudPmFeedback,
  hudPrivateMessageEvent,
  hudCosmeticsForUsers,
  hudPrivateMessageFeedbackTarget,
  isHudPrivateMessageEvent,
  lastPrivateMessagePartner,
  parseHudPrivateMessageCommand,
  privateMessagePeer,
  readHudPrivateMessage,
  recentPrivateMessagesForHud,
  registerHudPrivateMessageDelivery,
  resolvePrivateMessageRecipient,
  type HudPrivateMessage,
} from './hudPrivateMessages';
import {
  HUD_GUILD_PM_BACKFILL_LIMIT,
  HUD_GUILD_PRIVATE_ROW_BUDGET,
  hudGuildMessageEvent,
  hudGuildObserverEvent,
  hudGuildObserverLabel,
  hudGuildStateEvent,
  hudGuildStatus,
  readHudGuildMessage,
  recentGuildMessagesForHud,
  registerHudGuildMessageDelivery,
  registerHudGuildStatusDelivery,
  type HudGuildMessage,
} from './hudGuildMessages';
import {
  HUD_GUILD_VIEW_EVENT,
  HUD_GUILD_VIEW_MAX_EVENTS,
  HUD_GUILD_VIEWS_NEED_UPDATE,
  buildHudGuildView,
  hudGuildViewBodies,
  parseHudGuildCommand,
  runHudGuildCommand,
  type HudGuildView,
} from './hudGuildCommands';
import { ingestMessage } from '../ingestMessage';
import { getBlockedIds } from '../blockService';
import { getMutedGuildIds } from '../guilds/guildObserverMutes';
import { getCommands, tryHandleCommand } from '../commandService';
import { hudGiveawayCommand, hudGiveawayFeedback } from './hudGiveawayCommand';
import { hudEventCommand } from './hudEventCommand';
import { getGlobalHudAutoEventMute } from '../hudAutoEventMute';
import { attachCosmetics, attachCosmeticsToHistory } from '../cosmetics/cosmeticsService';
import { refreshSupporterFromHudSend } from '../supporterSyncService';
import {
  relayHudCosmetics,
  relayHudEventForClient,
  relayHudSendAck,
  encodeHudCarrierText,
  type RelayHudCosmetics,
} from './relayCosmetics';
import {
  fanoutRelayLiveChatMessage,
  enqueuePendingLiveFrame,
  type PendingLiveFrame,
  registerRelayLiveFanout,
} from './relayLiveFanout';
import { relayMissedPongLimit, shouldReapSubscriber, supersededSubscriptions } from './relaySubscriberLiveness';
import { engineEvaluate } from '../autoModEngine';
import { getEffectiveRole, isPrivilegedRole, readEffectiveRole } from '../userRoleService';
import {
  publishRebind,
  publishHistoryResync,
  getServerHistory,
  SERVER_EVENTS_CHANNEL,
  type ServerRoomEvent,
} from './serverChat';
import type { RelayToken } from './tokenService';
import { NATIVE_BRIDGE_CONTROL, nativeBridgePrototype, nativeBridgePrototypeEnabled } from './nativeBridgePrototype';
import { renewBridgeLease, clearBridgeLease } from './overlayServerBridge';
import { sendServerMessage, ServerMessageError } from './serverMessageService';
import { parseHudSendCarrier, claimHudSend, hudSendReceiptIdentity, hudSendResponse, HUD_SEND_RECEIPT_SECONDS } from './hudSendReceipt';
import { HUD_LAYOUT_CONTROL, HUD_LAYOUT_EVENT, parseHudLayout, parseHudLayoutControl, readHudLayout, writeHudLayout } from './hudLayoutService';
import { NAMEPLATE_CONTROL, NAMEPLATE_EVENT, parseNameplateRequest, parseNameplateReply, nameplateReply, type NameplateReply } from './nameplatePresence';
import { HUD_OPEN_URL_CONTROL, parseHudOpenUrlControl } from './hudOpenUrl';
import {
  ROOM_DIAGNOSTIC_CONTROL_PREFIX,
  parseHudRoomDiagnostic,
  recordRoomDiagnostic,
} from './roomDiagnostics';

// ── Constants ─────────────────────────────────────────────────────────────────

/**
 * Printable sentinel that the SWF prepends to worldId control messages when it
 * sends on channel 'server'. ZFE rejects/truncates NUL-prefixed chat bodies.
 * Wire format: "FCMCTL/1/WORLD:<worldId>".
 */
const WORLD_ID_SENTINEL_PREFIX  = 'FCMCTL/1/WORLD:';
// LEAVE control: sent when the player leaves a world (worldId cleared). Body is
// exactly the sentinel; identity comes from the authenticated relay frame.
const WORLD_LEAVE_SENTINEL_PREFIX = 'FCMCTL/1/LEAVE';
// ROSTER control: observed nearby character names (the HUD publishes no worldId —
// rooms are derived from sightings). Body is a pipe-separated bounded name list.
const WORLD_ROSTER_SENTINEL_PREFIX = 'FCMCTL/1/ROSTER:';
const ROSTER_SELF_PREFIX = '@self:';
// Explicit UI-reload recovery. Static history is replayed immediately; server-room
// history is held until the next authenticated roster/world bind confirms the room.
const HISTORY_RESYNC_SENTINEL = 'FCMCTL/1/RESYNC';
// v2.9.2 and earlier emitted NUL-prefixed controls. Retain acceptance for clients
// already in a session, but all new widget requests use printable framing.
const LEGACY_WORLD_ID_SENTINEL_PREFIX = '\x00fcm.world.v1\x00';
const LEGACY_WORLD_LEAVE_SENTINEL_PREFIX = '\x00fcm.world.leave.v1\x00';
const LEGACY_WORLD_ROSTER_SENTINEL_PREFIX = '\x00fcm.world.roster.v1\x00';
const MAX_WORLD_ID_LENGTH       = 128;
const MAX_ROSTER_CONTROL_BYTES  = 2048;
const WORLD_CONTROL_WINDOW_SECONDS = 10;
const MAX_WORLD_CONTROLS_PER_WINDOW = 6;
const ROOM_DIAGNOSTIC_WINDOW_SECONDS = 60;
const MAX_ROOM_DIAGNOSTICS_PER_WINDOW = 12;
const REGISTER_WINDOW_SECONDS = 60;
const MAX_REGISTRATIONS_PER_IP = 3;
const REPORT_WINDOW_SECONDS = 10 * 60;
const MAX_REPORTS_PER_WINDOW = 5;
const RELAY_FIRST_FRAME_TIMEOUT_MS = 10_000;
const RELAY_RPC_IDLE_CLOSE_MS = 250;
const POLL_HISTORY_LIMIT        = 75;    // SQL initial history window on cursor=0; handlePoll applies the caller's final max after merging server history
// Reserve an equal initial slice for every durable static feed. Without this,
// a busy General channel can consume the entire cursor-zero window before the
// HUD ever receives Trading, Events, Infests, or Raids history.
const STATIC_HISTORY_CHANNEL_IDS = Object.values(SLUG_TO_UUID);
const STATIC_HISTORY_PER_CHANNEL = Math.max(
  1,
  Math.floor(POLL_HISTORY_LIMIT / STATIC_HISTORY_CHANNEL_IDS.length),
);
// xScal retains at most 128 queued events and asks for at most 64 per poll.
// The complete bounded relay history fits in that queue: 15 rows for each of
// the five durable channels (the 75-row SQL window), the 50-row Redis
// window for the current SERVER room, and one terminal marker. The widget drains this in multiple
// pollEvents calls; truncating it to one poll made xScal and ZFE show different
// initial history.
const NATIVE_SUBSCRIBE_HISTORY_LIMIT = 125;
const SUBSCRIBE_STATIC_HISTORY_PER_CHANNEL = STATIC_HISTORY_PER_CHANNEL;
const SUBSCRIBE_STATIC_HISTORY_LIMIT =
  SUBSCRIBE_STATIC_HISTORY_PER_CHANNEL * STATIC_HISTORY_CHANNEL_IDS.length;
const SUBSCRIBE_SERVER_HISTORY_LIMIT =
  NATIVE_SUBSCRIBE_HISTORY_LIMIT - SUBSCRIBE_STATIC_HISTORY_LIMIT;
// A PM-capable widget also receives up to HUD_PM_BACKFILL_LIMIT private rows. Its Server
// window shrinks by the same amount so the snapshot still fits xScal's 128-event queue.
// A guild-capable widget instead receives HUD_GUILD_PRIVATE_ROW_BUDGET private rows (fewer PMs,
// recent guild rows and one membership marker); its Server window shrinks by that amount.
type PrivateRowCapabilities = { supportsHudPrivateMessages: boolean; supportsHudGuildMessages: boolean };

/** Private rows (PMs, guild rows, guild marker) one subscriber's snapshot may add. */
function privateRowBudget(sub: PrivateRowCapabilities): number {
  if (sub.supportsHudGuildMessages) return HUD_GUILD_PRIVATE_ROW_BUDGET;
  return sub.supportsHudPrivateMessages ? HUD_PM_BACKFILL_LIMIT : 0;
}

/** Newest rows of an oldest-first Server window that fit this subscriber's queue budget. */
function serverWindowFor(history: Array<Record<string, unknown>>, sub: PrivateRowCapabilities) {
  const privateRows = privateRowBudget(sub);
  return privateRows > 0 ? history.slice(-(SUBSCRIBE_SERVER_HISTORY_LIMIT - privateRows)) : history;
}
const REDIS_BROADCAST_CHANNEL   = 'chat:broadcast';
const RELAY_CONTROL_CHANNEL     = 'relay:control';
const MAX_SOCKET_BUFFER_BYTES    = 1_048_576;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HISTORY_RESYNC_BIND_WINDOW_MS = 60_000;
// The HUD's automatic public-event scan uses this prefix and an empty target in Events.
const HUD_AUTO_EVENT_PREFIX = 'Public Event: ';
// Share the process identity with websocket/handlers.ts. This lets the Redis
// fallback skip an event that the direct same-process path already delivered.
const relayInstanceId = INSTANCE_ID;

/**
 * Build the human-facing link-flow URL (bare host + /link) from the public base URL.
 * Env-aware (FCM_PUBLIC_BASE_URL) so dev shows dev.falloutchatmod.com/link and prod shows
 * falloutchatmod.com/link. Scheme is stripped to match the in-game notice's bare-host format.
 */
export function deriveLinkUrl(baseUrl: string): string {
  const host = (baseUrl || 'https://falloutchatmod.com')
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
  return `${host}/link`;
}
const LINK_URL                  = deriveLinkUrl(env.FCM_PUBLIC_BASE_URL);

// ── Link-code service (dynamic import — WT2 may not yet be merged) ────────────

/**
 * Issue a link code for a limited relay identity.
 * Dynamic import so this module compiles solo before WT2 merges into the same
 * deployment. If WT2's linkCodeService is absent, returns null (no-op).
 */
function issueLinkCode(relayUserId: string, reuseActive = false): Promise<string | null> {
  // Use require() so this works in both CJS (Jest/tests) and bundled ESM.
  // Dynamic import() fails in Jest's CJS transform context without --experimental-vm-modules.
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
    const svc: any = require('../../services/linkCodeService');
    if (typeof svc.issueLinkCode === 'function') {
      return Promise.resolve(svc.issueLinkCode(relayUserId, { reuseActive }));
    }
  } catch (err: any) {
    if (
      err?.code === 'MODULE_NOT_FOUND' ||
      (err?.message && (err.message as string).includes('Cannot find module'))
    ) {
      // WT2 not yet merged — graceful no-op.
    } else {
      logger.warn({ err, relayUserId }, '[relayHandler] issueLinkCode failed');
    }
  }
  return Promise.resolve(null);
}

/**
 * Push a SYSTEM NOTICE event to a subscriber connection immediately.
 * Used to deliver the link code to the SWF client right after register/hello.
 *
 * Canonical shape (canonical — WT3 gamemod-dev matches on this):
 *   { id: <cursor>, kind: 'chat.message', channel: 'system',
 *     senderUserId: 'system', senderDisplayName: 'FCM',
 *     body: 'LINK REQUIRED - visit falloutchatmod.com/link, sign in, and enter code: XXXX-XXXX (expires 10m)',
 *     targetUserId: '' }
 *
 * Delivered directly on `ws` — not broadcast (only the registering/hello-ing client sees it).
 */
function linkNoticeBody(code: string | null): string {
  // Format code as XXXX-XXXX if it looks like an 8-char hex/alphanum string.
  const formatted = code && code.length === 8
    ? `${code.slice(0, 4)}-${code.slice(4)}`
    : code ?? '????-????';
  return `LINK REQUIRED - visit ${LINK_URL}, sign in, and enter code: ${formatted} (expires 10m)`;
}

async function pushLinkNotice(ws: WebSocket, relayUserId: string): Promise<void> {
  return runRequiredBundle('publication', 'relayHandler:24e0c904a3c3', async () => {
  const code = await issueLinkCode(relayUserId);

  const redis  = await getRedisClient();
  const cursor = await runRequiredMutation('publication', 'b9fb45a373dfbcc6c668a083', { stage: 'primary-write-unconfirmed' }, () => redis.incr('relay:seq'), undefined, undefined, undefined);

  const event = {
    id:                cursor,
    kind:              'chat.message',
    channel:           'system',
    senderUserId:      'system',
    senderDisplayName: 'FCM',
    body:              linkNoticeBody(code),
    targetUserId:      '',
    createdAt:         new Date().toISOString(),
  };
  send(ws, { op: 'event', cursor, event });

  });
}

/** Recover a consumed notice on the surviving native subscription, not the transient RPC. */
async function pushRecoveredLinkNoticeLocal(relayUserId: string, code: string): Promise<void> {
  const targets = [...subscribers].filter(sub => sub.userId === relayUserId
    && !sub.linkedUserId && sub.ws.readyState === 1);
  if (targets.length === 0) return;
  return runRequiredPublicationPrerequisite('relay-link-recovery:local-delivery', async () => {
  const cursor = await nextRelaySeq();
  const event = {
    id: cursor, kind: 'chat.message', channel: 'system', senderUserId: 'system',
    senderDisplayName: 'FCM', body: linkNoticeBody(code), targetUserId: '',
    createdAt: new Date().toISOString(),
  };
  const frame = JSON.stringify({ op: 'event', cursor, event });
  for (const sub of targets) {
    // A link-completion callback may have run during the sequence reservation.
    if (!subscribers.has(sub) || sub.linkedUserId) continue;
    if (!sendSubscriberFrame(sub, frame, cursor)) subscribers.delete(sub);
  }
  });
}

async function recoverLinkNotice(relayUserId: string): Promise<void> {
  return runRequiredBundle('publication', 'relayHandler:c21ca77ac0d9', async () => {
  // Reuse a valid code or mint once, then share it with the subscriber's backend.
  // Minting per replica would invalidate the code already displayed by another replica.
  const code = await issueLinkCode(relayUserId, true);
  if (!code || !/^[0-9A-Z]{8}$/.test(code)) throw new Error('Link code unavailable');
  await pushRecoveredLinkNoticeLocal(relayUserId, code);
  const redis = await runRequiredPublicationPrerequisite('relay-link-recovery:publication-client', () => getRedisClient());
  await runRequiredMutation('publication', '627a3a5e27d801da42b14f51', { stage: 'primary-write-unconfirmed' }, () => redis.publish(RELAY_CONTROL_CHANNEL, JSON.stringify({
    kind: 'link-required', relayUserId, code, sourceInstanceId: relayInstanceId,
  })), undefined, undefined, undefined);

  });
}

/**
 * Push a one-shot "link complete" system event to a user's live subscriber(s). Called from the
 * web redeem flow right after markRelayTokenLinked, so an ALREADY-CONNECTED in-game widget
 * transitions from the link screen to chat without waiting for a reconnect. The widget treats a
 * "LINK COMPLETE" system body as the authoritative "now linked" signal (clears its link gate).
 */
export async function notifyLinkComplete(relayUserId: string): Promise<void> {
  return runRequiredBundle('publication', 'relayHandler:459f1d5f30f4', async () => {
  const pushed = await pushLinkCompleteLocal(relayUserId);
  try {
    const redis = await runRequiredLookup('publication', 'relay-link:publication-client', () => getRedisClient());
    await runRequiredMutation('publication', '1c9fc4583381067ef3680cda', { stage: 'primary-write-unconfirmed' }, () => redis.publish(RELAY_CONTROL_CHANNEL, JSON.stringify({
      kind: 'link-complete',
      relayUserId,
      sourceInstanceId: relayInstanceId,
    })), undefined, undefined, undefined);
  } catch (err) {
    logger.warn({ err, relayUserId }, '[relayHandler] cross-instance link completion publish failed');
  }
  logger.info({ relayUserId, pushed }, '[relayHandler] notifyLinkComplete pushed');

  });
}

/** Deliver a link completion only to subscribers owned by this process. */
async function pushLinkCompleteLocal(relayUserId: string): Promise<number> {
  return runRequiredPublicationPrerequisite('relay-link:local-delivery', () => runRequiredBundle('publication', 'relayHandler:0f748fd68b9c', async () => {
  const linkedToken = await prisma.hudPairingToken.findFirst({
    where: { userId: relayUserId, revokedAt: null },
    select: { linkedUserId: true },
  });
  const redis  = await getRedisClient();
  const cursor = await runRequiredMutation('publication', '58e429dec37bf4512b1c262f', { stage: 'primary-write-unconfirmed' }, () => redis.incr('relay:seq'), undefined, undefined, undefined);
  const event = {
    id:                cursor,
    kind:              'chat.message',
    channel:           'system',
    senderUserId:      'system',
    senderDisplayName: 'FCM',
    body:              'LINK COMPLETE - account linked. Chat activated.',
    targetUserId:      '',
    createdAt:         new Date().toISOString(),
  };
  let pushed = 0;
  for (const sub of subscribers) {
    if (sub.userId === relayUserId && sub.ws.readyState === 1) {
      sub.linkedUserId = linkedToken?.linkedUserId ?? null;
      if (sendRaw(sub.ws, JSON.stringify({ op: 'event', cursor, event }))) {
        sub.cursor = Math.max(sub.cursor, cursor);
        pushed++;
      } else {
        subscribers.delete(sub);
      }
    }
  }
  void flushLocalPresenceToRedis();
  return pushed;

  }));
}

// ── Error envelope ────────────────────────────────────────────────────────────

/**
 * Stable error codes:
 *   auth_token_invalid  — token not found / stale
 *   auth_token_revoked  — explicitly revoked
 *   user_banned         — user is banned
 *   rate_limited        — hit ws_rate limit
 *
 * Operational codes (surfaced to SWF but ZFE takes no special action):
 *   permission_denied   — limited identity (not linked), or insufficient role
 *   invalid_channel     — unknown/omitted slug
 *   message_too_long    — body > 500 chars
 *   user_muted          — user is muted
 *   message_blocked     — rejected by automod (NOT a link/permission problem)
 *   slash_ignored       — an unsupported "/command" was typed in-game
 *   invalid_action      — unknown moderationAction action
 */
function errEnvelope(code: string, message: string, retryAfterMs?: number): Record<string, unknown> {
  return { success: false, error: { code, message, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) } };
}

class RelayReportInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RelayReportInputError';
  }
}

interface RelayReportMessage {
  targetUserId: string;
  targetDisplayName: string | null;
}

function sendRaw(ws: WebSocket, frame: string): boolean {
  if (ws.readyState !== 1) return false;
  if (ws.bufferedAmount > MAX_SOCKET_BUFFER_BYTES) {
    logger.warn({ bufferedAmount: ws.bufferedAmount }, '[relayHandler] closing slow subscriber');
    try { ws.close(1013, 'subscriber too slow'); } catch { /* already closed */ }
    return false;
  }
  try {
    ws.send(frame);
    return true;
  } catch { return false; }
}

function send(ws: WebSocket, payload: object): void {
  sendRaw(ws, JSON.stringify(payload));
}

/**
 * A consumed server control is still a successful chat.v1 `send` operation.
 * ZFE requires every successful send response to carry a non-empty messageId,
 * even though controls are intentionally not persisted as chat messages.
 */
function sendControlAck(ws: WebSocket): void {
  send(ws, { success: true, messageId: uuidv4() });
}

/** Resolve just the HUD-safe cosmetic projection for an ephemeral sender. */
async function resolveHudCosmetics(userId: string | null): Promise<RelayHudCosmetics> {
  if (!userId) return {};
  const source: Record<string, unknown> = { userId };
  await attachCosmetics(source);
  return relayHudCosmetics(source);
}

/** Log only cosmetic-presence booleans at the native send boundary. */
function logHudSendAckCosmetics(
  ack: Record<string, unknown>,
  cosmetics: RelayHudCosmetics,
  transportEnabled: boolean,
): void {
  logger.info({
    transportEnabled,
    hasTag: typeof cosmetics.tag === 'string' && cosmetics.tag.trim().length > 0,
    hasStar: cosmetics.supporterStar === true,
    hasStarColor: typeof cosmetics.starColor === 'string' && cosmetics.starColor.length > 0,
    carrierPresent: typeof ack.targetUserId === 'string'
      && ack.targetUserId.startsWith('FCMHUD/1;'),
  }, '[relayHandler] HUD send acknowledgement cosmetics');
}

// ── Authenticated world/roster control parsing ────────────────────────────────

function validWorldId(value: string): string | null {
  const worldId = value.trim();
  if (!worldId || worldId.length > MAX_WORLD_ID_LENGTH || worldId.includes('|')) return null;
  return worldId;
}

function validLegacyTimestamp(value: string): boolean {
  if (!/^\d{1,12}$/.test(value)) return false;
  const timestamp = Number(value);
  return Number.isFinite(timestamp) && Math.abs(Math.floor(Date.now() / 1000) - timestamp) <= 300;
}

function parseWorldIdControl(body: string, actorUserId: string): string | null {
  const prefix = body.startsWith(WORLD_ID_SENTINEL_PREFIX)
    ? WORLD_ID_SENTINEL_PREFIX
    : (body.startsWith(LEGACY_WORLD_ID_SENTINEL_PREFIX) ? LEGACY_WORLD_ID_SENTINEL_PREFIX : null);
  if (!prefix) return null;
  const suffix = body.slice(prefix.length);
  if (prefix === WORLD_ID_SENTINEL_PREFIX || !suffix.includes('|')) return validWorldId(suffix);

  // Standalone FCMBridge legacy format:
  // <worldId>|<relayUserId>|<unixSeconds>|<hmacHex>
  // The relay token is the real authority. The embedded id must match it and
  // the timestamp/signature fields are structural freshness guards; the old
  // client embeds a build-time secret that cannot be treated as a server secret.
  const fields = suffix.split('|');
  if (fields.length !== 4 || fields[1] !== actorUserId || !validLegacyTimestamp(fields[2])) return null;
  if (!/^[0-9a-f]{64}$/i.test(fields[3])) return null;
  return validWorldId(fields[0]);
}

function isWorldLeaveControl(body: string, actorUserId: string): boolean {
  if (body === WORLD_LEAVE_SENTINEL_PREFIX) return true;
  if (!body.startsWith(LEGACY_WORLD_LEAVE_SENTINEL_PREFIX)) return false;
  const fields = body.slice(LEGACY_WORLD_LEAVE_SENTINEL_PREFIX.length).split('|');
  return fields.length === 3
    && fields[0] === actorUserId
    && validLegacyTimestamp(fields[1])
    && /^[0-9a-f]{64}$/i.test(fields[2]);
}

interface ParsedRosterControl { names: string[]; ownAliases: string[] }
function parseWorldRosterControl(body: string): ParsedRosterControl | null {
  const prefix = body.startsWith(WORLD_ROSTER_SENTINEL_PREFIX) ? WORLD_ROSTER_SENTINEL_PREFIX
    : (body.startsWith(LEGACY_WORLD_ROSTER_SENTINEL_PREFIX) ? LEGACY_WORLD_ROSTER_SENTINEL_PREFIX : null);
  if (!prefix) return null;
  const namesField = body.slice(prefix.length);
  if (Buffer.byteLength(namesField, 'utf8') > MAX_ROSTER_CONTROL_BYTES) return null;
  const fields = namesField.length > 0 ? namesField.split(prefix === WORLD_ROSTER_SENTINEL_PREFIX ? '|' : '\x1F') : [];
  if (prefix !== WORLD_ROSTER_SENTINEL_PREFIX) return { names: fields, ownAliases: [] };
  const ownAliases = fields.filter(name => name.startsWith(ROSTER_SELF_PREFIX)).map(name => name.slice(ROSTER_SELF_PREFIX.length));
  const names = fields.filter(name => !name.startsWith(ROSTER_SELF_PREFIX));
  if (ownAliases.length > 4 || names.length > 24
    || [...ownAliases, ...names].some(name => !name || name.length > 64)) return null;
  return { names, ownAliases };
}

/** Per-identity limit prevents a modified client from forcing room recomputation. */
async function checkWorldControlRateLimit(userId: string, maximum = MAX_WORLD_CONTROLS_PER_WINDOW): Promise<boolean> {
  try {
    const redis = await getRedisClient();
    const bucket = Math.floor(Date.now() / 1000 / WORLD_CONTROL_WINDOW_SECONDS);
    const key = `relay:world-control:${userId}:${bucket}`;
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, WORLD_CONTROL_WINDOW_SECONDS + 1);
    return count <= maximum;
  } catch (err) {
    logger.warn({ err, userId }, '[relayHandler] world-control rate limit unavailable');
    return false;
  }
}

/** Diagnostics have an independent budget so evidence can never consume membership controls. */
async function checkRoomDiagnosticRateLimit(userId: string): Promise<boolean> {
  try {
    const redis = await getRedisClient();
    const bucket = Math.floor(Date.now() / 1000 / ROOM_DIAGNOSTIC_WINDOW_SECONDS);
    const key = `relay:room-diagnostic-control:${userId}:${bucket}`;
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, ROOM_DIAGNOSTIC_WINDOW_SECONDS + 1);
    return count <= MAX_ROOM_DIAGNOSTICS_PER_WINDOW;
  } catch (err) {
    logger.warn({ err, userId }, '[relayHandler] room-diagnostic rate limit unavailable');
    return false;
  }
}

/**
 * Registration is intentionally anonymous, but each request performs a 64 MiB
 * Argon2id hash and inserts a token row. Bound it before minting so a public
 * relay cannot be used as an expensive hashing or database-write oracle.
 */
async function checkRegisterRateLimit(ip: string): Promise<boolean> {
  try {
    const redis = await getRedisClient();
    const bucket = Math.floor(Date.now() / 1000 / REGISTER_WINDOW_SECONDS);
    const key = `relay:register:${ip}:${bucket}`;
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, REGISTER_WINDOW_SECONDS + 1);
    return count <= MAX_REGISTRATIONS_PER_IP;
  } catch (err) {
    logger.warn({ err, ip }, '[relayHandler] registration rate limit unavailable');
    return false;
  }
}

/** Reports are a moderation queue write and therefore fail closed if Redis is unavailable. */
async function checkReportRateLimit(userId: string): Promise<boolean> {
  try {
    const redis = await getRedisClient();
    const bucket = Math.floor(Date.now() / 1000 / REPORT_WINDOW_SECONDS);
    const key = `relay:report:${userId}:${bucket}`;
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, REPORT_WINDOW_SECONDS + 1);
    return count <= MAX_REPORTS_PER_WINDOW;
  } catch (err) {
    logger.error({ err, userId }, '[relayHandler] report rate limit unavailable');
    return false;
  }
}

async function accountBlockReason(linkedUserId: string): Promise<'user_banned' | 'user_kicked' | null> {
  const user = await prisma.user.findUnique({
    where: { id: linkedUserId },
    select: { isBanned: true, kickedUntil: true },
  });
  if (user?.isBanned) return 'user_banned';
  if (user?.kickedUntil && new Date(user.kickedUntil).getTime() > Date.now()) return 'user_kicked';
  return null;
}

async function rejectBlockedAccount(ws: WebSocket, linkedUserId: string): Promise<boolean> {
  const reason = await accountBlockReason(linkedUserId);
  if (!reason) return false;
  send(ws, errEnvelope(reason, reason === 'user_banned' ? 'This account is banned' : 'This account is temporarily kicked'));
  return true;
}

// ── Subscribe registry ────────────────────────────────────────────────────────

interface SubscriberState {
  ws: WebSocket;
  userId: string;
  linkedUserId: string | null;
  cursor: number;
  worldId: string | null;
  supportsHudCosmeticsTransport: boolean;
  /** Widget renders private-message events; older widgets must receive no PM at all. */
  supportsHudPrivateMessages: boolean;
  /** Widget renders guild-chat events in its GUILD tab; older widgets receive none. */
  supportsHudGuildMessages: boolean;
  /** Owner/admin/moderator at subscribe time: also receives other guilds' rows (`gm=obs`). */
  guildObserver: boolean;
  // Keep live events out of the socket while the cursor-zero history snapshot is being built.
  // Without this barrier a live frame can arrive before older backfill rows, and the same event
  // is then replayed again by the initial-history loop (or displayed out of order by a native HUD).
  initializing: boolean;
  pendingLiveFrames: PendingLiveFrame[];
  pendingLiveBytes: number;
  subscribedAt: number;
  /** True once the client answered a ping; only such sockets are judged by missed pongs. */
  answeredPing: boolean;
  unansweredPings: number;
}

// Module-level subscriber set — cleared on disconnect.
const subscribers = new Set<SubscriberState>();
const pendingSubscriptions = new WeakSet<WebSocket>();

registerLocalPresenceSource(() => [...subscribers]
  .filter(sub => sub.ws.readyState === 1 && !sub.initializing && sub.linkedUserId)
  .map(sub => sub.linkedUserId!), 'hud');

registerRelayLiveFanout((payload) => fanoutRelayLiveChatMessage(
  payload,
  subscribers,
  (subscriber, frame, cursor) => sendSubscriberFrame(subscriber, frame, cursor),
));

/**
 * Deliver one stored PM to the sender's and recipient's PM-capable native subscribers on
 * this instance. Each viewer gets its own direction and peer name; nobody else gets a frame.
 */
async function pushHudPrivateMessageLocal(pm: HudPrivateMessage): Promise<void> {
  const targets = [...subscribers].filter(sub => sub.supportsHudPrivateMessages && sub.ws.readyState === 1
    && (sub.linkedUserId === pm.senderId || sub.linkedUserId === pm.recipientId));
  if (targets.length === 0) return;
  return runRequiredPublicationPrerequisite('relay-private-message:local-delivery', async () => {
    const [names, cosmetics] = await Promise.all([
      chatDisplayNames([pm.senderId, pm.recipientId]),
      hudCosmeticsForUsers([pm.senderId, pm.recipientId]),
    ]);
    const cursor = await nextRelaySeq();
    for (const sub of targets) {
      const viewer = sub.linkedUserId!;
      const peer = privateMessagePeer(pm, viewer);
      const event = hudPrivateMessageEvent(pm, viewer, names.get(peer) ?? 'unknown', cursor, false, cosmetics.get(peer));
      if (!sendSubscriberFrame(sub, JSON.stringify({ op: 'event', cursor, event }), cursor)) subscribers.delete(sub);
    }
  });
}

registerHudPrivateMessageDelivery((pm) => {
  pushHudPrivateMessageLocal(pm).catch(err => logger.warn({ err }, '[relayHandler] HUD private message delivery failed'));
});

/**
 * Deliver one stored guild row to the guild-capable native subscribers of its members on this
 * instance. A member who blocked the sender gets no frame, matching the website broadcast.
 */
async function pushHudGuildMessageLocal(message: HudGuildMessage, memberUserIds: string[]): Promise<void> {
  const members = new Set(memberUserIds);
  const targets = [...subscribers].filter(sub => sub.supportsHudGuildMessages && sub.ws.readyState === 1
    && sub.linkedUserId !== null && members.has(sub.linkedUserId));
  // Staff see every guild's chat, as on the overlay: non-member moderators get an observed row.
  const observers = [...subscribers].filter(sub => sub.guildObserver && sub.supportsHudGuildMessages
    && sub.ws.readyState === 1 && sub.linkedUserId !== null && !members.has(sub.linkedUserId));
  if (targets.length === 0 && observers.length === 0) return;
  return runRequiredPublicationPrerequisite('relay-guild-message:local-delivery', async () => {
    // Members first: the observer checks below never delay the guild's own frames.
    if (targets.length > 0) {
      const blockedBy = await senderBlockedBy(message.senderId, targets);
      const cursor = await nextRelaySeq();
      for (const sub of targets) {
        if (blockedBy.get(sub.linkedUserId!)) continue;
        const event = hudGuildMessageEvent(message, sub.linkedUserId!, cursor);
        if (!sendSubscriberFrame(sub, JSON.stringify({ op: 'event', cursor, event }), cursor)) subscribers.delete(sub);
      }
    }
    if (observers.length === 0) return;
    const label = await hudGuildObserverLabel(message.guildId);
    if (!label) return;
    const viewers = [...new Set(observers.map(sub => sub.linkedUserId!))];
    const skip = new Map<string, boolean>();
    await Promise.all(viewers.map(async (viewer) => {
      // A demoted moderator stops observing without reconnecting; the subscribe-time flag only
      // narrows who is checked. A failed lookup keeps the viewer observing for now.
      if (!await guildObserverStillStaff(viewer)) {
        skip.set(viewer, true);
        for (const sub of observers) if (sub.linkedUserId === viewer) sub.guildObserver = false;
        return;
      }
      const [blocked, muted] = await Promise.all([
        getBlockedIds(viewer).then(ids => ids.has(message.senderId)),
        getMutedGuildIds(viewer).then(ids => ids.has(message.guildId)),
      ]);
      skip.set(viewer, blocked || muted);
    }));
    const watching = observers.filter(sub => !skip.get(sub.linkedUserId!) && sub.ws.readyState === 1);
    if (watching.length === 0) return;
    const cursor = await nextRelaySeq();
    for (const sub of watching) {
      const event = hudGuildObserverEvent(message, label, cursor);
      if (!sendSubscriberFrame(sub, JSON.stringify({ op: 'event', cursor, event }), cursor)) subscribers.delete(sub);
    }
  });
}

async function senderBlockedBy(senderId: string, subs: SubscriberState[]): Promise<Map<string, boolean>> {
  const blockedBy = new Map<string, boolean>();
  await Promise.all([...new Set(subs.map(sub => sub.linkedUserId!))].map(async (viewer) => {
    blockedBy.set(viewer, (await getBlockedIds(viewer)).has(senderId));
  }));
  return blockedBy;
}

/** How long a moderator's staff check is reused across guild messages on this instance. */
const GUILD_OBSERVER_ROLE_TTL_MS = 30_000;
const guildObserverRoles = new Map<string, { staff: boolean; at: number }>();

/** Test hook: forget cached observer staff checks. */
export function resetGuildObserverRoles(): void {
  guildObserverRoles.clear();
}

/**
 * Whether an observing moderator is still staff. Only a definite non-staff answer returns
 * false; a lookup failure keeps the previous answer (or true), so an outage never switches
 * observing off.
 */
async function guildObserverStillStaff(userId: string, now = Date.now()): Promise<boolean> {
  const cached = guildObserverRoles.get(userId);
  if (cached && now - cached.at < GUILD_OBSERVER_ROLE_TTL_MS) return cached.staff;
  try {
    const staff = isPrivilegedRole(await readEffectiveRole(userId));
    guildObserverRoles.set(userId, { staff, at: now });
    if (guildObserverRoles.size > 1000) {
      for (const [id, entry] of guildObserverRoles) if (now - entry.at >= GUILD_OBSERVER_ROLE_TTL_MS) guildObserverRoles.delete(id);
    }
    return staff;
  } catch (err) {
    logger.warn({ err, userId }, '[relayHandler] guild observer role check failed; still observing');
    return cached?.staff ?? true;
  }
}

registerHudGuildMessageDelivery((message, memberUserIds) => {
  pushHudGuildMessageLocal(message, memberUserIds)
    .catch(err => logger.warn({ err }, '[relayHandler] HUD guild message delivery failed'));
});

/**
 * Refresh the membership marker of the given players' guild-capable subscribers on this
 * instance after a guild event (join, kick, invite, application, rename, disband, ...).
 */
async function pushHudGuildStatusLocal(userIds: string[]): Promise<void> {
  const wanted = new Set(userIds);
  const targets = [...subscribers].filter(sub => sub.supportsHudGuildMessages && sub.ws.readyState === 1
    && sub.linkedUserId !== null && wanted.has(sub.linkedUserId));
  if (targets.length === 0) return;
  return runRequiredPublicationPrerequisite('relay-guild-status:local-delivery', async () => {
    for (const viewer of new Set(targets.map(sub => sub.linkedUserId!))) {
      const status = await hudGuildStatus(viewer);
      const cursor = await nextRelaySeq();
      const event = hudGuildStateEvent(status, cursor);
      for (const sub of targets) {
        if (sub.linkedUserId !== viewer) continue;
        if (!sendSubscriberFrame(sub, JSON.stringify({ op: 'event', cursor, event }), cursor)) subscribers.delete(sub);
      }
    }
  });
}

registerHudGuildStatusDelivery(userIds => {
  pushHudGuildStatusLocal(userIds)
    .catch(err => logger.warn({ err }, '[relayHandler] HUD guild status delivery failed'));
});

/** Push one rendered guild view (one or more events) to a player's guild-capable subscribers here. */
async function pushHudGuildViewLocal(linkedUserId: string, bodies: string[]): Promise<void> {
  const targets = [...subscribers].filter(sub => sub.supportsHudGuildMessages && sub.ws.readyState === 1
    && sub.linkedUserId === linkedUserId);
  if (targets.length === 0) return;
  return runRequiredPublicationPrerequisite('relay-guild-view:local-delivery', async () => {
    for (const body of bodies) {
      const cursor = await nextRelaySeq();
      const event = { id: cursor, kind: 'chat.message', channel: 'system', messageId: `guild-view-${cursor}`,
        senderUserId: 'system', senderDisplayName: 'FCM', targetUserId: '', body, createdAt: new Date().toISOString() };
      for (const sub of targets) {
        if (!sendSubscriberFrame(sub, JSON.stringify({ op: 'event', cursor, event }), cursor)) subscribers.delete(sub);
      }
    }
  });
}

/** Render a guild view for the player and deliver it here and on the other relay instances. */
async function publishHudGuildView(linkedUserId: string, view: HudGuildView, query: string): Promise<void> {
  return runRequiredBundle('publication', 'relayHandler:916c703b2ae2', async () => {
  const bodies = hudGuildViewBodies(view, await buildHudGuildView(linkedUserId, view, query));
  await pushHudGuildViewLocal(linkedUserId, bodies);
  const redis = await runRequiredPublicationPrerequisite('relay-guild-view:publication-client', () => getRedisClient());
  await runRequiredMutation('publication', 'df9d5b178164ca72e2be86ce', { stage: 'primary-write-unconfirmed' }, () => redis.publish(RELAY_CONTROL_CHANNEL, JSON.stringify({ kind: 'hud-guild-view',
    linkedUserId, bodies, sourceInstanceId: relayInstanceId })), undefined, undefined, undefined);

  });
}

/** The membership marker and recent guild rows for one guild-capable subscriber (history rows). */
async function hudGuildBackfill(accountId: string): Promise<PendingLiveFrame[]> {
  const status = await hudGuildStatus(accountId);
  const membership = status.membership;
  const messages = membership ? await recentGuildMessagesForHud(accountId, membership.guildId) : [];
  const frames: PendingLiveFrame[] = [];
  const stateCursor = await nextRelaySeq();
  frames.push({ cursor: stateCursor,
    frame: JSON.stringify({ op: 'event', cursor: stateCursor, event: hudGuildStateEvent(status, stateCursor) }) });
  for (const message of messages) {
    const cursor = await nextRelaySeq();
    const event = hudGuildMessageEvent(message, accountId, cursor, true);
    frames.push({ cursor, frame: JSON.stringify({ op: 'event', cursor, event }) });
  }
  return frames;
}

/** Recent PMs for one capable subscriber, each with a fresh private cursor (history rows). */
async function hudPrivateMessageBackfill(accountId: string, limit = HUD_PM_BACKFILL_LIMIT): Promise<PendingLiveFrame[]> {
  const messages = await recentPrivateMessagesForHud(accountId, limit);
  if (messages.length === 0) return [];
  const peers = messages.map(pm => privateMessagePeer(pm, accountId));
  const [names, cosmetics] = await Promise.all([chatDisplayNames(peers), hudCosmeticsForUsers(peers)]);
  const frames: PendingLiveFrame[] = [];
  for (const pm of messages) {
    const cursor = await nextRelaySeq();
    const peer = privateMessagePeer(pm, accountId);
    const event = hudPrivateMessageEvent(pm, accountId, names.get(peer) ?? 'unknown', cursor, true, cosmetics.get(peer));
    frames.push({ cursor, frame: JSON.stringify({ op: 'event', cursor, event }) });
  }
  return frames;
}

function hasSubscriberSocket(ws: WebSocket): boolean {
  for (const subscriber of subscribers) {
    if (subscriber.ws === ws) return true;
  }
  return false;
}

/** Queue live frames behind subscribe-time history so the native cursor stream stays ordered. */
function sendSubscriberFrame(
  subscriber: SubscriberState,
  frame: string,
  cursor: number,
): boolean {
  if (subscriber.initializing) {
    const queued = enqueuePendingLiveFrame(
      subscriber.pendingLiveFrames,
      subscriber.pendingLiveBytes,
      { cursor, frame },
    );
    if (!queued.accepted) {
      logger.warn({
        userId: subscriber.userId,
        cursor,
        pendingFrames: subscriber.pendingLiveFrames.length,
        pendingBytes: subscriber.pendingLiveBytes,
      }, '[relayHandler] subscribe history barrier overflow; closing subscriber');
      try { subscriber.ws.close(1013, 'subscriber history backlog overflow'); } catch { /* closing */ }
      return false;
    }
    subscriber.pendingLiveBytes = queued.bytes;
    return true;
  }
  return sendRaw(subscriber.ws, frame);
}

function evictLocalRelayUser(linkedUserId: string, code: string, message: string): number {
  let evicted = 0;
  for (const sub of subscribers) {
    if (sub.linkedUserId !== linkedUserId) continue;
    send(sub.ws, errEnvelope(code, message));
    const closeReason = code === 'user_kicked'
      ? 'Kicked'
      : code === 'discord_unlinked'
        ? 'Discord unlinked'
        : 'Banned';
    try { sub.ws.close(4002, closeReason); } catch { /* closing */ }
    subscribers.delete(sub);
    evicted++;
  }
  return evicted;
}

/**
 * Evict all live chat.v1 sessions for an FCM account, including subscribers on
 * other backend instances. The local close is immediate; Redis carries the
 * same control event to the other instances.
 */
export async function evictRelayUser(
  linkedUserId: string,
  options: { code: string; message: string },
): Promise<number> {
  return runRequiredBundle('publication', 'relayHandler:4a89a803b561', async () => {
  const evicted = evictLocalRelayUser(linkedUserId, options.code, options.message);
  try {
    const redis = await runRequiredLookup('publication', 'relay-eviction:publication-client', () => getRedisClient(), 'required');
    await runRequiredMutation('publication', '2a051a268660fb1ccb4408eb', { stage: 'primary-write-unconfirmed' }, () => redis.publish(RELAY_CONTROL_CHANNEL, JSON.stringify({
      kind: 'evict', linkedUserId, code: options.code, message: options.message,
    })), undefined, undefined, undefined);
  } catch (err) {
    logger.warn({ err, linkedUserId }, '[relayHandler] cross-instance relay eviction publish failed');
  }
  return evicted;

  });
}

// A resync may arrive while a player is hopping worlds. Never replay the previous
// room: consume this marker only when the next bind confirms the current room.
const pendingServerHistoryResyncs = new Map<string, number>();

function markServerHistoryResyncPending(userId: string): void {
  const now = Date.now();
  for (const [pendingUserId, expiresAt] of pendingServerHistoryResyncs) {
    if (expiresAt <= now) pendingServerHistoryResyncs.delete(pendingUserId);
  }
  pendingServerHistoryResyncs.set(userId, now + HISTORY_RESYNC_BIND_WINDOW_MS);
}

function hasServerHistoryResyncPending(userId: string): boolean {
  const expiresAt = pendingServerHistoryResyncs.get(userId);
  if (expiresAt === undefined) return false;
  if (expiresAt <= Date.now()) {
    pendingServerHistoryResyncs.delete(userId);
    return false;
  }
  return true;
}

function consumeServerHistoryResyncPending(userId: string): boolean {
  const pending = hasServerHistoryResyncPending(userId);
  pendingServerHistoryResyncs.delete(userId);
  return pending;
}

/** Private settings replies follow the same authenticated device's subscriber across replicas. */
async function pushHudLayoutLocal(userId: string, requestId: string, layout: unknown): Promise<void> {
  return runRequiredPublicationPrerequisite('relay-hud-layout:local-delivery', () => runRequiredBundle('publication', 'relayHandler:fdcfa72319a0', async () => {
  const redis = await getRedisClient();
  const cursor = await runRequiredMutation('publication', 'd1f27c64779241210331a190', { stage: 'primary-write-unconfirmed' }, () => redis.incr('relay:seq'), undefined, undefined, undefined);
  const event = { id: cursor, kind: 'chat.message', channel: 'system', senderUserId: 'system',
    senderDisplayName: 'FCM', targetUserId: '', createdAt: new Date().toISOString(),
    body: HUD_LAYOUT_EVENT + requestId + ';' + JSON.stringify(parseHudLayout(layout)) };
  for (const sub of subscribers) {
    if (sub.userId === userId) sendSubscriberFrame(sub, JSON.stringify({ op: 'event', cursor, event }), cursor);
  }

  }));
}

async function pushNameplatePresenceLocal(userId: string, reply: NameplateReply): Promise<void> {
  return runRequiredPublicationPrerequisite('relay-nameplate:local-delivery', async () => {
  const cursor = await nextRelaySeq();
  const event = { id: cursor, kind: 'chat.message', channel: 'system', senderUserId: 'system',
    senderDisplayName: 'FCM', targetUserId: '', createdAt: new Date().toISOString(),
    body: NAMEPLATE_EVENT + JSON.stringify(reply) };
  for (const sub of subscribers) if (sub.userId === userId)
    sendSubscriberFrame(sub, JSON.stringify({ op: 'event', cursor, event }), cursor);
  });
}

async function allowNameplateRequest(userId: string): Promise<boolean> {
  try {
    const redis = await getRedisClient();
    const key = `relay:nameplate-limit:${userId}:${Math.floor(Date.now() / 10_000)}`;
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, 11);
    return count <= 4;
  } catch { return false; }
}

/** Async native send workers may discard RPC responses; deliver receipts privately. */
async function pushHudSendReceiptLocal(userId: string, accountId: string | null, response: Record<string, unknown>): Promise<void> {
  const targets = [...subscribers].filter(sub => sub.userId === userId && sub.linkedUserId === accountId);
  if (targets.length === 0) return;
  return runRequiredPublicationPrerequisite('relay-send-receipt:local-delivery', async () => {
  const cursor = await nextRelaySeq();
  const event = { id: cursor, kind: 'chat.message', channel: 'system', senderUserId: 'system',
    senderDisplayName: 'FCM', targetUserId: response.targetUserId ?? '', createdAt: new Date().toISOString(),
    body: 'FCMACK/1;' + encodeURIComponent(JSON.stringify(response)) };
  for (const sub of targets) {
    const frame = JSON.stringify({ op: 'event', cursor, event });
    sendSubscriberFrame(sub, frame, cursor);
  }
  });
}

async function publishHudSendReceipt(userId: string, accountId: string | null, response: Record<string, unknown>): Promise<void> {
  return runRequiredBundle('publication', 'relayHandler:9c4800356076', async () => {
  await pushHudSendReceiptLocal(userId, accountId, response);
  const redis = await runRequiredPublicationPrerequisite('relay-send-receipt:publication-client', () => getRedisClient());
  await runRequiredMutation('publication', 'bf598c94969f40296b647164', { stage: 'primary-write-unconfirmed' }, () => redis.publish(RELAY_CONTROL_CHANNEL, JSON.stringify({ kind: 'hud-send-receipt',
    relayUserId: userId, linkedUserId: accountId, response, sourceInstanceId: relayInstanceId })), undefined, undefined, undefined);

  });
}

// Redis pub/sub listener — initialised once per process.
let pubSubReady = false;

// ── Server-room (worldId) membership ────────────────────────────────────────────

/** Update every live subscriber for `userId` to point at `worldId` (null = left). */
function rebindLocalSubscribers(userId: string, worldId: string | null): void {
  for (const sub of subscribers) {
    if (sub.userId === userId) sub.worldId = worldId;
  }
}

/** Push a world's recent history to a user's live subscriber(s) on join. */
// Serialize recovery per identity: world binding and static recovery must not release
// each other's live-frame barriers. Entries are removed when the last task finishes.
const historyReplayTasks = new Map<string, Promise<void>>();

function replayHistoryToUser(userId: string, worldId: string | null, requestId = ''): Promise<void> {
  const previous = historyReplayTasks.get(userId) ?? Promise.resolve();
  const task = previous.catch(() => {}).then(async () => {
    const targets = [...subscribers].filter((sub) => sub.userId === userId
      && sub.ws.readyState === 1 && !sub.initializing
      && (worldId === null || sub.worldId === worldId));
    if (targets.length === 0) return; // Subscribe-time snapshot is already in progress.
    for (const sub of targets) sub.initializing = true;
    try {
      const history: Array<Record<string, unknown>> = worldId === null
        ? await fetchHistoryEvents(0, SUBSCRIBE_STATIC_HISTORY_LIMIT, SUBSCRIBE_STATIC_HISTORY_PER_CHANNEL)
        : await getServerHistory(worldId, 0, SUBSCRIBE_SERVER_HISTORY_LIMIT) as unknown as Array<Record<string, unknown>>;
      // Static recovery also restores recent PMs, but only for PM-capable widgets.
      const pmAccount = worldId === null
        ? targets.find(sub => sub.supportsHudPrivateMessages && sub.linkedUserId)?.linkedUserId ?? null
        : null;
      // A guild-capable widget also gets its guild marker and rows, with fewer PMs to fit the queue.
      const guildAccount = worldId === null
        ? targets.find(sub => sub.supportsHudGuildMessages && sub.linkedUserId === pmAccount)?.linkedUserId ?? null
        : null;
      const privateMessages = pmAccount
        ? await recentPrivateMessagesForHud(pmAccount, guildAccount ? HUD_GUILD_PM_BACKFILL_LIMIT : HUD_PM_BACKFILL_LIMIT)
        : [];
      const guildStatus = guildAccount ? await hudGuildStatus(guildAccount) : null;
      const guildMembership = guildStatus?.membership ?? null;
      const guildMessages = guildAccount && guildMembership
        ? await recentGuildMessagesForHud(guildAccount, guildMembership.guildId) : [];
      const guildRows = guildAccount ? guildMessages.length + 1 : 0;
      const pmPeers = privateMessages.map(pm => privateMessagePeer(pm, pmAccount!));
      const [pmNames, pmCosmetics] = privateMessages.length > 0
        ? await Promise.all([chatDisplayNames(pmPeers), hudCosmeticsForUsers(pmPeers)])
        : [new Map<string, string>(), new Map<string, RelayHudCosmetics>()];
      // Replay identity is distinct from persisted message identity. Reserve a contiguous
      // delivery range only after reading the snapshot; pending live frames are merged below.
      // Original messageId/createdAt and SQL/Redis history cursors remain unchanged.
      const confirmation = worldId !== null && requestId.length > 0;
      const count = history.length + privateMessages.length + guildRows + (worldId === null || confirmation ? 1 : 0);
      if (count === 0) return;
      const redis = await getRedisClient();
      const end = await runRequiredMutation('publication', '78371529b4f7cc552a93a8c4', { stage: 'primary-write-unconfirmed' }, () => redis.incrBy('relay:seq', count), undefined, undefined, undefined);
      const replay: Array<Record<string, unknown>> = history.map((event, index) => ({ ...event, id: end - count + index + 1 + (confirmation ? 1 : 0) }));
      if (confirmation) replay.unshift({
        id: end - count + 1, kind: 'chat.message', channel: 'system', messageId: uuidv4(),
        senderUserId: 'system', senderDisplayName: 'FCM', targetUserId: '',
        body: `FCMCTL/1/SERVER-READY:${requestId}|${worldId}`, createdAt: new Date().toISOString(),
      });
      // PM rows sit between the static rows and the terminal marker; they are private events.
      const pmReplay = privateMessages.map((pm, index) => hudPrivateMessageEvent(pm, pmAccount!,
        pmNames.get(pmPeers[index]) ?? 'unknown', end - guildRows - privateMessages.length + index, true,
        pmCosmetics.get(pmPeers[index])));
      const guildReplay = guildAccount
        ? [hudGuildStateEvent(guildStatus ?? { membership: null, pending: 0 }, end - guildRows),
          ...guildMessages.map((message, index) => hudGuildMessageEvent(message, guildAccount, end - guildRows + 1 + index, true))]
        : [];
      if (worldId === null) replay.push({
        id: end, kind: 'chat.message', channel: 'system', messageId: uuidv4(),
        senderUserId: 'system', senderDisplayName: 'FCM', targetUserId: '',
        body: 'FCMCTL/1/HISTORY-DONE', createdAt: new Date().toISOString(),
      });
      for (const sub of targets) {
        if (!subscribers.has(sub) || (worldId !== null && sub.worldId !== worldId)) continue;
        const ownPms = sub.supportsHudPrivateMessages && sub.linkedUserId === pmAccount ? pmReplay : [];
        const ownGuild = sub.supportsHudGuildMessages && sub.linkedUserId === guildAccount ? guildReplay : [];
        const rows = worldId === null
          ? [...replay.slice(0, -1), ...ownPms, ...ownGuild, ...replay.slice(-1)]
          : [...replay.slice(0, confirmation ? 1 : 0),
            ...serverWindowFor(replay.slice(confirmation ? 1 : 0), sub)];
        for (const event of rows) {
          const cursor = Number(event.id);
          // A PM event already carries its own private carrier; cosmetic encoding would replace it.
          const wire = isHudPrivateMessageEvent(event)
            ? event
            : relayHudEventForClient(event, sub.supportsHudCosmeticsTransport);
          if (!sendSubscriberFrame(sub, JSON.stringify({ op: 'event', cursor, event: wire }), cursor)) {
            subscribers.delete(sub);
            break;
          }
        }
      }
    } finally {
      // No awaits while releasing: a live frame cannot overtake the sorted replay.
      for (const sub of targets) {
        const pending = sub.pendingLiveFrames.splice(0).sort((a, b) => a.cursor - b.cursor);
        sub.pendingLiveBytes = 0;
        sub.initializing = false;
        if (!subscribers.has(sub)) continue;
        const delivered = new Set<number>();
        for (const item of pending) {
          if (delivered.has(item.cursor)) continue;
          if (!sendRaw(sub.ws, item.frame)) { subscribers.delete(sub); break; }
          delivered.add(item.cursor);
          sub.cursor = Math.max(sub.cursor, item.cursor);
        }
      }
    }
  });
  historyReplayTasks.set(userId, task);
  void task.finally(() => {
    if (historyReplayTasks.get(userId) === task) historyReplayTasks.delete(userId);
  }).catch(() => {});
  return task;
}

async function backfillWorldToUser(userId: string, worldId: string, requestId = ''): Promise<void> {
  await replayHistoryToUser(userId, worldId, requestId);
}

async function backfillStaticHistoryToUser(userId: string): Promise<void> {
  await replayHistoryToUser(userId, null);
}

/**
 * JOIN: the player entered `worldId`. Refresh the TTL always; on an actual world
 * CHANGE, re-bind this user's subscriber(s) (locally + across instances) and
 * backfill the new world's recent history so the SERVER tab populates on join.
 */
async function handleWorldJoin(identity: RelayToken, worldId: string, requestId = ''): Promise<void> {
  const prev = await getWorldId(identity.userId);
  const shouldBackfillResync = consumeServerHistoryResyncPending(identity.userId);
  await setWorldId(identity.userId, worldId); // refresh 60s TTL (keepalive)
  if (prev === worldId && !shouldBackfillResync && !requestId) return;
  rebindLocalSubscribers(identity.userId, worldId);
  await publishRebind(identity.userId, worldId, requestId, relayInstanceId);
  await backfillWorldToUser(identity.userId, worldId, requestId);
}

registerNativeRoomHooks({ hasResync: hasServerHistoryResyncPending,
  consumeResync: consumeServerHistoryResyncPending,
  clearResync: userId => { pendingServerHistoryResyncs.delete(userId); },
  rebind: rebindLocalSubscribers, backfill: backfillWorldToUser });

async function ensurePubSub(): Promise<void> {
  if (pubSubReady) return;
  pubSubReady = true; // set before await to prevent double-init races

  try {
    const sub = await getSubscriberClient();
    await sub.subscribe(REDIS_BROADCAST_CHANNEL, (message: string) => {
      let parsed: Record<string, unknown>;
      try {
        const value: unknown = JSON.parse(message);
        if (value === null || typeof value !== 'object' || Array.isArray(value)) return;
        parsed = value as Record<string, unknown>;
      } catch { return; }

      // The direct local path already delivered this event. Without this guard,
      // the same Redis publish would produce a second HUD event on this process.
      if (parsed.instanceId === INSTANCE_ID) return;

      // The WS handler's broadcast() publishes a wrapped envelope on this same
      // Redis channel: { instanceId, payload: { type:'chat:message', payload:{…} } }.
      // Unwrap one level when the envelope shape is present; tolerate an already
      // unwrapped { type, payload } too (defensive).
      const envelope = (parsed.instanceId !== undefined && parsed.payload !== undefined)
        ? (parsed.payload as Record<string, unknown>)
        : parsed;

      // Forward ordinary chat messages and scheduled-event lifecycle edits. Other
      // websocket edits are dashboard-only and must not enter the native HUD feed.
      const isScheduledEventEdit = envelope.type === 'chat:edit'
        && (envelope.payload as Record<string, unknown> | undefined)?.metadata
        && ((envelope.payload as Record<string, unknown>).metadata as Record<string, unknown>).type === 'scheduled_event';
      // A PM stored on another instance reaches this instance's capable HUD subscribers only.
      if (envelope.type === 'pm:message') {
        const pm = readHudPrivateMessage(envelope.payload);
        if (pm) pushHudPrivateMessageLocal(pm).catch(err =>
          logger.warn({ err }, '[relayHandler] remote HUD private message delivery failed'));
        return;
      }
      // A guild row stored on another instance: { scope:'guild', memberUserIds, payload:{ chat:message } }.
      // Guild payloads carry no relaySeq, so the channel fan-out below would ignore them anyway.
      if (parsed.scope === 'guild') {
        const guildMessage = envelope.type === 'chat:message' ? readHudGuildMessage(envelope.payload) : null;
        const memberUserIds = Array.isArray(parsed.memberUserIds)
          ? parsed.memberUserIds.filter((id): id is string => typeof id === 'string') : [];
        if (guildMessage) pushHudGuildMessageLocal(guildMessage, memberUserIds).catch(err =>
          logger.warn({ err }, '[relayHandler] remote HUD guild message delivery failed'));
        return;
      }
      // A guild event raised on another instance ({ scope:'users', userIds, payload:{ type:'guild:*' } })
      // refreshes the affected players' HUD guild marker here. Other user-scoped payloads stay dashboard-only.
      if (parsed.scope === 'users') {
        if (typeof envelope.type === 'string' && envelope.type.startsWith('guild:') && Array.isArray(parsed.userIds)) {
          const userIds = parsed.userIds.filter((id): id is string => typeof id === 'string').slice(0, 500);
          if (userIds.length > 0) pushHudGuildStatusLocal(userIds).catch(err =>
            logger.warn({ err }, '[relayHandler] remote HUD guild status delivery failed'));
        }
        return;
      }
      if (envelope.type !== 'chat:message' && !isScheduledEventEdit) return;
      fanoutRelayLiveChatMessage(envelope, subscribers,
        (subscriber, frame, cursor) => sendSubscriberFrame(subscriber, frame, cursor));
    });

    await sub.subscribe(RELAY_CONTROL_CHANNEL, (message: string) => {
      let parsed: Record<string, unknown>;
      try { parsed = JSON.parse(message); } catch { return; }
      if (parsed.sourceInstanceId !== undefined
        && (typeof parsed.sourceInstanceId !== 'string' || !UUID_RE.test(parsed.sourceInstanceId))) return;
      if (parsed.sourceInstanceId === relayInstanceId) return;

      if (parsed.kind === 'link-required'
        && typeof parsed.relayUserId === 'string' && /^user_[0-9a-f]{32}$/i.test(parsed.relayUserId)
        && typeof parsed.code === 'string' && /^[0-9A-Z]{8}$/.test(parsed.code)) {
        pushRecoveredLinkNoticeLocal(parsed.relayUserId, parsed.code).catch(() =>
          logger.warn('[relayHandler] remote link notice recovery failed'));
        return;
      }

      if (parsed.kind === 'hud-send-receipt' && typeof parsed.relayUserId === 'string'
        && /^user_[0-9a-f]{32}$/i.test(parsed.relayUserId)
        && (typeof parsed.linkedUserId === 'string' || parsed.linkedUserId === null)
        && parsed.response && typeof parsed.response === 'object' && !Array.isArray(parsed.response)) {
        pushHudSendReceiptLocal(parsed.relayUserId, parsed.linkedUserId, parsed.response as Record<string, unknown>)
          .catch(err => logger.warn({ err }, '[relayHandler] HUD receipt delivery failed'));
        return;
      }

      if (parsed.kind === 'hud-guild-view' && typeof parsed.linkedUserId === 'string'
        && parsed.linkedUserId.length > 0 && parsed.linkedUserId.length <= 64
        && Array.isArray(parsed.bodies) && parsed.bodies.length <= HUD_GUILD_VIEW_MAX_EVENTS
        && parsed.bodies.every(b => typeof b === 'string' && b.startsWith(HUD_GUILD_VIEW_EVENT)
          && b.length <= 2048)) {
        pushHudGuildViewLocal(parsed.linkedUserId, parsed.bodies as string[]).catch(err =>
          logger.warn({ err }, '[relayHandler] remote HUD guild view delivery failed'));
        return;
      }

      if (parsed.kind === 'hud-layout' && typeof parsed.relayUserId === 'string'
        && /^user_[0-9a-f]{32}$/i.test(parsed.relayUserId)
        && typeof parsed.requestId === 'string' && /^[a-z0-9-]{1,64}$/.test(parsed.requestId)) {
        pushHudLayoutLocal(parsed.relayUserId, parsed.requestId, parsed.layout).catch(err =>
          logger.warn({ err }, '[relayHandler] HUD layout delivery failed'));
        return;
      }

      if (parsed.kind === 'nameplate-presence' && typeof parsed.relayUserId === 'string'
        && /^user_[0-9a-f]{32}$/i.test(parsed.relayUserId) && parsed.reply && typeof parsed.reply === 'object'
        && Buffer.byteLength(JSON.stringify(parsed.reply), 'utf8') <= 8192) {
        const reply = parseNameplateReply(parsed.reply);
        if (!reply) return;
        pushNameplatePresenceLocal(parsed.relayUserId, reply)
          .catch(() => logger.warn('[relayHandler] nameplate presence delivery unavailable'));
        return;
      }

      if (parsed.kind === 'evict' && typeof parsed.linkedUserId === 'string') {
        evictLocalRelayUser(
          parsed.linkedUserId,
          typeof parsed.code === 'string' ? parsed.code : 'user_banned',
          typeof parsed.message === 'string' ? parsed.message : 'This account is banned',
        );
        return;
      }

      // Link redemption can happen on a different backend replica than the
      // long-lived HUD subscriber. Recreate the same system event locally;
      // never republish control messages received from Redis.
      if (parsed.kind === 'link-complete'
        && typeof parsed.relayUserId === 'string'
        && /^user_[0-9a-f]{32}$/i.test(parsed.relayUserId)) {
        pushLinkCompleteLocal(parsed.relayUserId).catch((err) =>
          logger.warn({ err, relayUserId: parsed.relayUserId }, '[relayHandler] remote link completion delivery failed'),
        );
      }
    });

    // Server-room events: worldId-scoped chat + membership rebinds.
    await sub.subscribe(SERVER_EVENTS_CHANNEL, async (message: string) => {
      let parsed: Record<string, unknown>;
      try { parsed = JSON.parse(message); } catch { return; }

      if (parsed.kind === 'rebind') {
        if (parsed.sourceInstanceId === relayInstanceId) return;
        const userId = typeof parsed.userId === 'string' ? parsed.userId : null;
        const worldId = typeof parsed.worldId === 'string' ? parsed.worldId : null;
        if (userId) {
          try {
            // Delayed cross-replica announcements must not re-enable an old room.
            if (await getWorldId(userId) !== worldId) return;
            const requestId = typeof parsed.requestId === 'string' && /^[a-z0-9-]{1,64}$/.test(parsed.requestId) ? parsed.requestId : '';
            const roster = requestId ? await readRoster(userId) : null;
            if (roster && roster.requestId !== requestId) return;
            const shouldBackfillResync = consumeServerHistoryResyncPending(userId);
            rebindLocalSubscribers(userId, worldId);
            if ((shouldBackfillResync || requestId) && worldId) {
              await backfillWorldToUser(userId, worldId, requestId);
            }
          } catch (err) {
            // node-redis does not await subscriber callbacks. A failed roster
            // read must fail closed, not reject out of this async listener.
            logger.warn({ err }, '[relayHandler] remote room rebind verification failed');
          }
        }
        return;
      }

      if (parsed.kind === 'history-resync') {
        const userId = typeof parsed.userId === 'string' ? parsed.userId : null;
        if (!userId) return;
        if (parsed.sourceInstanceId === relayInstanceId) return;
        markServerHistoryResyncPending(userId);
        try {
          await backfillStaticHistoryToUser(userId);
        } catch (err) {
          logger.warn({ err, userId }, '[relayHandler] static history backfill on resync failed');
        }
        return;
      }

      if (parsed.kind === 'msg') {
        const worldId = typeof parsed.worldId === 'string' ? parsed.worldId : null;
        const cursor  = typeof parsed.cursor === 'number' ? parsed.cursor : null;
        if (!worldId || cursor === null) return;
        for (const sub of subscribers) {
          if (sub.worldId !== worldId) continue; // world-scoped: only same-world subscribers
          if (sub.cursor >= cursor) continue;    // already seen
          const rawEvent = parsed.event as Record<string, unknown>;
          const event = relayHudEventForClient(rawEvent, sub.supportsHudCosmeticsTransport);
          const frame = JSON.stringify({ op: 'event', cursor, event });
          if (sendSubscriberFrame(sub, frame, cursor)) {
            sub.cursor = cursor;
          } else {
            subscribers.delete(sub);
          }
        }
        return;
      }
    });
  } catch (err) {
    pubSubReady = false;
    logger.error({ err }, '[relayHandler] Redis pub/sub subscription failed');
  }
}

// ── Op handlers ───────────────────────────────────────────────────────────────

async function handleRegister(ws: WebSocket, frame: Record<string, unknown>, ip: string): Promise<void> {
  const displayName = readWireDisplayName(frame.displayName).trim();
  // Record the widget build so any future wire-format addition can be gated on it.
  // Old builds send nothing, which reads as "assume the oldest client" — see
  // clientCapability.ts for why that matters when the .ba2 is a manual file copy.
  rememberClientVersion(ws, frame.clientVersion);
  if (!displayName) {
    send(ws, errEnvelope('invalid_request', 'displayName is required'));
    return;
  }

  if (!(await checkRegisterRateLimit(ip))) {
    logger.warn({ ip }, '[relayHandler] registration rate limit exceeded');
    send(ws, errEnvelope('rate_limited', 'Too many registrations; try again shortly'));
    return;
  }

  const { userId, token, role } = await mintToken(displayName);
  await rememberTokenClientVersionDurable(token, frame.clientVersion);
  send(ws, {
    success:     true,
    // userId is already in "user_"+hex format from mintToken — pass through directly.
    userId,
    displayName,
    token,
    role,
    // New registrations are always limited — state='limited' until link flow completes.
    state:       'limited',
  });

  // Push a SYSTEM NOTICE with the link code so the SWF can surface it in-game
  // immediately after register. Non-blocking — failure is logged but doesn't fail
  // the register response (which is already sent above).
  pushLinkNotice(ws, userId).catch((err) =>
    logger.warn({ err, userId }, '[relayHandler] pushLinkNotice failed on register'),
  );
}

async function handleHello(ws: WebSocket, frame: Record<string, unknown>): Promise<void> {
  rememberClientVersion(ws, frame.clientVersion);
  const rawToken = typeof frame.token === 'string' ? frame.token : null;
  if (!rawToken) {
    send(ws, errEnvelope('auth_token_invalid', 'token is required'));
    return;
  }

  const identity = await verifyToken(rawToken);
  if (!identity) {
    send(ws, errEnvelope('auth_token_invalid', 'Token not found or invalid'));
    return;
  }
  await rememberTokenClientVersionDurable(rawToken, frame.clientVersion);

  // Check the linked FCM account. identity.userId is a relay TEXT id; account
  // moderation state lives on linkedUserId.
  if (identity.linkedUserId && await rejectBlockedAccount(ws, identity.linkedUserId)) return;

  // A linked token's name is the server-held identity. Never let a client-side INI
  // override rewrite the linked account or the relay token; the HUD cannot prove that
  // an arbitrary displayName came from Fallout 76. Limited tokens may still refresh their
  // temporary name until the authenticated web link establishes the durable identity.
  const requestedName = readWireDisplayName(frame.displayName).trim();
  const newName = identity.isLinked ? '' : requestedName;
  if (newName && newName !== identity.fo76Name) await updateDisplayName(identity.userId, newName);
  const effectiveName = identity.isLinked ? identity.fo76Name : (newName || identity.fo76Name);

  const state = identity.isLinked ? 'authenticated' : 'limited';

  send(ws, {
    success:     true,
    // identity.userId is relay TEXT ("user_"+hex) — pass through directly.
    userId:      identity.userId,
    displayName: effectiveName,
    role:        identity.role,
    state,
  });

  // If still limited: push a fresh SYSTEM NOTICE with a (refreshed) link code
  // so the SWF always surfaces the correct code on reconnect.
  if (!identity.isLinked) {
    pushLinkNotice(ws, identity.userId).catch((err) =>
      logger.warn({ err, userId: identity.userId }, '[relayHandler] pushLinkNotice failed on hello'),
    );
  }
}

/**
 * getAuthState — reflects the current link state for the SWF to gate its input.
 *
 * Response shape:
 *   { success: true, userId, state: 'authenticated'|'limited', permissions: { canReport, canSend, canKickUser, ... } }
 *
 * userId is always populated so the widget can correlate its authenticated relay session.
 * state='authenticated' only when linked_user_id is set; otherwise 'limited'.
 * permissions.canSend reflects isLinked (same gate as handleSend).
 * permissions.canReport reflects the same linked-account gate as handleReport.
 * Staff-only moderation permissions reflect the currently verified Discord role.
 */
async function handleGetAuthState(ws: WebSocket, frame: Record<string, unknown>): Promise<void> {
  const rawToken = typeof frame.token === 'string' ? frame.token : null;
  if (!rawToken) {
    send(ws, errEnvelope('auth_token_invalid', 'token is required'));
    return;
  }

  const identity = await verifyToken(rawToken);
  if (!identity) {
    send(ws, errEnvelope('auth_token_invalid', 'Token not found or invalid'));
    return;
  }

  if (identity.linkedUserId && await rejectBlockedAccount(ws, identity.linkedUserId)) return;
  const role = identity.linkedUserId ? await getEffectiveRole(identity.linkedUserId) : 'user';
  const privileged = isPrivilegedRole(role);
  const state = identity.isLinked ? 'authenticated' : 'limited';

  send(ws, {
    success: true,
    // identity.userId is relay TEXT ("user_"+hex) — pass through directly.
    userId:  identity.userId,
    // Chat events identify persisted authors by the linked FCM account UUID.
    // This authenticated-session alias lets HUD clients reconcile their optimistic
    // row without confusing the two identity namespaces.
    linkedUserId: identity.linkedUserId,
    state,
    permissions: {
      canSend:   identity.isLinked,
      canSaveHudLayout: identity.isLinked,
      canRetryHudSend: identity.isLinked,
      canSendRoomDiagnostics: identity.isLinked,
      canReport: identity.isLinked,
      canDeleteMessage: identity.isLinked && privileged,
      canKickUser:      identity.isLinked && privileged,
      canMuteUser:      identity.isLinked && privileged,
      canUnmuteUser:    identity.isLinked && privileged,
      canBanUser:       identity.isLinked && privileged,
      canUnbanUser:     identity.isLinked && privileged,
      canSetSlowMode:   false,
    },
    role,
    roles: [role],
  });
}

async function handleSend(ws: WebSocket, frame: Record<string, unknown>): Promise<void> {
  return runRequiredBundle('publication', 'relayHandler:a47870bbea37', async () => {
  const rawToken = typeof frame.token === 'string' ? frame.token : null;
  if (!rawToken) {
    send(ws, errEnvelope('auth_token_invalid', 'token is required'));
    return;
  }

  const identity = await verifyToken(rawToken);
  if (!identity) {
    send(ws, errEnvelope('auth_token_invalid', 'Token not found or invalid'));
    return;
  }

  // ZFE mangles mod-supplied string values on the way out (see wireSanitize.ts). Detect that
  // on the CHANNEL, where a repair is positively verifiable against the known slug set, and
  // only then repair this frame's body. A body must never be de-interleaved on its own
  // evidence: a legitimate `au0000bu0000c` matches the pattern and would be rewritten.
  const channelRepair = repairChannel(frame.channel, (s) => ALL_SLUGS.includes(s));
  const slug = channelRepair.slug;
  const body = repairBody(frame.body, channelRepair.mangled);
  const sessionTarget = typeof frame.targetUserId === 'string' ? repairBody(frame.targetUserId, channelRepair.mangled) : '';
  const outbox = parseHudSendCarrier(sessionTarget);
  const deliver = async (response: Record<string, unknown>): Promise<void> => {
    const result = outbox ? hudSendResponse(response, outbox.id) : response;
    send(ws, result);
    if (outbox) {
      try { await publishHudSendReceipt(identity.userId, identity.linkedUserId, result); }
      catch (err) { logger.warn({ err }, '[relayHandler] private HUD send receipt unavailable; same-ID retry can replay it'); }
    }
  };
  try {
  // Cosmetic reads are private and never grant normal chat/room permissions.
  // The bridge's limited native identity is only a delivery address; its exact
  // exported movie generation must belong to a live authenticated desktop.
  if (slug === 'server' && body.startsWith(NAMEPLATE_CONTROL)) {
    const request = parseNameplateRequest(body);
    if (!request) { await deliver(errEnvelope('invalid_request', 'Invalid nameplate request')); return; }
    if (!(await allowNameplateRequest(identity.userId))) {
      await deliver(errEnvelope('rate_limited', 'Nameplate updates are temporarily rate limited')); return;
    }
    const reply = await nameplateReply(request, identity);
    await pushNameplatePresenceLocal(identity.userId, reply);
    const publicationRedis = await runRequiredPublicationPrerequisite('relay-nameplate:publication-client', () => getRedisClient());
    await runRequiredMutation('publication', 'a6e8e70b1d0c4cd86853cfab', { relayUserId: identity.userId, stage: 'nameplate-presence-publication-unconfirmed' },
      () => publicationRedis.publish(RELAY_CONTROL_CHANNEL, JSON.stringify({ kind: 'nameplate-presence',
      relayUserId: identity.userId, reply, sourceInstanceId: relayInstanceId })));
    sendControlAck(ws);
    return;
  }
  // Auth gate: limited identities cannot send (check before any user lookup).
  // We check this BEFORE ban/mute to avoid unnecessary DB queries for limited users.
  if (!identity.isLinked) {
    // Native subscriptions outlive a HUD movie. RESYNC must be able to restore the
    // consumed sign-in notice before linking, but must NOT admit chat, room controls,
    // history from a stale room, or a caller-selected recipient. Identity is token-owned.
    if (slug === 'server' && body === HISTORY_RESYNC_SENTINEL) {
      if (!(await checkWorldControlRateLimit(identity.userId))) {
        await deliver(errEnvelope('rate_limited', 'Link recovery is temporarily rate limited'));
        return;
      }
      try {
        await recoverLinkNotice(identity.userId);
      } catch {
        logger.warn('[relayHandler] link notice recovery failed');
        await deliver(errEnvelope('link_unavailable', 'Sign-in code is temporarily unavailable'));
        return;
      }
      sendControlAck(ws);
      return;
    }
    await deliver(errEnvelope('permission_denied', `Account not linked — complete the link flow at ${LINK_URL}`));
    return;
  }

  // Check ban/mute on the linked FCM users row.
  // identity.userId is relay TEXT — ban state lives on the FCM account (linkedUserId).
  const user = await prisma.user.findUnique({
    where: { id: identity.linkedUserId! },
    select: { isBanned: true, isMuted: true, hudAutoEventsMuted: true, kickedUntil: true, discordId: true },
  });
  if (user?.isBanned) {
    await deliver(errEnvelope('user_banned', 'This account is banned'));
    return;
  }
  if (user?.kickedUntil && new Date(user.kickedUntil).getTime() > Date.now()) {
    await deliver(errEnvelope('user_kicked', 'This account is temporarily kicked'));
    return;
  }
  const sessionMatch = /^(FCMSESSION|FCMBRIDGE)\/1;([a-z0-9-]{1,64})$/.exec(sessionTarget);
  const requestId = sessionMatch?.[2] ?? '';
  const isBackgroundBridge = sessionMatch?.[1] === 'FCMBRIDGE';

  if (slug === 'server' && body.startsWith(NATIVE_BRIDGE_CONTROL)) {
    if (!nativeBridgePrototypeEnabled() || !user) {
      await deliver(errEnvelope('permission_denied', 'Native bridge prototype is disabled')); return;
    }
    if (Buffer.byteLength(body, 'utf8') > 9000 || !(await checkWorldControlRateLimit(identity.userId, 12))) {
      await deliver(errEnvelope('rate_limited', 'Native bridge prototype limit')); return;
    }
    let observation: unknown;
    try { observation = JSON.parse(body.slice(NATIVE_BRIDGE_CONTROL.length)); } catch { observation = null; }
    if (!nativeBridgePrototype.ingest(identity.linkedUserId!, identity.userId, observation)) {
      await deliver(errEnvelope('invalid_request', 'Native bridge observation rejected')); return;
    }
    sendControlAck(ws); return;
  }

  if (slug === 'server' && body.startsWith(HUD_LAYOUT_CONTROL)) {
    const control = parseHudLayoutControl(body);
    if (!control) { await deliver(errEnvelope('invalid_request', 'Invalid HUD layout')); return; }
    if (!(await checkWorldControlRateLimit(identity.userId))) {
      await deliver(errEnvelope('rate_limited', 'HUD settings are temporarily rate limited')); return;
    }
    if (control.layout) await writeHudLayout(identity.userId, control.layout);
    const layout = control.layout ?? await readHudLayout(identity.userId);
    await pushHudLayoutLocal(identity.userId, control.requestId, layout);
    const redis = await runRequiredPublicationPrerequisite('relay-hud-layout:publication-client', () => getRedisClient());
    await runRequiredMutation('publication', '6508d222a2ee4098d398f068', { stage: 'primary-write-unconfirmed' }, () => redis.publish(RELAY_CONTROL_CHANNEL, JSON.stringify({ kind: 'hud-layout',
      relayUserId: identity.userId, requestId: control.requestId, layout, sourceInstanceId: relayInstanceId })), undefined, undefined, undefined);
    sendControlAck(ws);
    return;
  }

  if (slug === 'server' && body.startsWith(HUD_OPEN_URL_CONTROL)) {
    const url = parseHudOpenUrlControl(body);
    if (!url) { await deliver(errEnvelope('invalid_request', 'Invalid browser link')); return; }
    if (!(await checkWorldControlRateLimit(identity.userId))) {
      await deliver(errEnvelope('rate_limited', 'Browser links are temporarily rate limited')); return;
    }
    // Load lazily to preserve relayHandler <-> websocket/handlers initialization order.
    const { broadcastToUsers } = require('../../websocket/handlers') as typeof import('../../websocket/handlers');
    const delivered = await broadcastToUsers({ type: 'hud:open-url', payload: { url } }, [identity.linkedUserId!]);
    if (delivered < 1) {
      await deliver(errEnvelope('desktop_unavailable', 'Open the desktop overlay to launch links'));
      return;
    }
    sendControlAck(ws);
    return;
  }

  // ── Authenticated world/roster control intercept (before ALL_SLUGS check) ──
  // Actor identity comes only from `identity`, derived from the relay token above.
  // Controls are bounded, applied to membership, and never broadcast/persisted.
  if (slug === 'server' && body.startsWith(ROOM_DIAGNOSTIC_CONTROL_PREFIX)) {
    const diagnostic = parseHudRoomDiagnostic(body);
    if (!diagnostic) {
      await deliver(errEnvelope('invalid_request', 'Invalid room diagnostic control'));
      return;
    }
    if (!(await checkRoomDiagnosticRateLimit(identity.userId))) {
      await deliver(errEnvelope('rate_limited', 'Room diagnostics are temporarily rate limited'));
      return;
    }
    await recordRoomDiagnostic(identity.userId, {
      event: 'hud_state', hudEvent: diagnostic.event, provider: diagnostic.provider,
      source: diagnostic.source, rosterCount: diagnostic.rosterCount, build: diagnostic.build,
    });
    sendControlAck(ws);
    return;
  }
  if (slug === 'server' && (body.startsWith(WORLD_ID_SENTINEL_PREFIX) || body.startsWith(LEGACY_WORLD_ID_SENTINEL_PREFIX))) {
    const worldId = parseWorldIdControl(body, identity.userId);
    if (worldId) {
      if (!(await checkWorldControlRateLimit(identity.userId))) {
        await deliver(errEnvelope('rate_limited', 'World controls are temporarily rate limited'));
        return;
      }
      await handleWorldJoin(identity, worldId, requestId);
      sendControlAck(ws);
      return;
    }
  }
  if (slug === 'server' && (body.startsWith(WORLD_LEAVE_SENTINEL_PREFIX) || body.startsWith(LEGACY_WORLD_LEAVE_SENTINEL_PREFIX))) {
    if (isWorldLeaveControl(body, identity.userId)) {
      if (!(await checkWorldControlRateLimit(identity.userId))) {
        await deliver(errEnvelope('rate_limited', 'World controls are temporarily rate limited'));
        return;
      }
      await coordinateRooms(async assertCurrent => {
        if (!isBackgroundBridge || (await readRoster(identity.userId))?.requestId === requestId) {
          await clearBridgeLease(identity.userId);
          await clearRoomMembership(identity.userId, assertCurrent);
        }
      });
      sendControlAck(ws);
      return;
    }
  }
  if (slug === 'server' && (body.startsWith(WORLD_ROSTER_SENTINEL_PREFIX) || body.startsWith(LEGACY_WORLD_ROSTER_SENTINEL_PREFIX))) {
    const roster = parseWorldRosterControl(body);
    if (roster) {
      if (!(await checkWorldControlRateLimit(identity.userId))) {
        await deliver(errEnvelope('rate_limited', 'World controls are temporarily rate limited'));
        return;
      }
      await observeNativeRoster(identity.userId, identity.fo76Name, roster.names, requestId, roster.ownAliases);
      if (isBackgroundBridge) await renewBridgeLease(identity.linkedUserId!, identity.userId, requestId);
      else await clearBridgeLease(identity.userId);
      sendControlAck(ws);
      return;
    }
    await deliver(errEnvelope(Buffer.byteLength(body, 'utf8') > MAX_ROSTER_CONTROL_BYTES
      ? 'message_too_long' : 'invalid_request', 'Invalid roster control'));
    return;
  }
  if (slug === 'server' && body === HISTORY_RESYNC_SENTINEL) {
    if (!(await checkWorldControlRateLimit(identity.userId))) {
      await deliver(errEnvelope('rate_limited', 'World controls are temporarily rate limited'));
      return;
    }
    markServerHistoryResyncPending(identity.userId);
    try {
      // Serve this process directly so recovery is not dependent on pub/sub loopback,
      // then fan out to whichever backend owns the long-lived native subscriber.
      await backfillStaticHistoryToUser(identity.userId);
      await publishHistoryResync(identity.userId, relayInstanceId);
    } catch (err) {
      logger.warn({ err, userId: identity.userId }, '[relayHandler] history resync failed');
      await deliver(errEnvelope('history_unavailable', 'Chat history is temporarily unavailable'));
      return;
    }
    sendControlAck(ws);
    return;
  }

  // Supported controls above return before reaching ordinary chat. A newer HUD
  // may send controls this relay does not implement (e.g. NAMEPLATES); never
  // publish those, malformed controls, or future protocol versions as player text.
  if (body.startsWith('FCMCTL/')) {
    await deliver(errEnvelope('invalid_request', 'Unsupported or invalid relay control'));
    return;
  }

  // A chat mute stops chat, not the guild system: `/guild` views and actions go through the
  // same guildService rules as the overlay's REST routes, which a muted player can still use.
  if (user?.isMuted && !parseHudGuildCommand(body.trim())) {
    await deliver(errEnvelope('user_muted', 'You are currently muted'));
    return;
  }

  if (!ALL_SLUGS.includes(slug)) {
    await deliver(errEnvelope('invalid_channel', `Unknown channel: ${slug}`));
    return;
  }

  if (body.length > 500) {
    await deliver(errEnvelope('message_too_long', 'Message body exceeds 500 characters'));
    return;
  }

  // Match the shipped automatic sender. Manual receipt-bearing messages and
  // manual event shortcuts go through their usual paths.
  if (slug === 'events' && sessionTarget === '' && body.startsWith(HUD_AUTO_EVENT_PREFIX)
    && (user?.hudAutoEventsMuted || await getGlobalHudAutoEventMute())) {
    await deliver(errEnvelope('hud_auto_events_muted', 'Automatic HUD event announcements are muted'));
    return;
  }

  if (sessionTarget.startsWith('FCMOUT/') && !outbox) {
    await deliver(errEnvelope('invalid_request', 'Invalid HUD send receipt')); return;
  }
  if (outbox && ((slug === 'server' && !outbox.room) || (slug !== 'server' && outbox.room))) {
    await deliver(errEnvelope('invalid_request', 'HUD send room does not match channel')); return;
  }
  const receiptRedis = outbox ? await getRedisClient() : null;
  const claim = outbox && receiptRedis ? await claimHudSend(receiptRedis,
    hudSendReceiptIdentity(identity.userId, identity.linkedUserId!, outbox, slug, body)) : null;
  if (claim?.kind === 'replay') { await deliver(claim.response); return; }
  if (claim?.kind === 'pending') {
    await deliver(errEnvelope('send_in_progress', 'Previous send is still pending; retry with the same message ID')); return;
  }
  if (claim?.kind === 'uncertain') {
    await deliver(errEnvelope('send_uncertain', 'Delivery could not be confirmed; check history before sending again')); return;
  }
  if (claim?.kind === 'conflict') {
    await deliver(errEnvelope('send_conflict', 'Message ID was already used for different content')); return;
  }
  const reply = async (response: Record<string, unknown>): Promise<void> => {
  return runRequiredBundle('session', 'relayHandler:824d9b94a9c6', async () => {
    const result = outbox ? hudSendResponse(response, outbox.id) : response;
    if (claim?.kind === 'claimed' && receiptRedis) {
      // Keep even failed receipts: an ID denotes one immutable attempt. Explicit
      // rejections are safe for a client to retry under a fresh ID if appropriate.
      const error = response.error;
      if (error && typeof error === 'object' && 'code' in error && error.code === 'rate_limited') {
        // Both rate-limit exits happen before any message is queued/published.
        await runRequiredMutation('session', 'ca4f3dd7cfa594cfedac9903', { stage: 'primary-write-unconfirmed' }, () => receiptRedis.del(claim.key), undefined, undefined, isRowCountNoChange);
      } else {
        await runRequiredMutation('session', 'a042cd1e137948b47fe7a91e', { stage: 'primary-write-unconfirmed' }, () => receiptRedis.set(claim.key, JSON.stringify({ fingerprint: claim.fingerprint, response: result }),
          { XX: true, EX: HUD_SEND_RECEIPT_SECONDS }), undefined, undefined, reply => reply === null);
      }
    }
    await deliver(response);

  });
};

  // `/guild <verb> ...` from the HUD: the guild system (directory, roster, settings and every
  // membership action) through the same guildService rules as the overlay. Views go back as
  // FCMGUILDVIEW/1 events to the player's guild-capable widgets; the outcome on g=.
  const guildCommandInput = parseHudGuildCommand(body.trim());
  if (guildCommandInput) {
    const wsHandlers = require('../../websocket/handlers') as typeof import('../../websocket/handlers');
    if (await wsHandlers.checkWsRateLimit(identity.linkedUserId!)) {
      await reply(errEnvelope('rate_limited', 'Rate limit exceeded. Slow down.', 1000));
      return;
    }
    const guildResult = await runHudGuildCommand(identity.linkedUserId!, guildCommandInput);
    for (const view of guildResult.views) {
      await publishHudGuildView(identity.linkedUserId!, view, guildResult.query)
        .catch(err => logger.warn({ err }, '[relayHandler] HUD guild view publication failed'));
    }
    // guildService.notifyUsers refreshes every affected member; this covers the actor's own
    // widgets on this instance even when an action notifies nobody (withdraw, decline).
    if (guildResult.changed) await pushHudGuildStatusLocal([identity.linkedUserId!])
      .catch(err => logger.warn({ err }, '[relayHandler] HUD guild status refresh failed'));
    // A widget older than the guild views (PM-capable 2.10.155) never shows the view it asked
    // for, so it gets a notice instead of a silent reply.
    const guildFeedback = guildResult.feedback
      || (guildResult.views.length > 0 && !await tokenSupportsHudGuildMessagesDurable(rawToken)
        ? HUD_GUILD_VIEWS_NEED_UPDATE : '');
    await reply({
      success: true,
      messageId: uuidv4(),
      targetUserId: guildFeedback ? `FCMHUD/1;g=${encodeHudCarrierText(guildFeedback, 180)}` : 'FCMHUD/1',
    });
    return;
  }

  // `/c <message>` from the HUD: guild chat through the shared command path.
  // The guild message never enters a community channel; the sender gets the
  // outcome privately on the g= feedback channel.
  if (/^\/c(?:\s|$)/i.test(body.trim())) {
    // Same per-user limit as guild:send on the website socket (sendGuildMessage leaves it to the transport).
    const wsHandlers = require('../../websocket/handlers') as typeof import('../../websocket/handlers');
    if (await wsHandlers.checkWsRateLimit(identity.linkedUserId!)) {
      await reply(errEnvelope('rate_limited', 'Rate limit exceeded. Slow down.', 1000));
      return;
    }
    const guildCommand = await tryHandleCommand(body.trim(), identity.linkedUserId!, identity.fo76Name,
      slugToChannelId(slug) ?? '', slug, null, 0, null);
    // A delivered row is its own confirmation (it arrives as a guild event), so success carries
    // no notice; only a refusal or failure is reported on g=.
    const sent = guildCommand.handled && guildCommand.actionType === 'guild';
    const guildFeedback = sent ? ''
      : guildCommand.handled && guildCommand.actionType === 'private' ? guildCommand.botMessage : 'Guild chat is unavailable.';
    await reply({
      success: true,
      messageId: sent ? guildCommand.messageId : uuidv4(),
      targetUserId: guildFeedback ? `FCMHUD/1;g=${encodeHudCarrierText(guildFeedback, 180)}` : 'FCMHUD/1',
    });
    return;
  }

  // `/w <name> <message>` and `/re <message>` from the HUD: a private message through the
  // same governed path as the overlay. It never enters a community channel, Discord or any
  // public feed; the sender gets the outcome privately on the g= feedback channel.
  const privateCommand = parseHudPrivateMessageCommand(body);
  if (privateCommand) {
    const feedback = async (text: string, messageId: string = uuidv4()): Promise<void> => {
      await reply({ success: true, messageId, targetUserId: hudPrivateMessageFeedbackTarget(text) });
    };
    if (privateCommand.kind === 'usage') { await feedback(privateCommand.feedback); return; }
    const handlers = require('../../websocket/handlers') as typeof import('../../websocket/handlers');
    if (await handlers.checkWsRateLimit(identity.linkedUserId!)) {
      await reply(errEnvelope('rate_limited', 'Rate limit exceeded. Slow down.', 1000));
      return;
    }
    let recipientId: string;
    if (privateCommand.kind === 'send') {
      const recipient = await resolvePrivateMessageRecipient(privateCommand.name);
      if (recipient.kind === 'none') { await feedback(hudPmFeedback.noMatch(privateCommand.name)); return; }
      if (recipient.kind === 'many') { await feedback(hudPmFeedback.ambiguous(privateCommand.name)); return; }
      recipientId = recipient.userId;
    } else {
      const partner = await lastPrivateMessagePartner(identity.linkedUserId!);
      if (!partner) { await feedback(hudPmFeedback.noReplyTarget); return; }
      recipientId = partner;
    }
    const result = await handlers.sendGovernedPrivateMessage(
      { id: identity.linkedUserId!, username: identity.fo76Name, discordId: user?.discordId ?? null },
      recipientId, privateCommand.content);
    // The sent PM arrives as its own "To <name>" row, so success carries no notice.
    if (result.ok) await reply({ success: true, messageId: result.message.id, targetUserId: 'FCMHUD/1' });
    else await feedback(result.error);
    return;
  }

  const giveawayCommand = hudGiveawayCommand(body);
  if (giveawayCommand) {
    if (slug === 'server') {
      await reply(errEnvelope('invalid_channel', 'Giveaways use a community channel'));
      return;
    }
    const result = await tryHandleCommand(giveawayCommand, identity.linkedUserId!, identity.fo76Name,
      slugToChannelId(slug)!, slug, null, 0, null);
    await reply({
      success: true,
      messageId: uuidv4(),
      targetUserId: `FCMHUD/1;g=${encodeHudCarrierText(hudGiveawayFeedback(result), 180)}`,
    });
    return;
  }

  // Event shortcuts use the same enabled command definitions, channel policy,
  // cooldown and template as the overlay. The resolved announcement then takes
  // the ordinary governed ingestion path into Events and its Discord mapping.
  const eventCommand = await (async () => {
    if (slug === 'server') return null;
    if (!/^[/.][a-z][a-z0-9]*(?:\s|$)/i.test(body.trim())) return null;
    return hudEventCommand(body, await getCommands());
  })();
  if (eventCommand) {
    const sourceChannelId = slugToChannelId(slug)!;
    const command = await tryHandleCommand(eventCommand, identity.linkedUserId!, identity.fo76Name,
      sourceChannelId, slug === 'global' ? 'General' : slug, null, 0,
      slug === 'global' ? '00000000-0000-0000-0000-000000000001' : null);
    if (!command.handled || command.actionType !== 'relay') {
      const feedback = command.handled && command.actionType === 'private'
        ? command.botMessage : 'Event command unavailable.';
      await reply({ success: true, messageId: uuidv4(),
        targetUserId: `FCMHUD/1;g=${encodeHudCarrierText(feedback, 180)}` });
      return;
    }
    const result = await ingestMessage({
      userId: identity.linkedUserId!, channelId: command.targetChannelId,
      rawContent: command.relayContent, source: 'relay', relaySeq: await nextRelaySeq(),
      waitForPersistence: false, displayName: identity.fo76Name,
      suppressDiscordRelay: !command.relayToDiscord,
    });
    if (!result.ok) {
      if (result.reason === 'rate-limited') {
        command.cancelCooldown?.();
        await reply(errEnvelope('rate_limited', result.retryAfterMs
          ? chatSlowmodeMessage(result.retryAfterMs) : 'Please wait before announcing another event.', result.retryAfterMs));
        return;
      }
      const feedback = result.reason === 'automod' ? 'Event announcement blocked by the chat filter.'
        : 'Event announcement could not be sent.';
      await reply({ success: true, messageId: uuidv4(),
        targetUserId: `FCMHUD/1;g=${encodeURIComponent(feedback)}` });
      return;
    }
    await reply({ success: true, messageId: result.messageId,
      targetUserId: 'FCMHUD/1;g=Event%20announced%20in%20Events.' });
    return;
  }

  // HUD-originated sends are the fast path for a supporter role change. Refresh
  // the linked account's Discord roles at most once per minute before either the
  // ephemeral server event or persisted static message is decorated. The helper
  // fails open to the last known entitlement on transient Discord failures, so
  // role verification can never make chat unavailable.
  await refreshSupporterFromHudSend({
    userId: identity.linkedUserId!,
    discordId: user?.discordId ?? null,
  });
  // The native bridge preserves targetUserId but can strip newer JSON members
  // from short-lived RPC responses. Resolve this capability once for the send
  // acknowledgement and carry the same validated projection through the known
  // field when the widget understands FCMHUD/1.
  const supportsHudCosmeticsTransport = await tokenSupportsHudCosmeticsTransportDurable(rawToken);

  // Discard targetUserId on all non-whisper sends (frame.targetUserId ignored).

  // ── 'server' = worldId-scoped ephemeral room (NOT persisted to Postgres) ──
  // Same-world players share `server:<worldId>`. Messages run through automod +
  // a flood guard, get a relaySeq cursor, and are stored in a capped Redis
  // history + fanned out only to same-world subscribers. Deliberately bypasses
  // ingestMessage/Postgres — FO76 worlds churn, so this room is ephemeral.
  if (slug === 'server') {
    const worldId = await getWorldId(identity.userId);
    if (!worldId) {
      await reply(errEnvelope('invalid_channel', 'No active server session — send worldId first'));
      return;
    }
    if ((outbox && outbox.room !== worldId) || (sessionTarget.startsWith('FCMROOM/1;') && sessionTarget.slice('FCMROOM/1;'.length) !== worldId)) {
      await reply(errEnvelope('invalid_channel', 'Server session changed; wait for a fresh room confirmation'));
      return;
    }
    let event: ServerRoomEvent;
    try {
      event = await sendServerMessage({ accountId: identity.linkedUserId!, relayUserId: identity.userId,
        displayName: identity.fo76Name }, worldId, body);
    } catch (err) {
      if (err instanceof ServerMessageError) { await reply(errEnvelope(err.code, err.message, err.retryAfterMs)); return; }
      throw err;
    }
    const hudCosmetics = relayHudCosmetics({ ...event, badges: event.supporterStar ? ['supporter'] : [] });
    // Include the resolved identity cosmetics in the send acknowledgement as well as
    // the live event. ZFE renders a local optimistic row immediately; returning the
    // authoritative marker here means that row is decorated even if the asynchronous
    // subscriber echo is delayed or consumed by a separate native queue.
    const ack = relayHudSendAck(
      { success: true, messageId: event.messageId },
      hudCosmetics,
      supportsHudCosmeticsTransport,
    );
    logHudSendAckCosmetics(ack, hudCosmetics, supportsHudCosmeticsTransport);
    await reply(ack);
    return;
  }

  // ── Static channels (global/trade/events/raids/infests) ──
  const channelId = slugToChannelId(slug);
  if (!channelId) {
    await reply(errEnvelope('invalid_channel', `Channel '${slug}' is not mapped`));
    return;
  }

  // Assign relay cursor BEFORE ingestMessage so it is threaded through
  // finalizeMessage into BOTH the single broadcast and the persisted row.
  const relaySeq = await nextRelaySeq();

  // ingestMessage attributes messages.user_id (a UUID FK -> users.id) and runs the
  // mute/automod checks against that users row. identity.userId is the relay TEXT id
  // ("user_"+hex), NOT a UUID — passing it makes prisma.user.findUnique throw P2023
  // ("invalid UUID"). Use the linked FCM account UUID (guaranteed set: the !isLinked
  // gate above already returned permission_denied for unlinked identities).
  const result = await ingestMessage({
    userId:    identity.linkedUserId!,
    channelId,
    rawContent: body,
    source:    'relay',
    relaySeq,
    // The relay acknowledges once the durable queue accepts the message; waiting
    // for a worker to finish makes the synchronous HUD send inherit queue latency.
    waitForPersistence: false,
    // Show the in-game CHARACTER name in chat (not the linked FCM account's Discord name).
    displayName: identity.fo76Name,
  });

  if (!result.ok) {
    // Map ingest failure reasons to stable client codes. IMPORTANT: automod + slash-command
    // failures get their OWN codes — they must NOT collapse into permission_denied, or the
    // in-game widget tells a LINKED user to "link your account" for a filtered/slash message.
    const code =
      result.reason === 'muted'             ? 'user_muted'        :
      result.reason === 'rate-limited'      ? 'rate_limited'      :
      result.reason === 'invalid-channel'   ? 'invalid_channel'   :
      result.reason === 'channel-not-found' ? 'invalid_channel'   :
      result.reason === 'invalid-content'   ? 'message_too_long'  :
      result.reason === 'automod'           ? 'message_blocked'   :
      result.reason === 'slash-command-dropped' ? 'slash_ignored' :
      'permission_denied';
    const msg =
      result.retryAfterMs ? chatSlowmodeMessage(result.retryAfterMs) :
      code === 'message_blocked' ? 'Message blocked by the chat filter' :
      code === 'slash_ignored'   ? 'Slash commands are not supported in-game' :
      (result.reason ?? 'Send rejected');
    await reply(errEnvelope(code, msg, result.retryAfterMs));
    return;
  }

  const senderCosmetics = await resolveHudCosmetics(identity.linkedUserId);
  // See the server-room acknowledgement above: the HUD can paint its optimistic
  // self-row from this authoritative response without waiting for pub/sub delivery.
  const ack = relayHudSendAck(
    { success: true, messageId: result.messageId },
    senderCosmetics,
    supportsHudCosmeticsTransport,
  );
  logHudSendAckCosmetics(ack, senderCosmetics, supportsHudCosmeticsTransport);
  await reply(ack);
  } catch (err) {
    logger.warn({ err }, '[relayHandler] HUD send failed; delivery may be uncertain');
    await deliver(errEnvelope('internal_error', 'Send temporarily unavailable; retry with the same message ID'));
  }

  });
}

/**
 * Submit a report for a persisted chat message. Relay identities are deliberately
 * resolved to their linked FCM user before the report is written; the message
 * itself supplies the target user so the client cannot forge either party.
 */
async function handleReport(ws: WebSocket, frame: Record<string, unknown>): Promise<void> {
  return runRequiredBundle('publication', 'relayHandler:c185a928e6eb', async () => {
  const rawToken = typeof frame.token === 'string' ? frame.token : null;
  if (!rawToken) {
    send(ws, errEnvelope('auth_token_invalid', 'token is required'));
    return;
  }

  const identity = await verifyToken(rawToken);
  if (!identity) {
    send(ws, errEnvelope('auth_token_invalid', 'Token not found or invalid'));
    return;
  }
  if (!identity.isLinked || !identity.linkedUserId) {
    send(ws, errEnvelope('permission_denied', `Account not linked — complete the link flow at ${LINK_URL}`));
    return;
  }

  if (await rejectBlockedAccount(ws, identity.linkedUserId)) return;

  const messageId = typeof frame.messageId === 'string' ? frame.messageId.trim() : '';
  if (!UUID_RE.test(messageId)) {
    send(ws, errEnvelope('invalid_request', 'messageId must be a valid message UUID'));
    return;
  }

  const reason = typeof frame.reason === 'string' ? frame.reason.trim() : '';
  if (!reason || reason.length > 500) {
    send(ws, errEnvelope('invalid_request', 'reason is required and must be 500 characters or fewer'));
    return;
  }

  if (frame.details !== undefined && frame.details !== null && typeof frame.details !== 'string') {
    send(ws, errEnvelope('invalid_request', 'details must be a string'));
    return;
  }
  const details = typeof frame.details === 'string' ? frame.details.trim() : '';
  if (details.length > 1000) {
    send(ws, errEnvelope('invalid_request', 'details must be 1000 characters or fewer'));
    return;
  }

  if (!(await checkReportRateLimit(identity.linkedUserId))) {
    send(ws, errEnvelope('rate_limited', 'Too many reports; try again later'));
    return;
  }

  let submitted: {
    report: { id: string; createdAt: Date };
    targetUserId: string;
    targetDisplayName: string | null;
  };
  try {
    submitted = await runRequiredTransaction('publication', 'fdd6de29a049a49a28bcf578', { stage: 'transaction-completion-unconfirmed' }, () => prisma.$transaction(async (tx) => {
      bindRequiredTransactionClient(tx);
      // Serialize reports for this exact reporter/message pair. This closes the
      // concurrent double-submit window without relying on a client-generated
      // idempotency key or a second report table.
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended(${`relay-report:${identity.linkedUserId}:${messageId}`}, 0))`;
      const duplicate = await tx.report.findFirst({
        where: { reporterUserId: identity.linkedUserId!, messageId },
        select: { id: true },
      });
      if (duplicate) throw new RelayReportInputError('You already reported this message');

      const rows = await tx.$queryRaw<RelayReportMessage[]>`
        SELECT m.user_id AS "targetUserId",
               COALESCE(u.fo76_account_name, u.discord_display_name, u.username) AS "targetDisplayName"
        FROM messages m
        JOIN users u ON u.id = m.user_id
        WHERE m.id = ${messageId}::uuid AND NOT m.is_deleted
        FOR SHARE
      `;
      const message = rows[0];
      if (!message) throw new RelayReportInputError('Message not found or already deleted');
      if (message.targetUserId.toLowerCase() === identity.linkedUserId!.toLowerCase()) {
        throw new RelayReportInputError('You cannot report your own message');
      }

      const report = await runRequiredMutation('publication', '05bfb908f6ee42535c7bb9fb', { stage: 'primary-write-unconfirmed' }, () => tx.report.create({
        data: {
          reporterUserId: identity.linkedUserId!,
          targetUserId: message.targetUserId,
          messageId,
          reason,
          notes: details || null,
        },
        select: { id: true, createdAt: true },
      }), isPrismaAtomicRefusal, tx, undefined);
      return { report, targetUserId: message.targetUserId, targetDisplayName: message.targetDisplayName };
    }), { confirmedRollback: error => error instanceof RelayReportInputError || isPrismaAtomicRefusal(error) });
  } catch (err) {
    if (err instanceof RelayReportInputError) {
      send(ws, errEnvelope('invalid_request', err.message));
      return;
    }
    logger.error({ err, messageId, relayUserId: identity.userId }, '[relayHandler] report persistence failed');
    send(ws, errEnvelope('internal_error', 'Unable to submit report'));
    return;
  }

  await createRequiredAudit(prisma.auditLog, {
    data: {
      actorId: identity.linkedUserId,
      action: 'submit_report',
      targetId: messageId,
      targetType: 'message',
      reason,
      metadata: {
        reportId: submitted.report.id,
        targetUserId: submitted.targetUserId,
        ...(details ? { details } : {}),
      },
    },
  }).catch((err) => logger.warn({ err, reportId: submitted.report.id }, '[relayHandler] report audit write failed'));

  if (typeof (global as any).broadcastReportAlert === 'function') {
    (global as any).broadcastReportAlert({
      id: submitted.report.id,
      createdAt: submitted.report.createdAt,
      reason,
      messageId,
      targetUserId: submitted.targetUserId,
      reporterUserId: identity.linkedUserId,
    });
  }

  // Keep Discord notification best-effort, matching the existing HTTP report path.
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { postModAlert } = require('../discordService') as {
      postModAlert?: (embed: Record<string, unknown>) => Promise<void>;
    };
    if (typeof postModAlert === 'function') {
      await postModAlert({
        title: '🚩 In-game Message Report Submitted',
        color: '#FF8C00',
        fields: [
          { name: 'Reporter', value: identity.fo76Name, inline: true },
          { name: 'Reported User', value: submitted.targetDisplayName || submitted.targetUserId, inline: true },
          { name: 'Reason', value: reason.slice(0, 1024) },
          { name: 'Message ID', value: messageId, inline: true },
          ...(details ? [{ name: 'Details', value: details.slice(0, 1024) }] : []),
        ],
        timestamp: true,
        footerText: `Report ID: ${submitted.report.id}`,
      });
    }
  } catch (err) {
    logger.warn({ err, reportId: submitted.report.id }, '[relayHandler] report Discord notification failed');
  }

  send(ws, { success: true, status: 'reported' });

  });
}

async function handlePoll(ws: WebSocket, frame: Record<string, unknown>): Promise<void> {
  const rawToken = typeof frame.token === 'string' ? frame.token : null;
  if (!rawToken) {
    send(ws, errEnvelope('auth_token_invalid', 'token is required'));
    return;
  }

  const identity = await verifyToken(rawToken);
  if (!identity) {
    send(ws, errEnvelope('auth_token_invalid', 'Token not found or invalid'));
    return;
  }

  if (identity.linkedUserId && await rejectBlockedAccount(ws, identity.linkedUserId)) return;

  const cursor = typeof frame.cursor === 'number' ? frame.cursor : 0;
  const max    = Math.max(0, Math.min(typeof frame.max === 'number' ? frame.max : 64, 100));

  // The native bridge preserves targetUserId but strips newer JSON members. Resolve
  // the negotiated capability once for this short-lived poll and carry cosmetics
  // through the known field only for the new widget.
  const supportsHudCosmeticsTransport = await tokenSupportsHudCosmeticsTransportDurable(rawToken);
  const events = (await fetchHistoryEvents(cursor, max)).map((event) =>
    relayHudEventForClient(event, supportsHudCosmeticsTransport),
  );

  // Merge in the caller's current-world server-room history (ephemeral, not in SQL).
  const worldId = await getWorldId(identity.userId);
  if (worldId) {
    const sHist = await getServerHistory(worldId, cursor, max);
    if (sHist.length > 0) {
      events.push(...sHist.map((event) =>
        relayHudEventForClient(
          event as unknown as Record<string, unknown>,
          supportsHudCosmeticsTransport,
        ),
      ));
      events.sort((a, b) => (a.id as number) - (b.id as number));
    }
  }

  // fetchHistoryEvents(cursor=0) deliberately reads a larger bounded SQL
  // window so the merge has enough candidates. The caller's requested max is
  // authoritative across both SQL and ephemeral server history.
  send(ws, { success: true, events: events.slice(0, max) });
}

const RELAY_MODERATION_ACTIONS = new Set([
  'deleteMessage', 'kickUser', 'muteUser', 'unmuteUser', 'banUser', 'unbanUser', 'setSlowMode',
]);

function boundedReason(frame: Record<string, unknown>): string {
  return typeof frame.reason === 'string' ? frame.reason.trim().slice(0, 500) : '';
}

function positiveDurationMinutes(frame: Record<string, unknown>, fallback: number): number {
  const raw = frame.durationMinutes ?? (
    typeof frame.durationHours === 'number' ? frame.durationHours * 60 : undefined
  );
  if (raw === undefined) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.min(value, 30 * 24 * 60) : 0;
}

async function handleModerationAction(ws: WebSocket, frame: Record<string, unknown>): Promise<void> {
  const rawToken = typeof frame.token === 'string' ? frame.token : null;
  if (!rawToken) {
    send(ws, errEnvelope('auth_token_invalid', 'token is required'));
    return;
  }

  const identity = await verifyToken(rawToken);
  if (!identity) {
    send(ws, errEnvelope('auth_token_invalid', 'Token not found or invalid'));
    return;
  }
  if (!identity.isLinked || !identity.linkedUserId) {
    send(ws, errEnvelope('permission_denied', `Account not linked — complete the link flow at ${LINK_URL}`));
    return;
  }
  if (await rejectBlockedAccount(ws, identity.linkedUserId)) return;

  const action = typeof frame.action === 'string' ? frame.action : '';
  if (!RELAY_MODERATION_ACTIONS.has(action)) {
    send(ws, errEnvelope('invalid_action', `Unsupported moderation action: ${action || '(missing)'}`));
    return;
  }

  const role = await getEffectiveRole(identity.linkedUserId);
  if (!isPrivilegedRole(role)) {
    send(ws, errEnvelope('permission_denied', 'Moderation actions require a linked staff account'));
    return;
  }

  // FCM has no per-channel slow-mode primitive yet. Keep this explicit so the
  // client can distinguish a known-but-unsupported feature from bad auth.
  if (action === 'setSlowMode') {
    send(ws, errEnvelope('invalid_action', 'Slow mode is not available on this relay'));
    return;
  }

  const reason = boundedReason(frame);
  if (!reason) {
    send(ws, errEnvelope('invalid_request', 'reason is required'));
    return;
  }

  const targetUserId = typeof frame.targetUserId === 'string' ? frame.targetUserId.trim() : '';
  const service = require('../moderationActionsService') as {
    kickUser: (targetId: string, actorId: string, reason: string) => Promise<unknown>;
    deleteMessageById: (messageId: string, actorId: string, reason?: string) => Promise<void>;
    muteUser: (targetId: string, actorId: string, durationMs: number, category: string, reason: string) => Promise<unknown>;
    unmuteUser: (targetId: string, actorId: string, reason: string) => Promise<void>;
    createBan: (targetId: string, actorId: string, category: string, reason: string, bannedUntil: Date | null, evidence: Array<{ type: 'text'; textContent: string }>) => Promise<unknown>;
    reverseBan: (banId: string, actorId: string, reason: string) => Promise<void>;
    REASON_CATEGORIES?: readonly string[];
  };

  try {
    if (action === 'deleteMessage') {
      const messageId = typeof frame.messageId === 'string' ? frame.messageId.trim() : '';
      if (!UUID_RE.test(messageId)) {
        send(ws, errEnvelope('invalid_request', 'messageId must be a valid message UUID'));
        return;
      }
      await service.deleteMessageById(messageId, identity.linkedUserId, reason);
    } else {
      if (!UUID_RE.test(targetUserId)) {
        send(ws, errEnvelope('invalid_request', 'targetUserId must be a valid user UUID'));
        return;
      }

      if (action === 'kickUser') {
        await service.kickUser(targetUserId, identity.linkedUserId, reason);
      } else if (action === 'muteUser') {
        const minutes = positiveDurationMinutes(frame, 10);
        if (!minutes) {
          send(ws, errEnvelope('invalid_request', 'durationMinutes must be a positive number'));
          return;
        }
        const category = typeof frame.category === 'string' ? frame.category.trim() : 'Other';
        if (service.REASON_CATEGORIES && !service.REASON_CATEGORIES.includes(category)) {
          send(ws, errEnvelope('invalid_request', 'category is invalid'));
          return;
        }
        await service.muteUser(targetUserId, identity.linkedUserId, minutes * 60_000, category, reason);
      } else if (action === 'unmuteUser') {
        await service.unmuteUser(targetUserId, identity.linkedUserId, reason);
      } else if (action === 'banUser') {
        const category = typeof frame.category === 'string' ? frame.category.trim() : 'Other';
        if (service.REASON_CATEGORIES && !service.REASON_CATEGORIES.includes(category)) {
          send(ws, errEnvelope('invalid_request', 'category is invalid'));
          return;
        }
        const minutes = positiveDurationMinutes(frame, 0);
        const bannedUntil = minutes > 0 ? new Date(Date.now() + minutes * 60_000) : null;
        await service.createBan(
          targetUserId,
          identity.linkedUserId,
          category,
          reason,
          bannedUntil,
          [{ type: 'text', textContent: `In-game moderation action: ${reason}` }],
        );
      } else if (action === 'unbanUser') {
        const activeBan = await prisma.ban.findFirst({
          where: { userId: targetUserId, reversedAt: null },
          orderBy: { createdAt: 'desc' },
          select: { id: true },
        });
        if (!activeBan) {
          send(ws, errEnvelope('invalid_request', 'No active ban found for targetUserId'));
          return;
        }
        await service.reverseBan(activeBan.id, identity.linkedUserId, reason);
      }
    }
  } catch (err: any) {
    if (err?.name === 'ProtectedTargetError') {
      send(ws, errEnvelope('permission_denied', 'Protected staff accounts must be moderated in Discord'));
      return;
    }
    if (err?.message === 'Message not found' || err?.message === 'Ban not found' || err?.message === 'Ban already reversed') {
      send(ws, errEnvelope('invalid_request', err.message));
      return;
    }
    throw err;
  }

  send(ws, { success: true, status: 'submitted', action });
}

/**
 * Recent chat history as chat.message events. cursor=0 → the initial window (latest
 * POLL_HISTORY_LIMIT, oldest-first); otherwise everything with relay_seq > cursor.
 * Shared by handlePoll and subscribe-time backfill. ZFE's pollEvents drains the native
 * queue supplied by the long-lived subscription; it does not issue a relay poll request
 * when the HUD initializes. The returned events contain the server-resolved additive
 * projection and are adapted to the native-known transport at each delivery boundary.
 */
async function fetchHistoryEvents(
  cursor: number,
  max: number,
  initialPerChannel: number = STATIC_HISTORY_PER_CHANNEL,
): Promise<Array<Record<string, unknown>>> {
  let rows: Array<{
    id: string;
    relay_seq: bigint | null;
    content: string;
    user_id: string;
    source: string;
    channel_id: string;
    username: string;
    fo76_account_name: string | null;
    created_at: Date | string | null;
  }>;

  if (cursor === 0) {
    rows = await prisma.$queryRaw`
      WITH ranked AS (
        SELECT m.id, m.relay_seq, m.content, m.user_id, m.source,
               m.channel_id, m.created_at,
               CASE WHEN m.source = 'bot' THEN '[Vault-Tec]'
                    ELSE COALESCE(u.fo76_account_name, u.discord_display_name, u.username) END AS username,
               u.fo76_account_name,
               ROW_NUMBER() OVER (
                 PARTITION BY m.channel_id
                 ORDER BY m.relay_seq DESC
               ) AS channel_rank
        FROM   messages m
        JOIN   users    u ON u.id = m.user_id
        JOIN   channels c ON c.id = m.channel_id
        WHERE  m.relay_seq IS NOT NULL
          AND  m.channel_id IN (${Prisma.join(
            STATIC_HISTORY_CHANNEL_IDS.map((channelId) => Prisma.sql`${channelId}::uuid`),
          )})
          AND  c.parent_id IS NOT NULL
          AND  NOT c.is_archived
          AND  NOT m.is_deleted
      )
      SELECT id, relay_seq, content, user_id, source, channel_id, created_at, username, fo76_account_name
      FROM ranked
      WHERE channel_rank <= ${initialPerChannel}
      ORDER BY relay_seq DESC
    `;
    rows = rows.reverse(); // oldest first
  } else {
    rows = await prisma.$queryRaw`
      SELECT m.id, m.relay_seq, m.content, m.user_id, m.source,
             m.channel_id, m.created_at,
             CASE WHEN m.source = 'bot' THEN '[Vault-Tec]'
                  ELSE COALESCE(u.fo76_account_name, u.discord_display_name, u.username) END AS username,
             u.fo76_account_name
      FROM   messages m
      JOIN   users    u ON u.id = m.user_id
      JOIN   channels c ON c.id = m.channel_id
      WHERE  m.relay_seq > ${BigInt(cursor)}
        AND  c.parent_id IS NOT NULL
        AND  NOT c.is_archived
        AND  NOT m.is_deleted
      ORDER BY m.relay_seq ASC
      LIMIT  ${max}
    `;
  }

  const events = rows.map((row) => ({
    id:                Number(row.relay_seq),
    kind:              'chat.message',
    messageId:         row.id,
    channel:           channelIdToSlug(row.channel_id) ?? row.channel_id,
    senderUserId:      row.user_id,
    senderDisplayName: row.username,
    body:              row.content,
    targetUserId:      '',
    createdAt:         row.created_at ? new Date(row.created_at).toISOString() : '',
    userId: row.user_id,
    source: row.source,
  }));

  // History stores identity, not a cosmetic snapshot. Resolve each distinct author
  // once through the same cache-backed service used by live chat, then project only
  // the validated HUD fields into the relay event.
  await attachCosmeticsToHistory(events);
  return events.map((event) => {
    const { userId: _userId, ...base } = event;
    return { ...base, ...relayHudCosmetics(event) };
  });
}

async function handleSubscribeInternal(ws: WebSocket, frame: Record<string, unknown>): Promise<void> {
  const rawToken = typeof frame.token === 'string' ? frame.token : null;
  if (!rawToken) {
    send(ws, errEnvelope('auth_token_invalid', 'token is required'));
    return;
  }

  const identity = await verifyToken(rawToken);
  if (!identity) {
    send(ws, errEnvelope('auth_token_invalid', 'Token not found or invalid'));
    return;
  }

  // Check ban/kick on the linked FCM account (if linked; subscribers can be limited).
  const banUser = identity.linkedUserId
    ? await prisma.user.findUnique({
        where: { id: identity.linkedUserId },
        select: { isBanned: true, kickedUntil: true },
      })
    : null;
  if (banUser?.isBanned) {
    send(ws, errEnvelope('user_banned', 'This account is banned'));
    return;
  }
  if (banUser?.kickedUntil && new Date(banUser.kickedUntil).getTime() > Date.now()) {
    send(ws, errEnvelope('user_kicked', 'This account is temporarily kicked'));
    return;
  }

  const supportsHudCosmeticsTransport = await tokenSupportsHudCosmeticsTransportDurable(rawToken);
  const supportsHudPrivateMessages = Boolean(identity.linkedUserId)
    && await tokenSupportsHudPrivateMessagesDurable(rawToken);
  const supportsHudGuildMessages = supportsHudPrivateMessages
    && await tokenSupportsHudGuildMessagesDurable(rawToken);
  const guildObserver = supportsHudGuildMessages && Boolean(identity.linkedUserId)
    && isPrivilegedRole(await getEffectiveRole(identity.linkedUserId!));

  const cursor = typeof frame.cursor === 'number' ? frame.cursor : 0;
  const worldId = await getWorldId(identity.userId);
  const state: SubscriberState = {
    ws,
    userId: identity.userId,
    linkedUserId: identity.linkedUserId,
    cursor,
    worldId,
    supportsHudCosmeticsTransport,
    supportsHudPrivateMessages,
    supportsHudGuildMessages,
    guildObserver,
    initializing: true,
    pendingLiveFrames: [],
    pendingLiveBytes: 0,
    subscribedAt: Date.now(),
    answeredPing: false,
    unansweredPings: 0,
  };
  if (ws.readyState !== 1) return;
  supersedeOlderSubscriptions(state);
  subscribers.add(state);
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  ws.on('pong', () => {
    state.answeredPing = true;
    state.unansweredPings = 0;
  });
  ws.once('close', (code: number) => {
    if (pingTimer) cancelProducerTimer(pingTimer);
    subscribers.delete(state);
    void flushLocalPresenceToRedis();
    // Lifetime and ping support per native subscription: evidence for liveness tuning.
    logger.info({ userId: state.userId, code, lifetimeMs: Date.now() - state.subscribedAt,
      answeredPing: state.answeredPing }, '[relayHandler] subscription closed');
  });

  // Ensure pub/sub is wired.
  await ensurePubSub();

  send(ws, {
    success:     true,
    op:          'subscribed',
    cursor,
    // identity.userId is relay TEXT ("user_"+hex) — pass through directly.
    userId:      identity.userId,
    displayName: identity.fo76Name,
    role:        identity.role,
  });

  // Backfill on THIS long-lived connection. The in-game widget consumes events from
  // ZFE's native subscriber queue, so history returned only from handlePoll cannot
  // reach the HUD on initial load. Respect the supplied cursor for non-ZFE clients
  // that resume an already-established position. Collect both sources first so the
  // initial stream is globally cursor-ordered; emitting static rows and then server
  // rows can move the cursor backwards when the two histories interleave.
  const initialHistory: Array<Record<string, unknown>> = [];
  try {
    const history = await fetchHistoryEvents(
      cursor,
      SUBSCRIBE_STATIC_HISTORY_LIMIT,
      SUBSCRIBE_STATIC_HISTORY_PER_CHANNEL,
    );
    initialHistory.push(...history);
  } catch (err) {
    logger.warn({ err, userId: identity.userId }, '[relayHandler] history backfill on subscribe failed');
  }

  // The server tab is an ephemeral room and is not represented in the SQL history
  // query above. Backfill only the subscriber's current room using the same cursor.
  if (worldId) {
    try {
      const serverHistory = await getServerHistory(worldId, cursor, SUBSCRIBE_SERVER_HISTORY_LIMIT);
      initialHistory.push(...serverWindowFor(serverHistory as unknown as Array<Record<string, unknown>>,
        { supportsHudPrivateMessages, supportsHudGuildMessages }));
    } catch (err) {
      logger.warn({ err, userId: identity.userId }, '[relayHandler] server history backfill on subscribe failed');
    }
  }

  initialHistory.sort((a, b) => Number(a.id) - Number(b.id));
  const initialCursors = new Set<number>();
  for (const ev of initialHistory) {
    const event = relayHudEventForClient(ev, supportsHudCosmeticsTransport);
    const eventCursor = Number(ev.id);
    if (!sendRaw(ws, JSON.stringify({ op: 'event', cursor: eventCursor, event }))) {
      subscribers.delete(state);
      return;
    }
    initialCursors.add(eventCursor);
    state.cursor = Math.max(state.cursor, eventCursor);
  }

  // Recent PMs follow the public snapshot for PM-capable widgets. Their fresh cursors sort
  // with any live frames queued meanwhile; the widget dedupes a repeated PM by messageId.
  let privateFrames: PendingLiveFrame[] = [];
  if (supportsHudPrivateMessages) {
    try {
      privateFrames = await hudPrivateMessageBackfill(identity.linkedUserId!,
        supportsHudGuildMessages ? HUD_GUILD_PM_BACKFILL_LIMIT : HUD_PM_BACKFILL_LIMIT);
    } catch (err) {
      logger.warn({ err, userId: identity.userId }, '[relayHandler] private message backfill on subscribe failed');
    }
  }
  // The guild membership marker and recent guild rows follow for guild-capable widgets.
  if (supportsHudGuildMessages) {
    try {
      privateFrames.push(...await hudGuildBackfill(identity.linkedUserId!));
    } catch (err) {
      logger.warn({ err, userId: identity.userId }, '[relayHandler] guild message backfill on subscribe failed');
    }
  }

  // Reserve the terminal cursor while the live-frame barrier remains closed. Any live frame
  // queued before this await completes has an earlier global relay sequence; after the await,
  // draining the queue and emitting the marker are synchronous, so the completion marker is the
  // final frame in the subscribe snapshot transaction.
  const historyDoneCursor = await nextRelaySeq();
  const historyDoneEvent = {
    id: historyDoneCursor,
    kind: 'chat.message',
    channel: 'system',
    messageId: uuidv4(),
    senderUserId: 'system',
    senderDisplayName: 'FCM',
    targetUserId: '',
    body: 'FCMCTL/1/HISTORY-DONE',
    createdAt: new Date().toISOString(),
  };

  // Live events that arrived during the database/Redis reads are sorted and replayed once,
  // skipping any cursor already included in the snapshot. The terminal marker follows them.
  const pendingLiveFrames = [...state.pendingLiveFrames.splice(0), ...privateFrames];
  state.pendingLiveBytes = 0;
  pendingLiveFrames.sort((a, b) => a.cursor - b.cursor);
  for (const pending of pendingLiveFrames) {
    if (initialCursors.has(pending.cursor)) continue;
    if (!sendRaw(ws, pending.frame)) {
      subscribers.delete(state);
      return;
    }
    initialCursors.add(pending.cursor);
    state.cursor = Math.max(state.cursor, pending.cursor);
  }
  if (!sendRaw(ws, JSON.stringify({ op: 'event', cursor: historyDoneCursor,
    event: relayHudEventForClient(historyDoneEvent, supportsHudCosmeticsTransport) }))) {
    subscribers.delete(state);
    return;
  }
  state.cursor = Math.max(state.cursor, historyDoneCursor);
  state.initializing = false;

  // If still LIMITED (not linked), push the link-code notice on THIS long-lived subscribe
  // connection. The register/hello pushes land on a transient connection the client's
  // pollEvents/liveSubscriber never reads, so the code never reached the in-game widget; the
  // widget treats the arrival of a system notice as the authoritative "not linked" signal.
  if (!identity.isLinked) {
    pushLinkNotice(ws, identity.userId).catch((err) =>
      logger.warn({ err, userId: identity.userId }, '[relayHandler] pushLinkNotice failed on subscribe'),
    );
  }

  // Keepalive: ZFE's Wine/Winsock subscribe recv times out on idle (WSAETIMEDOUT /
  // "WSA error 10060") and treats it as a disconnect, dropping the live connection into
  // a reconnect loop. Send a periodic WS ping so the client's recv always sees inbound
  // traffic before its idle timeout fires. Tunable via RELAY_PING_INTERVAL_MS
  // (default 4000ms; 0 disables).
  const pingMs = Number(process.env.RELAY_PING_INTERVAL_MS ?? 4000);
  const missedPongLimit = relayMissedPongLimit();
  let checkingAccess = false;
  if (ws.readyState !== 1 || !subscribers.has(state)) return;
  void flushLocalPresenceToRedis();
  pingTimer = pingMs > 0
    ? producerInterval('relay-access-heartbeat', () => {
        if (ws.readyState !== 1) return;       // 1 = OPEN
        if (checkingAccess) return;
        checkingAccess = true;
        const check = state.linkedUserId
          ? accountBlockReason(state.linkedUserId)
          : Promise.resolve(null);
        check.then((blocked) => {
          if (blocked) {
            evictLocalRelayUser(
              state.linkedUserId!,
              blocked,
              blocked === 'user_banned' ? 'This account is banned' : 'This account is temporarily kicked',
            );
            return;
          }
          if (ws.readyState !== 1) return;
          if (shouldReapSubscriber(state.answeredPing, state.unansweredPings, missedPongLimit)) {
            // The client stopped answering: free its per-IP slot instead of waiting for
            // the proxy chain to notice, so its reconnect is not refused.
            logger.warn({ userId: state.userId, unansweredPings: state.unansweredPings },
              '[relayHandler] reaping unresponsive subscription');
            subscribers.delete(state);
            ws.terminate();
            return;
          }
          try { ws.ping(); state.unansweredPings++; } catch { /* socket closing */ }
        }).catch((err) => logger.warn({ err, userId: state.userId }, '[relayHandler] subscriber access check failed'))
          .finally(() => { checkingAccess = false; });
      }, pingMs)
    : null;
}

/**
 * A new subscription replaces older ones of the same relay identity. The client has
 * abandoned those sockets; left open they hold per-IP slots and lock the player out.
 */
function supersedeOlderSubscriptions(current: SubscriberState): void {
  for (const old of supersededSubscriptions(current, subscribers)) {
    subscribers.delete(old);
    logger.info({ userId: old.userId, ageMs: Date.now() - old.subscribedAt, answeredPing: old.answeredPing },
      '[relayHandler] superseding older subscription for the same identity');
    try { old.ws.close(4000, 'Superseded by a newer subscription'); } catch { /* closing */ }
    // A vanished client never completes the close handshake; release the slot now.
    setTimeout(() => { if (old.ws.readyState !== 3) old.ws.terminate(); }, 1_000).unref();
  }
}

/** Serialize subscription setup so duplicate frames cannot create duplicate timers. */
async function handleSubscribe(ws: WebSocket, frame: Record<string, unknown>): Promise<void> {
  if (pendingSubscriptions.has(ws) || [...subscribers].some((sub) => sub.ws === ws)) {
    send(ws, errEnvelope('already_subscribed', 'This connection already has a subscription'));
    return;
  }
  pendingSubscriptions.add(ws);
  try {
    await handleSubscribeInternal(ws, frame);
  } catch (err) {
    for (const sub of subscribers) if (sub.ws === ws) subscribers.delete(sub);
    void flushLocalPresenceToRedis();
    throw err;
  } finally {
    pendingSubscriptions.delete(ws);
  }
}

// ── Main entry point ──────────────────────────────────────────────────────────

/**
 * Handle one WebSocket connection on the /relay path.
 * Dispatches JSON frames by op field. The connection may be short-lived (RPC)
 * or long-lived (subscribe). All errors return the stable error envelope.
 */
export function isRelayAvailable(opts: { nodeEnv: string; productionEnabled: boolean }): boolean {
  return opts.nodeEnv !== 'production' || opts.productionEnabled;
}

export function handleRelayConnection(ws: WebSocket, req: http.IncomingMessage): void {
  accountSocket(ws, runtime, 'relay');
  if (runtime.isFrozen()) { ws.close(1013, 'Server maintenance; retry shortly'); return; }
  if (!isRelayAvailable({ nodeEnv: env.NODE_ENV, productionEnabled: env.RELAY_PRODUCTION_ENABLED })) {
    logger.warn('[relayHandler] /relay connection refused: RELAY_PRODUCTION_ENABLED is false');
    ws.close(1008, 'relay not available in production');
    return;
  }

  const ip = clientIp(req);
  let receivedFirstFrame = false;
  const firstFrameTimer = setTimeout(() => {
    if (!receivedFirstFrame) {
      logger.warn({ ip }, '[relayHandler] closing idle connection before first frame');
      ws.close(1008, 'Initial relay frame required');
    }
  }, RELAY_FIRST_FRAME_TIMEOUT_MS);
  let rpcIdleCloseTimer: ReturnType<typeof setTimeout> | null = null;
  const cancelRpcIdleClose = (): void => {
    if (rpcIdleCloseTimer === null) return;
    clearTimeout(rpcIdleCloseTimer);
    rpcIdleCloseTimer = null;
  };
  const scheduleRpcIdleClose = (): void => {
    cancelRpcIdleClose();
    rpcIdleCloseTimer = setTimeout(() => {
      rpcIdleCloseTimer = null;
      if (ws.readyState === 1) {
        try { ws.close(1000, 'relay request idle'); } catch { /* already closing */ }
      }
    }, RELAY_RPC_IDLE_CLOSE_MS);
  };
  ws.once('close', () => {
    clearTimeout(firstFrameTimer);
    cancelRpcIdleClose();
  });

  ws.on('message', async (data) => {
    cancelRpcIdleClose();
    if (!receivedFirstFrame) {
      receivedFirstFrame = true;
      clearTimeout(firstFrameTimer);
    }
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(data.toString());
    } catch {
      send(ws, errEnvelope('invalid_request', 'Frame must be valid JSON'));
      scheduleRpcIdleClose();
      return;
    }

    const op = typeof frame.op === 'string' ? frame.op : '';

    try {
      switch (op) {
        case 'register':        await handleRegister(ws, frame, ip); break;
        case 'hello':           await handleHello(ws, frame); break;
        case 'getAuthState':    await handleGetAuthState(ws, frame); break;
        case 'send':            await handleSend(ws, frame); break;
        case 'poll':            await handlePoll(ws, frame); break;
        case 'subscribe':       await handleSubscribe(ws, frame); break;
        case 'report':          await handleReport(ws, frame); break;
        case 'moderationAction': await handleModerationAction(ws, frame); break;
        default:
          send(ws, errEnvelope('invalid_request', `Unknown op: ${op}`));
      }
    } catch (err) {
      logger.error({ err, op }, '[relayHandler] unhandled error in op handler');
      send(ws, errEnvelope('internal_error', 'Internal server error'));
    } finally {
      // ZFE opens a separate WebSocket for each request/response operation. Keep
      // a subscribed socket alive, but release an idle RPC socket after a short
      // grace period. The grace period preserves clients that reuse one socket
      // for sequential frames while preventing poll/send/control calls from
      // consuming the per-IP upgrade cap until the native client closes them.
      if (hasSubscriberSocket(ws)) cancelRpcIdleClose();
      else if (ws.readyState === 1) scheduleRpcIdleClose();
    }
  });

  ws.on('error', (err) => {
    logger.warn({ err }, '[relayHandler] WebSocket error');
  });
}
