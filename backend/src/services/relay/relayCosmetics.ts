/**
 * The small HUD projection understood by the in-game HUD widget.
 *
 * The web clients receive the complete cosmetics object. The HUD only needs the
 * validated name color, custom tag, guild tag/color, and immutable supporter marker, so keeping this
 * projection explicit prevents accidental exposure of unsupported effects or
 * arbitrary badge text on the Scaleform surface.
 */

import { SERVER_HISTORY_ROOM } from './serverChat';

export interface RelayHudCosmetics {
  tag?: string;
  supporterStar?: true;
  starColor?: string;
  nameColor?: string;
  linkUrl?: string;
  /** Guild tag (2-5 chars, A-Z0-9). Display-only; never identity. */
  guildTag?: string;
  /** Guild colour `#rrggbb`; present only alongside guildTag. */
  guildColor?: string;
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const GUILD_TAG = /^[A-Z0-9]{2,5}$/;
export const HUD_COSMETICS_TRANSPORT_PREFIX = 'FCMHUD/1;';

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * URL-encode text for a carrier value, clipped to `max` UTF-16 units. A clip never splits a
 * surrogate pair and lone surrogates are dropped, so encodeURIComponent cannot throw on
 * feedback that echoes player text (emoji).
 */
export function encodeHudCarrierText(value: string, max: number): string {
  let clipped = value.slice(0, max);
  if (/[\uD800-\uDBFF]$/.test(clipped)) clipped = clipped.slice(0, -1);
  return encodeURIComponent(clipped.replace(LONE_SURROGATE, ''));
}

/** Project server-resolved cosmetics into the additive chat.v1 HUD fields. */
export function relayHudCosmetics(source: Record<string, unknown>): RelayHudCosmetics {
  const result: RelayHudCosmetics = {};
  if (typeof source.nameColor === 'string' && HEX_COLOR.test(source.nameColor)) result.nameColor = source.nameColor;
  if (typeof source.tag === 'string' && source.tag.trim()) {
    result.tag = source.tag;
  }
  if (typeof source.guildTag === 'string' && GUILD_TAG.test(source.guildTag)) {
    result.guildTag = source.guildTag;
    if (typeof source.guildColor === 'string' && HEX_COLOR.test(source.guildColor)) {
      result.guildColor = source.guildColor;
    }
  }
  const metadata = source.metadata && typeof source.metadata === 'object'
    ? source.metadata as Record<string, unknown> : null;
  const entities = Array.isArray(metadata?.entities) ? metadata.entities : [];
  const linkedEntity = entities.find((value: unknown) => {
    if (!value || typeof value !== 'object') return false;
    const entity = value as Record<string, unknown>;
    return entity.type === 'channel' && typeof entity.url === 'string';
  }) as Record<string, unknown> | undefined;
  const metadataEventUrl = metadata?.type === 'scheduled_event' ? metadata.discordEventUrl : undefined;
  const linkUrl = typeof linkedEntity?.url === 'string' ? linkedEntity.url : metadataEventUrl;
  if (typeof linkUrl === 'string' && /^https?:\/\//i.test(linkUrl)
      && linkUrl.length <= 1_024) result.linkUrl = linkUrl;

  const badges = Array.isArray(source.badges) ? source.badges : [];
  const hasSupporterTier = badges.includes('supporter') || badges.includes('overseer');
  if (!hasSupporterTier) return result;

  result.supporterStar = true;
  if (typeof source.starColor === 'string' && HEX_COLOR.test(source.starColor)) {
    result.starColor = source.starColor;
  }
  return result;
}

/** Remove only the HUD cosmetic fields before serving an older widget build. */
export function withoutRelayHudCosmetics<T extends Record<string, unknown>>(event: T): T {
  const next = { ...event } as T & Partial<RelayHudCosmetics>;
  delete next.tag;
  delete next.supporterStar;
  delete next.starColor;
  delete next.nameColor;
  delete next.guildTag;
  delete next.guildColor;
  return next as T;
}

/**
 * Encode the HUD message identity and cosmetic projection in the existing, native-known targetUserId
 * member. ZFE's native chat bridge filters unknown JSON members before returning
 * an event to Scaleform, while targetUserId is already part of the chat.v1 event
 * schema and is empty for ordinary channel messages.
 *
 * This is a transport envelope only; it is never used as a real recipient. Keep
 * the additive fields on the event too so raw relay consumers retain the normal
 * JSON contract. The version-gated caller is responsible for sending this only
 * to widgets that know how to decode it.
 */
export function relayHudCosmeticTransport(
  cosmetics: RelayHudCosmetics,
  messageId?: string,
): string {
  const fields: string[] = [];
  const stableMessageId = typeof messageId === 'string' ? messageId.trim() : '';
  if (stableMessageId && stableMessageId.length <= 128) {
    fields.push(`m=${encodeURIComponent(stableMessageId)}`);
  }
  fields.push(...relayHudCosmeticFields(cosmetics));
  return fields.length > 0
    ? `${HUD_COSMETICS_TRANSPORT_PREFIX}${fields.join(';')}`
    : '';
}

/**
 * The validated cosmetic carrier fields (`n`, `s`, `c`, `gt`, `gc`, `t`, `u`) without the
 * prefix or message ID. Private guild/PM carriers append these after their own keys so the
 * HUD renders the shown name's star, colours and tags exactly like a public row. Pass
 * `includeGuild: false` where `gt` already means something else (observed guild rows) or the
 * chip is redundant (rows on the viewer's own GUILD tab).
 */
export function relayHudCosmeticFields(
  cosmetics: RelayHudCosmetics,
  options: { includeGuild?: boolean; includeLink?: boolean } = {},
): string[] {
  const { includeGuild = true, includeLink = true } = options;
  const fields: string[] = [];
  if (cosmetics.nameColor && HEX_COLOR.test(cosmetics.nameColor)) fields.push(`n=${encodeURIComponent(cosmetics.nameColor)}`);
  if (cosmetics.supporterStar) fields.push('s=1');
  if (cosmetics.starColor && HEX_COLOR.test(cosmetics.starColor)) {
    fields.push(`c=${encodeURIComponent(cosmetics.starColor)}`);
  }
  // Guild chip. `g=` is already the private command-feedback key in send ACKs, so the
  // guild uses two-letter keys that every deployed widget ignores (exact key match).
  if (includeGuild && typeof cosmetics.guildTag === 'string' && GUILD_TAG.test(cosmetics.guildTag)) {
    fields.push(`gt=${encodeURIComponent(cosmetics.guildTag)}`);
    if (cosmetics.guildColor && HEX_COLOR.test(cosmetics.guildColor)) {
      fields.push(`gc=${encodeURIComponent(cosmetics.guildColor)}`);
    }
  }
  if (typeof cosmetics.tag === 'string' && cosmetics.tag.trim()) {
    fields.push(`t=${encodeURIComponent(cosmetics.tag)}`);
  }
  if (includeLink && cosmetics.linkUrl && /^https?:\/\//i.test(cosmetics.linkUrl) && cosmetics.linkUrl.length <= 1_024) {
    fields.push(`u=${encodeURIComponent(cosmetics.linkUrl)}`);
  }
  return fields;
}

/**
 * Prepare one event for a native HUD subscriber. Older/raw clients retain the
 * additive JSON projection; the native-known transport envelope is added only
 * for a widget build that explicitly negotiated support for it. ZFE filters the
 * additive members before old widgets can see them, while raw relay consumers
 * continue to receive the established JSON contract.
 */
export function relayHudEventForClient<T extends Record<string, unknown>>(
  event: T,
  supportsCosmeticTransport: boolean,
): T {
  const cosmetics = relayHudCosmetics(event);
  // History and server-room events already contain the validated projection but
  // intentionally do not carry the full badges array. Preserve that projection
  // when adapting those events for the native transport.
  if (event.supporterStar === true) {
    cosmetics.supporterStar = true;
    if (typeof event.starColor === 'string' && HEX_COLOR.test(event.starColor)) {
      cosmetics.starColor = event.starColor;
    }
  }
  if (!supportsCosmeticTransport) return event;

  const transport = relayHudCosmeticTransport(
    cosmetics,
    typeof event.messageId === 'string' ? event.messageId : '',
  );
  // Native providers preserve targetUserId but can discard additive JSON fields.
  // Only a server history read supplies this Symbol; live/client JSON cannot.
  const historyRoom = (event as T & { [SERVER_HISTORY_ROOM]?: string })[SERVER_HISTORY_ROOM];
  const historySuffix = event.channel === 'server' && typeof historyRoom === 'string'
    && /^r:[0-9a-f-]{36}$/.test(historyRoom) ? `;h=${encodeURIComponent(historyRoom)}` : '';
  return transport
    ? ({ ...event, targetUserId: transport + historySuffix } as T)
    : event;
}

/**
 * Adapt a send acknowledgement for the native HUD bridge, including its stable
 * message ID so the widget can reconcile its optimistic local row.
 *
 * ZFE preserves the established `targetUserId` member but may discard newer
 * cosmetic members from RPC responses. Keep the additive fields for raw relay
 * clients and mirror the validated projection through the same carrier used by
 * live events when the widget negotiated support for it.
 */
export function relayHudSendAck<T extends Record<string, unknown>>(
  ack: T,
  cosmetics: RelayHudCosmetics,
  supportsCosmeticTransport: boolean,
): T {
  const next = { ...ack, ...cosmetics } as T;
  if (!supportsCosmeticTransport) return next;

  const transport = relayHudCosmeticTransport(
    cosmetics,
    typeof next.messageId === 'string' ? next.messageId : '',
  );
  return transport
    ? ({ ...next, targetUserId: transport } as T)
    : next;
}

export default {
  relayHudCosmetics,
  withoutRelayHudCosmetics,
  relayHudCosmeticTransport,
  relayHudEventForClient,
  relayHudSendAck,
};
