import { navigationSlots, nextConversation } from './channelNavigation';
import { isOlderHistoryBatch } from './historyPagination';
import { loadGuildMe, loadGuildDirectory, readPublicGuildDirectory, guildRecoveryInterval, guildDirectoryQuery } from './guilds/guildAvailability';
import {
  GUILD_MAIN_ID, guildPermissions, guildSubTabs, resolveGuildView, guildErrorMessage, resolveGuildCommand,
  resolveGuildTextCommand, findGuildByRef, slashGuildText,
  guildSendFrame, guildHistoryFrame, guildIdentityFromPayload, historyRowChannelId, historyRowSource,
  isGuildMutedForModerator, shouldShowInMainFeed, migrateLegacyPartySettings, normalizeGuildInvite,
  type GuildTabView,
} from './guilds/guildHelpers';
import type { GuildInvite, GuildRecruitment } from './guilds/guildTypes';
import { GuildChip } from './guilds/GuildChip';
import { GuildPanel, GuildMotdBanner, type GuildUi } from './guilds/GuildPanel';
import { FONT_OPTIONS, FONT_SAMPLE, normalizeFontId, resolveFontFamily, OVERLAY_SETTINGS_EVENT, type FontId } from './overlayFonts';
import { INACTIVE_BRIDGE, readBridgeState, mergeBridgeRows, clearBridgeSessionRows, bridgeReplayRowsInMainFeed, bridgeSendPayload, type BridgeState } from './bridgeFeed';
import { serverRoomLabel, readModeratorRows, mergeModeratorRows, normalizeMutedRooms, readMutedRoomPreferences, shouldMarkChannelUnread } from './serverModeration';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { messageWindowStart, previousMessagePage } from './messageRenderWindow';
import { createPortal } from 'react-dom';
// Notification ping (#437). Imported as a module asset so Vite fingerprints it
// into dist-renderer for BOTH the website and the Electron renderer builds — no
// electron-builder `files` entry needed, and no risk of the v1.3.82-style
// missing-asset failure.
import notifySoundUrl from './assets/notify.wav';
import { useOutletContext, Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../services/api';
import { accountHudMutePath, GLOBAL_HUD_MUTE_PATH } from '../../services/hudAutoEventMute';
import type { AuthUser } from '../../contexts/AuthContext';
import EmojiPicker, {
  extractEmojiTokens,
  loadRecentEmojiTokens,
  recordRecentEmoji,
  saveRecentEmojiTokens,
} from './EmojiPicker';
import GifPicker from './GifPicker';
import './nameEffects.css';
import { usePickerInsert } from './usePickerInsert';
import { useDebouncedSearch } from './useDebouncedSearch';
import { ChatEmbedCard } from './components/ChatEmbedCard';
import { MinervaCard, type MinervaMetadata } from './components/MinervaCard';
import { ChatInlineEmbed } from './components/ChatInlineEmbed';
import { scheduledEventAccent, scheduledEventActionState, scheduledEventCountdown } from './scheduledEventPresentation';
import ImageLightbox from './components/ImageLightbox';
import { OutboxQueue } from './outboxQueue';
import { supporterBadge, supporterStarColor, SUPPORTER_STAR_GLYPH } from './supporterBadge';
import { nameEffectMotion } from './nameEffectMotion';
import { observeTabLayout } from './observeTabLayout';
import { observeShellOpacity } from './observeShellOpacity';
import { observeNameMotion } from './observeNameMotion';
import { observeScrollIntent } from './observeScrollIntent';
import { defaultTabTransition, emptyTabPreferences, fallbackTab, hideTab, moveTab, orderedTabs, replacementTab, tabKey, tabPreferenceScope } from './subtabPreferences';
import { useSubtabPreferences } from './useSubtabPreferences';
import { OverlayHeaderControls } from './OverlayHeaderControls';

/**
 * Web-based chat overlay — identical to the desktop SkiaSharp overlay.
 * Same Pip-Boy two-row channel tabs, message rendering, input box.
 * Admin/mod users get inline moderation controls on each message.
 *
 * PARITY RULE: This component MUST stay visually identical to
 * ChatOverlay/ChatOverlayWindow.cs (see AGENTS.md).
 */

// ── Built-in theme definitions (mirrors ChatTheme.cs BuiltIn) ─────────────────

interface WebTheme {
  id: string;
  displayName: string;
  backgroundColor: string;
  chromeColor: string;
  primaryColor: string;
  secondaryColor: string;
  textColor: string;
  activeTabTextColor: string;
  activeTabGradientTop: string | null;
  activeTabGradientBottom: string | null;
  inputTextColor: string;
  inputBgColor: string;
  bgAlpha: number;
  chromeAlpha: number;
  inputAlpha: number;
  fontFamily: string;
  filledActiveTab: boolean;
  glowEnabled: boolean;
  scanlinesEnabled: boolean;
  // Per-theme font-size multiplier (default 1). The monospace themes (Courier
  // New) render noticeably larger/wider than the default Segoe UI theme at the
  // same px, so they use a slightly smaller scale + tighter letter-spacing.
  fontScale?: number;
  // Per-theme letter-spacing for tab labels (default '0.04em'); tightened on the
  // wider monospace themes.
  tabLetterSpacing?: string;
}

const THEMES: WebTheme[] = [
  {
    id: 'fo76-wasteland',
    displayName: 'Fallout 76',
    backgroundColor: '#0A0907',
    chromeColor: '#0C0A08',
    // Sampled directly from the in-game header text (#F5CB5B) so tab + username
    // text matches Fallout 76's gold exactly at any background opacity.
    primaryColor: '#F5CB5B',
    secondaryColor: '#C9A84E',
    // Warm off-white, pushed a bit brighter than the game's avg (#E1DDCB) toward
    // its highlight (#FFFFCB) so chat copy stays legible over bright game scenes.
    textColor: '#FAF4DA',
    activeTabTextColor: '#120D00',
    activeTabGradientTop: '#F5CB5B',
    activeTabGradientBottom: '#6A4808',
    inputTextColor: '#F3ECCF',
    inputBgColor: '#0A0907',
    bgAlpha: 0.941,
    chromeAlpha: 0.980,
    inputAlpha: 0.941,
    fontFamily: 'Segoe UI, system-ui, sans-serif',
    filledActiveTab: true,
    glowEnabled: false,
    scanlinesEnabled: false,
  },
  {
    id: 'vault-tec-green',
    displayName: 'Vault-Tec Green',
    backgroundColor: '#0A0F0A',
    chromeColor: '#0A0F0A',
    primaryColor: '#18FF62',
    secondaryColor: '#0EA843',
    textColor: '#18FF62',
    activeTabTextColor: '#001A08',
    activeTabGradientTop: null,
    activeTabGradientBottom: null,
    inputTextColor: '#18FF62',
    inputBgColor: '#0C120C',
    bgAlpha: 0.314,
    chromeAlpha: 0.502,
    inputAlpha: 0.533,
    fontFamily: '"Courier New", Courier, monospace',
    filledActiveTab: false,
    glowEnabled: true,
    scanlinesEnabled: true,
  },
  {
    id: 'amber',
    displayName: 'Amber',
    backgroundColor: '#0F0A00',
    chromeColor: '#0F0A00',
    primaryColor: '#FFB000',
    secondaryColor: '#B07000',
    textColor: '#FFB000',
    activeTabTextColor: '#1A0800',
    activeTabGradientTop: null,
    activeTabGradientBottom: null,
    inputTextColor: '#FFB000',
    inputBgColor: '#120C00',
    bgAlpha: 0.314,
    chromeAlpha: 0.502,
    inputAlpha: 0.533,
    fontFamily: '"Courier New", Courier, monospace',
    filledActiveTab: false,
    glowEnabled: true,
    scanlinesEnabled: true,
  },
  {
    id: 'white',
    displayName: 'White',
    backgroundColor: '#0A0A0A',
    chromeColor: '#0A0A0A',
    primaryColor: '#F0F0F0',
    secondaryColor: '#A0A0A0',
    textColor: '#F0F0F0',
    activeTabTextColor: '#111111',
    activeTabGradientTop: null,
    activeTabGradientBottom: null,
    inputTextColor: '#F0F0F0',
    inputBgColor: '#0C0C0C',
    bgAlpha: 0.314,
    chromeAlpha: 0.502,
    inputAlpha: 0.533,
    fontFamily: '"Courier New", Courier, monospace',
    filledActiveTab: false,
    glowEnabled: false,
    scanlinesEnabled: false,
  },
];

export function findTheme(id: string): WebTheme {
  return THEMES.find(t => t.id === id) ?? THEMES[0];
}

/**
 * WebSocket reconnect backoff: full-jitter exponential backoff capped at 16s.
 * `rand` is an injectable [0,1) RNG (defaults to Math.random) so it can be
 * stubbed in tests. Delay = rand() × min(16000, 1000 × 2^attempt) ms.
 */
export function backoffDelay(attempt: number, rand: () => number = Math.random): number {
  return rand() * Math.min(16000, 1000 * 2 ** attempt);
}

/**
 * Returns the delay (ms) for the next ticket-fetch retry attempt.
 * Auth failures (consecutiveAuthFailures ≥ 3) must be handled by the caller
 * before calling this function (they should stop retrying and surface a
 * terminal state instead of scheduling another retry).
 *
 * Non-auth failures (network / 5xx) use the same full-jitter exponential
 * backoff as the WS close path.
 */
export function nextTicketRetryDelay(
  attempt: number,
  rand: () => number = Math.random,
): number {
  return backoffDelay(attempt, rand);
}

/**
 * Returns true when the consecutive-auth-failure count has crossed the
 * threshold at which the ticket-fetch retry loop should stop and the UI
 * should surface an "authentication expired" terminal state instead.
 */
export function isAuthTerminal(consecutiveAuthFailures: number): boolean {
  return consecutiveAuthFailures >= 3;
}

/**
 * Decide which channel IDs to request `chat:history` for on a WS (re)connect.
 *
 * Two jobs:
 *  1. First-load: any known channel not yet in `alreadyLoaded` needs its history.
 *     (When the channel list isn't known yet, fall back to the active channel.)
 *  2. Blank-after-show guard: ALWAYS include the currently-active channel, even
 *     when it's already loaded. A flapping socket (the in-game reconnect storm)
 *     can have its onopen history burst cut off by the server closing the socket
 *     before the response arrives, leaving the visible pane blank until a stray
 *     live frame lands. Re-requesting the one active channel refills it; if its
 *     messages are already present the response is identical (no visible flash).
 *
 * Returns a de-duplicated list. The active channel, when present, is requested
 * exactly once regardless of which rule(s) selected it.
 */
export function reconnectHistoryChannelIds(opts: {
  activeChannelId: string | null;
  alreadyLoaded: Set<string>;
  knownChannelIds: string[];
}): string[] {
  const { activeChannelId, alreadyLoaded, knownChannelIds } = opts;
  const out = new Set<string>();
  if (knownChannelIds.length > 0) {
    for (const id of knownChannelIds) {
      if (!alreadyLoaded.has(id)) out.add(id);
    }
  } else if (activeChannelId && !alreadyLoaded.has(activeChannelId)) {
    out.add(activeChannelId);
  }
  // Blank-after-show guard: the visible channel is always refreshed.
  if (activeChannelId) out.add(activeChannelId);
  return [...out];
}

/**
 * Merge an incoming chat:history batch into the existing message list.
 * CRITICAL: returns the SAME `prev` array reference when nothing is new, so the
 * [messages] effects (re-render + scrollToBottom) don't fire. The blank-after-show
 * guard re-requests the active channel on every WS reconnect; after auto-hide drops
 * the socket, refocus reconnects and that re-request previously returned a NEW
 * same-content array, re-rendering the whole feed + yanking scroll = the visible
 * "flash/reload" on refocus. De-dupes by id, sorts ascending by timestamp, caps.
 */
export function mergeHistoryMessages<T extends { id: string; timestamp?: string }>(
  prev: T[],
  incoming: T[],
  cap: number,
): T[] {
  const seen = new Set(prev.map(m => m.id));
  const fresh = incoming.filter(m => {
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });
  if (fresh.length === 0) return prev; // no-op: same ref → no re-render / scroll-jump
  const merged = [...prev, ...fresh];
  merged.sort((a, b) => {
    const at = a.timestamp || '', bt = b.timestamp || '';
    return at < bt ? -1 : at > bt ? 1 : 0;
  });
  return merged.slice(-cap);
}

type MessageCosmetics = {
  nameColor?: string | null;
  effectId?: string | null;
  tag?: string | null;
  badges?: string[];
  starColor?: string | null;
  // Guild identity from the same name-decoration pipeline. The server omits
  // both fields for users without a tagged guild, so absence means "no guild".
  guildTag?: string | null;
  guildColor?: string | null;
};

const COSMETIC_FIELDS = ['nameColor', 'effectId', 'tag', 'badges', 'starColor', 'guildTag', 'guildColor'] as const;

/** Return a projection only when the server explicitly supplied cosmetic fields. */
export function cosmeticsFromMessage(payload: Record<string, any>): MessageCosmetics | null {
  if (!COSMETIC_FIELDS.some(field => Object.prototype.hasOwnProperty.call(payload, field))) return null;
  return {
    nameColor: payload.nameColor ?? null,
    effectId: payload.effectId ?? null,
    tag: payload.tag ?? null,
    badges: Array.isArray(payload.badges) ? payload.badges : [],
    starColor: payload.starColor ?? null,
    ...guildIdentityFromPayload(payload),
  };
}

/** Apply a server-resolved appearance without changing message identity/content. */
export function withMessageCosmetics<T extends MessageCosmetics>(message: T, cosmetics: MessageCosmetics): T {
  return { ...message, ...cosmetics };
}

/**
 * The active main tab's "cutout" divider span, in LAYOUT px (offsetLeft/offsetWidth)
 * — NOT getBoundingClientRect, which on Electron 39 (Chromium 138) returns
 * zoom-SCALED px under the shell's CSS `zoom`, over-scaling the cutout (left segment
 * bleeds into the tab, right segment gaps). offsetLeft/offsetWidth match the
 * absolutely-positioned divider's CSS px regardless of zoom.
 */
export function computeMainTabCutout(offsetLeft: number, offsetWidth: number): { left: number; right: number } {
  return { left: Math.max(0, offsetLeft), right: Math.max(0, offsetLeft + offsetWidth) };
}

/**
 * Px from the bottom of the message list within which we treat the user as
 * "pinned to the latest message" and keep auto-scrolling on new appends. Beyond
 * it, the user has deliberately scrolled up to read history and must not be
 * yanked back down.
 */
export const STICK_TO_BOTTOM_THRESHOLD = 80;

/**
 * Looser bottom threshold for the typing-indicator re-pin. The indicator is a
 * small (~16px) sibling whose appearance/disappearance resizes the message
 * area, so a more generous band keeps the newest message visible without
 * yanking a user who has genuinely scrolled up to read history.
 */
export const TYPING_INDICATOR_STICK_THRESHOLD = 120;

/**
 * Whether a scroll position counts as "at the bottom" (stuck to the latest msg).
 *
 * This MUST be sampled from a real scroll event (the user's actual position),
 * NOT recomputed right after a tall message is appended: once a tall card is in
 * the DOM, `scrollHeight` has already grown while `scrollTop` hasn't moved, so
 * `scrollHeight - scrollTop - clientHeight` ≈ the card's height and a
 * post-append reading wrongly looks like "scrolled up". See #313 — the old
 * auto-scroll guard made exactly that mistake and never scrolled to `/camp`
 * and `/nukecodes` cards.
 */
export function isNearBottom(
  scrollHeight: number,
  scrollTop: number,
  clientHeight: number,
  threshold: number = STICK_TO_BOTTOM_THRESHOLD,
): boolean {
  return scrollHeight - scrollTop - clientHeight <= threshold;
}

/**
 * Whether becoming-visible must force a WS reconnect. onVisibility(true) fires on
 * hidden->visible, so overlayVisible was false. Only kick when the gate WON'T
 * already re-run the WS effect: the game was running (gate = overlayVisible ||
 * wsGameActive was already true, so a mid-backoff socket needs the manual kick).
 * When the game is NOT running the gate flips true on this visibility and re-runs
 * the effect itself — kicking too would double-fire it (the double-teardown).
 */
export function shouldForceReconnectOnVisible(opts: {
  isVisible: boolean;
  connected: boolean;
  wsGameActive: boolean;
  connectionInFlight?: boolean;
}): boolean {
  return opts.isVisible && !opts.connected && !opts.connectionInFlight && opts.wsGameActive;
}

/**
 * Raw "should the authed WebSocket be open?" decision, derived from mode +
 * visibility + game state. Extracted as a pure function so the gating policy is
 * unit-testable against the real code (not a re-implemented copy).
 *
 * - `isPublicMode` is a hard lockdown: public mode never opens the authed WS,
 *   regardless of visibility or game state. Folding it in here also means a
 *   session expiry (user -> null flips isPublicMode true) immediately feeds
 *   through the gate and tears the socket down rather than leaving it open until
 *   an unrelated change re-runs the effect.
 * - Web (no overlay shell) always connects when not public.
 * - In the overlay shell, connect when the overlay is visible OR the game is
 *   running (so chat history is warm the instant the overlay shows).
 */
export function deriveWsShouldConnect(opts: {
  isPublicMode: boolean;
  overlayShell: boolean;
  overlayVisible: boolean;
  wsGameActive: boolean;
}): boolean {
  return !opts.isPublicMode && (!opts.overlayShell || opts.overlayVisible || opts.wsGameActive);
}

/**
 * Hysteresis gate hook: returns a smoothed version of `wsShouldConnect` that
 * connects immediately (true propagates synchronously) but delays disconnecting
 * by `gracePeriodMs`. If the input flips false→true within the grace window the
 * timer is cancelled and the gate never becomes false, preventing the
 * double-teardown race caused by rapid visibility / game-gate flaps.
 *
 * @param wsShouldConnect raw combined gate boolean
 * @param gracePeriodMs   ms to wait before propagating false (default 500 prod / 200 dev)
 */
export function useWsGate(
  wsShouldConnect: boolean,
  gracePeriodMs = import.meta.env.DEV ? 200 : 500,
): boolean {
  const [gate, setGate] = useState(wsShouldConnect);
  const latestRef = useRef(wsShouldConnect);
  useEffect(() => {
    latestRef.current = wsShouldConnect;
    if (wsShouldConnect) {
      setGate(true);
    } else {
      const t = setTimeout(() => {
        if (!latestRef.current) setGate(false);
      }, gracePeriodMs);
      return () => clearTimeout(t);
    }
  }, [wsShouldConnect, gracePeriodMs]);
  return gate;
}

// ── Desktop-overlay shell parity (Electron prototype only) ─────────────────────
// The cross-platform Electron shell sets window.__FCM_OVERLAY_SHELL__ (with IPC
// callbacks) before this component mounts. When present, the header renders the
// WinForms-style "FALLOUT 76" title + refresh/minimize/close icon buttons and a
// bordered active main-tab, matching the desktop overlay + marketing screenshots.
// On the website this global is never set, so nothing below changes its look.
interface OverlayShell {
  title: string;
  onRefresh?: () => void;
  onMinimize?: () => void;
  onClose?: () => void;
  // When provided, the header gear opens the shell's full (desktop-parity)
  // settings panel instead of the component's built-in (subset) modal.
  onSettings?: () => void;
  // Absolute HTTP base of the relay (set by the Electron shell). Avatars are
  // same-origin paths on the backend, but the overlay renderer is served from a
  // different origin and <img> bypasses the fetch proxy, so avatar paths are
  // resolved against this base. Undefined on the website (same origin → as-is).
  relayBase?: string;
}
export function getOverlayShell(): OverlayShell | null {
  try { return (window as unknown as { __FCM_OVERLAY_SHELL__?: OverlayShell }).__FCM_OVERLAY_SHELL__ ?? null; }
  catch { return null; }
}

/**
 * Is this relay host the PRODUCTION host? The overlay footer shows a "[DEV]"
 * indicator whenever the build is pointed at any NON-prod relay
 * (dev.falloutchatmod.com, a staging host, localhost, …) so a focus-tester can
 * tell at a glance they're not on prod. Pure — unit-tested. Port is ignored;
 * matching is case-insensitive.
 */
export function isProdRelayHost(host: string | null | undefined): boolean {
  if (!host) return false;
  const h = host.toLowerCase().replace(/:\d+$/, '');
  return h === 'falloutchatmod.com' || h === 'www.falloutchatmod.com';
}

/**
 * Is `candidate` a STRICTLY newer version than `current`?
 *
 * Mirrors the shell's `cmpVersions` guard (cross-platform-overlay/overlay-core.js):
 * the backend broadcasts `app:update-available` to EVERY client whenever it has a
 * latest version cached — it does NOT compare against the client's installed
 * build — so the update dot must do the comparison itself. We can't import the
 * shell's `cmpVersions` here (it's a CommonJS module in a different package, outside
 * the Vite build root), so this is a minimal, intentionally identical re-implementation.
 *
 * Uses locale-aware numeric compare so '1.3.10' > '1.3.9' (not string-ordered).
 * A pre-release suffix sorts AFTER the bare release (e.g. '1.3.91-dev' > '1.3.91'),
 * which matches the shell: a dev/QA build of a release must NOT light the dot for
 * that same release. Malformed / non-string inputs are treated as '0.0.0', so they
 * never appear newer than a real version.
 */
export function isVersionNewer(candidate: string | null | undefined, current: string | null | undefined): boolean {
  const normalize = (v: string | null | undefined) => (typeof v === 'string' && v.trim() ? v.trim() : '0.0.0');
  return normalize(candidate).localeCompare(normalize(current), undefined, { numeric: true, sensitivity: 'base' }) > 0;
}

/**
 * Resolve a backend avatar path to a loadable URL.
 *
 * Backend sends `avatarUrl` as a RELATIVE same-origin path ("/avatars/<id>")
 * or null. On the website the renderer shares the backend origin, so the path
 * loads as-is. In the Electron overlay the renderer is served from the app/Vite
 * origin and <img src> does NOT route through the bridge fetch-proxy, so a bare
 * "/avatars/<id>" would hit the wrong origin (and 404). There we prefix it with
 * the relay HTTP base from the shell. Returns null when there's no avatar (the
 * caller renders its letter/default fallback).
 */
export function resolveAvatarUrl(avatarUrl: string | null | undefined): string | null {
  if (!avatarUrl) return null;
  // Already absolute (e.g. legacy Discord CDN URL) — use directly.
  if (/^https?:\/\//i.test(avatarUrl)) return avatarUrl;
  const shell = getOverlayShell();
  const relayBase = shell?.relayBase;
  if (shell && relayBase) {
    // Join without doubling the slash.
    return `${relayBase.replace(/\/$/, '')}${avatarUrl.startsWith('/') ? '' : '/'}${avatarUrl}`;
  }
  // Website (same origin) — or shell without a resolved base yet: use as-is.
  return avatarUrl;
}

/**
 * Resolve a relative media URL (e.g. a guild emblem path) to an absolute URL.
 *
 * Uploaded images are served as relative paths from the backend. On the
 * website the renderer shares the backend origin so the path loads as-is.
 * In the Electron overlay the renderer is a different origin, so we prefix with
 * the relay HTTP base (same as avatar URLs).
 */
export function resolveMediaUrl(url: string): string {
  if (!url) return url;
  if (/^https?:\/\//i.test(url)) return url;
  const shell = getOverlayShell();
  const relayBase = shell?.relayBase;
  if (shell && relayBase) {
    return `${relayBase.replace(/\/$/, '')}${url.startsWith('/') ? '' : '/'}${url}`;
  }
  return url;
}

/**
 * Website ban form for a target. The ban flow needs evidence uploads, so it
 * stays on the website. The packaged overlay renders from a local file, where
 * a relative "/moderation/..." link resolves to file:// and opens nothing; the
 * relay HTTP base is the website origin (same as avatars and media).
 */
export function banFormUrl(userId: string, username: string): string {
  const query = new URLSearchParams({ userId, username }).toString();
  return resolveMediaUrl(`/moderation/bans/new?${query}`);
}

/** Computes the result of inserting `@displayName ` into `current` at [selStart, selEnd].
 *  Adds a space before the mention when the preceding character is not already a space.
 *  The returned string is capped at `maxLen` characters. */
export function buildMentionInsert(
  current: string,
  displayName: string,
  selStart: number,
  selEnd: number,
  maxLen = 255,
): string {
  const before = current.slice(0, selStart);
  const after = current.slice(selEnd);
  const spacer = before.length > 0 && !before.endsWith(' ') ? ' ' : '';
  return (before + spacer + `@${displayName} ` + after).slice(0, maxLen);
}

/** Escape a value for safe interpolation into a double/single-quoted HTML attribute. */
export function escapeHtmlAttr(v: string): string {
  return v
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Build the rich (HTML) representation from a plain-text string that may contain
 * `<:name:id>` / `<a:name:id>` custom-emoji tokens, for assigning to the
 * contentEditable input's innerHTML. This is the single HTML-producing sink for
 * the rich input, so all sanitization lives here:
 *  - Free text is HTML-escaped (`&`, `<`, `>`) — no user text can introduce tags.
 *  - The only raw markup emitted is the emoji `<img>`, whose attribute values are
 *    drawn from the regex capture groups (`name` = [A-Za-z0-9_]+, `id` = \d{16,22})
 *    and additionally run through `escapeHtmlAttr`, so no value can break out of
 *    the quoted attribute to inject new attributes/tags/handlers.
 * Unicode emoji glyphs are left as-is (they render natively).
 */
export function buildRichHtmlImpl(text: string): string {
  const CUSTOM_RE = /<(a?):([A-Za-z0-9_]+):(\d{16,22})>/g;
  let html = '';
  let last = 0;
  let m: RegExpExecArray | null;
  CUSTOM_RE.lastIndex = 0;
  while ((m = CUSTOM_RE.exec(text)) !== null) {
    const before = text.slice(last, m.index);
    if (before) html += before.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
    const animated = m[1] === 'a';
    const name = m[2];
    const id = m[3];
    const src = animated
      ? `https://cdn.discordapp.com/emojis/${id}.webp?animated=true`
      : `https://cdn.discordapp.com/emojis/${id}.png`;
    const token = m[0];
    html += `<img src="${escapeHtmlAttr(src)}" alt="${escapeHtmlAttr(`:${name}:`)}" title="${escapeHtmlAttr(`:${name}:`)}" data-token="${escapeHtmlAttr(token)}" style="height:20px;vertical-align:middle;margin:0 1px;display:inline">`;
    last = m.index + m[0].length;
  }
  const tail = text.slice(last);
  if (tail) html += tail.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
  return html;
}

/** Serialize rich-input DOM/fragment nodes back to the plain-text message form. */
export function serializeRichContent(input: Pick<ParentNode, 'childNodes'>): string {
  function walk(node: Node): string {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
    if (node.nodeName === 'IMG') {
      const token = (node as HTMLImageElement).dataset.token;
      return token ?? (node as HTMLImageElement).alt ?? '';
    }
    if (node.nodeName === 'BR') return '\n';
    let out = '';
    const isBlock = node.nodeName === 'DIV' || node.nodeName === 'P';
    for (const child of Array.from(node.childNodes)) out += walk(child);
    if (isBlock && (node as Element).previousSibling) out = '\n' + out;
    return out;
  }

  let out = '';
  for (const node of Array.from(input.childNodes)) out += walk(node);
  return out.replace(/\n$/, '');
}

/** Compute plain-text selection offsets for the rich composer, if selection is inside it. */
export function getRichSelectionOffsets(
  el: HTMLDivElement,
  selection: Selection | null = window.getSelection(),
): { start: number; end: number } | null {
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) return null;

  const startRange = document.createRange();
  startRange.selectNodeContents(el);
  startRange.setEnd(range.startContainer, range.startOffset);

  const endRange = document.createRange();
  endRange.selectNodeContents(el);
  endRange.setEnd(range.endContainer, range.endOffset);

  return {
    start: serializeRichContent(startRange.cloneContents()).length,
    end: serializeRichContent(endRange.cloneContents()).length,
  };
}

/** Restore the rich composer caret at a plain-text offset across text, <br>, and emoji <img> nodes. */
export function placeRichCaretAtOffset(
  el: HTMLDivElement,
  offset: number,
  selection: Selection | null = window.getSelection(),
): void {
  const targetOffset = Math.max(0, offset);
  let remaining = targetOffset;
  let placed = false;
  const range = document.createRange();

  function walk(node: Node) {
    if (placed) return;

    if (node.nodeType === Node.TEXT_NODE) {
      const len = (node as Text).length;
      if (remaining <= len) {
        range.setStart(node, remaining);
        range.collapse(true);
        placed = true;
        return;
      }
      remaining -= len;
      return;
    }

    if (node.nodeName === 'IMG') {
      const token = (node as HTMLImageElement).dataset.token ?? (node as HTMLImageElement).alt ?? '';
      const len = token.length;
      if (remaining <= len) {
        range.setStartAfter(node);
        range.collapse(true);
        placed = true;
        return;
      }
      remaining -= len;
      return;
    }

    if (node.nodeName === 'BR') {
      if (remaining <= 1) {
        range.setStartAfter(node);
        range.collapse(true);
        placed = true;
        return;
      }
      remaining -= 1;
      return;
    }

    for (const child of Array.from(node.childNodes)) walk(child);
  }

  walk(el);

  if (!placed) {
    range.selectNodeContents(el);
    range.collapse(false);
  }

  if (selection) {
    selection.removeAllRanges();
    selection.addRange(range);
  }
}

/** Insert a token into plain text, clamp to max length, and return the advanced caret offset. */
export function insertTokenIntoText(
  current: string,
  start: number,
  end: number,
  token: string,
  maxLength = 255,
): { text: string; caretOffset: number } {
  const safeStart = Math.max(0, Math.min(current.length, start));
  const safeEnd = Math.max(safeStart, Math.min(current.length, end));
  const text = (current.slice(0, safeStart) + token + current.slice(safeEnd)).slice(0, maxLength);
  return {
    text,
    caretOffset: Math.min(text.length, safeStart + token.length),
  };
}

/**
 * Resolve where the caret should land after the rich input's text is set from
 * OUTSIDE (autocomplete, emoji insert, clear-on-send). Normally we preserve the
 * previously-saved caret offset (clamped to the new length) so emoji/token
 * inserts don't yank the caret. But for command-autocomplete completions the
 * caret must collapse to the END — otherwise picking "/minerva" while the caret
 * sat at offset 4 ("/min") restores offset 4 and lands mid-command ("/min|erva").
 */
export function resolveExternalSetCaret(
  textLength: number,
  savedOffset: number,
  forceToEnd: boolean,
): number {
  if (forceToEnd) return textLength;
  return Math.min(textLength, Math.max(0, savedOffset));
}

/**
 * Round avatar: Discord image when available (resolved via resolveAvatarUrl),
 * otherwise a letter circle (first char of the name). On image load error it
 * falls back to the letter too. `size` in px; colors themed by the caller.
 */
function Avatar({
  avatarUrl, name, size, primaryColor,
}: { avatarUrl: string | null | undefined; name: string; size: number; primaryColor: string }) {
  const [failed, setFailed] = React.useState(false);
  const src = failed ? null : resolveAvatarUrl(avatarUrl);
  const letter = (name || '?').trim().charAt(0).toUpperCase() || '?';
  const common: React.CSSProperties = {
    width: size, height: size, borderRadius: '50%', flexShrink: 0,
    border: `1px solid ${hexAlpha(primaryColor, 0.3)}`,
    objectFit: 'cover', display: 'inline-block', verticalAlign: 'middle',
  };
  if (src) {
    return (
      <img
        src={src}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        style={common}
      />
    );
  }
  return (
    <span style={{
      ...common,
      background: hexAlpha(primaryColor, 0.1),
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      fontSize: `${Math.max(7, Math.round(size * 0.5))}px`, color: primaryColor, fontWeight: 'bold',
      lineHeight: 1,
    }}>{letter}</span>
  );
}

// ── Settings ──────────────────────────────────────────────────────────────────

export type TimestampFormat = '12h' | '24h';

interface WebOverlaySettings {
  alwaysShowOnlineStats?: boolean;
  showUnreadDots?: boolean;
  alwaysShowServerStats?: boolean;
  themeId: string;
  fontId?: FontId;
  windowOpacity: number;
  textOpacity: number;
  showHints: boolean;
  fontSize: number;
  // Optional per-message timestamps. Off by default. Each message carries a UTC
  // `createdAt`; the renderer formats it in THIS viewer's local time (see
  // formatMessageTimestamp), so everyone sees their own local time with no extra
  // wire data. `timestampFormat` only matters when showTimestamps is true.
  showTimestamps: boolean;
  // Viewer opt-out for OTHER users' animated supporter name effects. Nothing to do
  // with your own tier — it exists for anyone who finds motion in the feed distracting
  // without wanting system-wide reduced motion. Applied as a single root class so the
  // collapse is one CSS toggle rather than per-message JS.
  disableNameMotion?: boolean;
  timestampFormat: TimestampFormat;
  // Channel NAMES the viewer has chosen to hide (set via the overlay shell's
  // "Hidden channels" filter, mirrored here). Their messages are excluded from
  // the feed AND per-channel views. Case-insensitive match on channel name.
  channelFilters: string[];
  // Guild IDs this moderator has muted from the aggregate General/feed view.
  // This is a local view preference; the moderator's own guild chat stays available.
  // (Replaces the retired `mutedPartyIds`, dropped by loadSettings.)
  mutedGuildIds: string[];
  // Extra words that highlight a message the same way an @mention of you does
  // (issue #422). Bare words — no leading @ — matched case-insensitively on word
  // boundaries. Empty by default: @mentions of your own names always trigger
  // regardless of this list.
  notifyKeywords: string[];
  // Keep the typing indicator visible in the tab strip while the overlay is
  // idle-collapsed (#420). Electron shell only — on the website nothing
  // collapses, so this is inert there.
  showTypingWhenCollapsed: boolean;
  // Audible ping when a message triggers a notification (@mention of you or one
  // of your notify keywords) — issue #437. Off by default: audio is intrusive and
  // an unsolicited sound from a game overlay is a bad first impression.
  notifySoundEnabled: boolean;
  // 0..1. Applied to the HTMLAudioElement's volume.
  notifySoundVolume: number;
}

const DEFAULT_SETTINGS: WebOverlaySettings = {
  themeId: 'fo76-wasteland',
  windowOpacity: 0.9,
  textOpacity: 1.0,
  showHints: true,
  fontSize: 14,
  showTimestamps: false,
  disableNameMotion: false,
  timestampFormat: '12h',
  channelFilters: [],
  mutedGuildIds: [],
  notifyKeywords: [],
  showTypingWhenCollapsed: false,
  notifySoundEnabled: false,
  notifySoundVolume: 0.5,
};

const SETTINGS_KEY = 'fcm_web_overlay_settings';

export function loadSettings(): WebOverlaySettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw);
    const stored = migrateLegacyPartySettings(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {});
    return { ...DEFAULT_SETTINGS, ...stored, ...(stored.fontId === undefined ? {} : { fontId: normalizeFontId(stored.fontId) }) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s: WebOverlaySettings) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* ignore */ }
}

/**
 * Format a message's UTC timestamp in the VIEWER's local time.
 *
 * Messages carry a UTC ISO-8601 `createdAt`/`timestamp`. `Date` parses it as an
 * absolute instant and `toLocaleTimeString` (no explicit timeZone) renders it in
 * the runtime's local zone — so every viewer sees the same instant in THEIR own
 * local time, with no per-user timezone needing to be captured or broadcast.
 *
 * `format` picks 12-hour ("3:07 PM") vs 24-hour ("15:07"). `opts.timeZone` /
 * `opts.locale` exist for deterministic unit tests; production passes neither so
 * the user's local zone + locale are used. Returns '' for missing/unparseable
 * input so the caller can render nothing.
 */
// Cache Intl.DateTimeFormat instances by (format|locale|timeZone). CONSTRUCTING a
// formatter is expensive (~the whole cost of toLocaleTimeString); reusing one and
// calling .format() is cheap. Without this, formatting timestamps for ~300 rows on
// every render dominated the CPU profile (60%) and made typing/Backspace lag.
const _tsFormatterCache = new Map<string, Intl.DateTimeFormat>();
export function formatMessageTimestamp(
  value: string | number | Date | null | undefined,
  format: TimestampFormat,
  opts: { locale?: string; timeZone?: string } = {},
): string {
  if (value == null || value === '') return '';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const key = `${format}|${opts.locale ?? ''}|${opts.timeZone ?? ''}`;
  let fmt = _tsFormatterCache.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(opts.locale, {
      hour: format === '24h' ? '2-digit' : 'numeric',
      minute: '2-digit',
      hour12: format !== '24h',
      timeZone: opts.timeZone,
    });
    _tsFormatterCache.set(key, fmt);
  }
  return fmt.format(d);
}

// ── Color helpers ─────────────────────────────────────────────────────────────

export function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.substring(0, 2), 16);
  const g = parseInt(h.substring(2, 4), 16);
  const b = parseInt(h.substring(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${Math.round(alpha * 1000) / 1000})`;
}

export function hexAlpha(hex: string, alpha: number): string {
  return hexToRgba(hex, alpha);
}

// Background for popovers / dropdowns / right-click context menus. Their alpha
// is FLOORED (min 0.9) so they stay opaque enough to read even when Background
// Opacity (chromeBgAlpha) is turned way down/transparent — otherwise the menu
// text would be unreadable over the see-through chat/game behind it.
export function menuBgColor(theme: WebTheme, chromeBgAlpha: number, mult = 1.4): string {
  return hexToRgba(theme.chromeColor, Math.max(0.9, Math.min(1, theme.chromeAlpha * mult * chromeBgAlpha)));
}

/**
 * Shared card replies must be addressed to the channel that owns the clicked
 * message. In an aggregate feed, activeSubId can be the parent feed channel;
 * using it would deliver the private card outside the visible child channel.
 * Keep the fallback for older/partial message payloads.
 */
export function resolveSharedCardChannelId(messageChannelId: string | null | undefined, activeChannelId: string): string {
  const messageChannel = typeof messageChannelId === 'string' ? messageChannelId.trim() : '';
  return messageChannel || activeChannelId;
}

/**
 * openUrl — open a URL via the Electron relay bridge (if present) or window.open.
 * Centralises the openExternal / window.open pattern used throughout the component.
 */
function openUrl(url: string): void {
  // Only open http(s) URLs — parse + scheme-check so a chat-provided link can't
  // smuggle javascript:/data:/etc. into window.open / the relay openExternal
  // bridge (CodeQL-recognized unvalidated-redirection barrier).
  let safe: string;
  try {
    const u = new URL(url, window.location.origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
    safe = u.href;
  } catch { return; }
  const b = (window as any).relayBridge;
  if (b?.openExternal) { b.openExternal(safe); } else { window.open(safe, '_blank', 'noopener,noreferrer'); }
}

/**
 * SpinnerDot — tiny CSS-animated loading spinner.
 * Used in autocomplete headers while a search is in-flight.
 */
function SpinnerDot({ size = 9, color }: { size?: number; color: string }) {
  return (
    <div style={{
      width: `${size}px`, height: `${size}px`,
      border: `1.5px solid ${hexAlpha(color, 0.3)}`,
      borderTop: `1.5px solid ${color}`,
      borderRadius: '50%',
      animation: 'fcm-spin 0.8s linear infinite',
      flexShrink: 0,
    }} />
  );
}

/**
 * deriveThemeTokens — compute the shared panel/chrome token set from a theme.
 * Extracted to avoid copy-paste across WikiPanel, settings modals, and inline panels.
 */
function deriveThemeTokens(theme: WebTheme, primaryColor: string, chromeBgAlpha: number) {
  return {
    panelBg:   hexToRgba(theme.backgroundColor, Math.min(1, theme.bgAlpha * 1.4)),
    chromeBg:  hexToRgba(theme.chromeColor, Math.max(0.9, Math.min(1, theme.chromeAlpha * 1.4 * chromeBgAlpha))),
    borderCol: hexAlpha(primaryColor, 0.35),
    dimText:   hexAlpha(theme.secondaryColor, 0.85),
  };
}

// The selected main/sub tab, persisted at MODULE level so it survives a React
// remount. The Electron shell remounts ChatOverlay (key bump) whenever the
// relay identity is re-evaluated — e.g. clicking a tab focuses the window and a
// fresh relay:status arrives. Without this, every remount reset state and the
// default-selection effect snapped the user back to General. Restoring from
// these on mount keeps the user on the tab they picked. Only set in the Electron
// overlay path (the website route owns its own selection).
let lastSelectedMainId = '';
let lastSelectedSubId = '';
export function resetRememberedChatSelection() {
  lastSelectedMainId = '';
  lastSelectedSubId = '';
}

interface BlockedUser { userId: string; displayName: string; avatarUrl: string | null }

// ── Blocked-users management UI (shared) ────────────────────────────────────────
// The same search-to-add / list / unblock UI used in BOTH the website Settings
// modal (embedded) AND the standalone BlockManagerModal that the overlay's shell
// settings panel opens. Self-styled from the theme so it has no external style
// deps. Calls onBlockChange after any block/unblock so the parent overlay can
// refresh its client-side blockedIds filter.
function BlockManagerBody({ theme, onBlockChange }: { theme: WebTheme; onBlockChange?: () => void }) {
  const primary = theme.primaryColor;
  const dimText = hexAlpha(theme.secondaryColor, 0.85);
  const inputStyle: React.CSSProperties = {
    background: hexToRgba(theme.inputBgColor, theme.inputAlpha),
    border: `1px solid ${hexAlpha(primary, 0.25)}`,
    color: theme.textColor, fontFamily: theme.fontFamily, fontSize: '13px',
    padding: '5px 10px', outline: 'none', width: '100%', boxSizing: 'border-box',
  };
  const labelStyle: React.CSSProperties = {
    display: 'block', fontSize: '10px', color: dimText, marginBottom: '4px',
    letterSpacing: '0.08em', fontFamily: theme.fontFamily,
  };
  const fieldRow: React.CSSProperties = { marginBottom: '14px' };

  const [blocked, setBlocked] = React.useState<BlockedUser[]>([]);
  const [blockQ, setBlockQ] = React.useState('');
  const [blockResults, setBlockResults] = React.useState<BlockedUser[]>([]);
  const [blockSearching, setBlockSearching] = React.useState(false);
  const loadBlocked = React.useCallback(async () => {
    try {
      const res = await api.get<{ blocked: BlockedUser[] }>('/api/block');
      setBlocked(res?.blocked ?? []);
    } catch { /* ignore */ }
  }, []);
  React.useEffect(() => { loadBlocked(); }, [loadBlocked]);
  React.useEffect(() => {
    const term = blockQ.trim();
    if (term.length === 0) { setBlockResults([]); setBlockSearching(false); return; }
    setBlockSearching(true);
    const t = setTimeout(async () => {
      try {
        const res = await api.get<{ results: BlockedUser[] }>(`/api/block/search?q=${encodeURIComponent(term)}`);
        setBlockResults(res?.results ?? []);
      } catch { setBlockResults([]); }
      finally { setBlockSearching(false); }
    }, 280);
    return () => clearTimeout(t);
  }, [blockQ]);
  const doBlock = async (u: BlockedUser) => {
    try { await api.post('/api/block', { userId: u.userId }); } catch { /* ignore */ }
    setBlockQ(''); setBlockResults([]);
    await loadBlocked();
    onBlockChange?.();
  };
  const doUnblock = async (userId: string) => {
    try { await api.delete(`/api/block/${userId}`); } catch { /* ignore */ }
    await loadBlocked();
    onBlockChange?.();
  };

  return (
    <>
      {/* Add via search */}
      <div style={fieldRow}>
        <label style={labelStyle}>BLOCK A USER</label>
        <input
          value={blockQ}
          onChange={e => setBlockQ(e.target.value)}
          placeholder="Search by name…"
          style={inputStyle}
        />
        {(blockSearching || blockResults.length > 0) && (
          <div style={{ marginTop: '6px', border: `1px solid ${hexAlpha(primary, 0.15)}`, maxHeight: '160px', overflowY: 'auto' }}>
            {blockSearching && blockResults.length === 0 && (
              <div style={{ padding: '6px 10px', fontSize: '11px', color: dimText }}>Searching…</div>
            )}
            {blockResults.map(r => (
              <div key={r.userId}
                onClick={() => doBlock(r)}
                style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '5px 10px', cursor: 'pointer' }}
                onMouseEnter={e => (e.currentTarget.style.background = hexAlpha(primary, 0.1))}
                onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
              >
                <Avatar avatarUrl={r.avatarUrl} name={r.displayName} size={22} primaryColor={primary} />
                <span style={{ flex: 1, minWidth: 0, fontSize: '12px', color: theme.textColor, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.displayName}</span>
                <span style={{ fontSize: '10px', color: '#FF6060' }}>block</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Current block list */}
      <div style={fieldRow}>
        <label style={labelStyle}>{blocked.length === 0 ? 'NO BLOCKED USERS' : `BLOCKED (${blocked.length})`}</label>
        {blocked.map(b => (
          <div key={b.userId} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 0' }}>
            <Avatar avatarUrl={b.avatarUrl} name={b.displayName} size={22} primaryColor={primary} />
            <span style={{ flex: 1, minWidth: 0, fontSize: '12px', color: theme.textColor, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{b.displayName}</span>
            <button
              onClick={() => doUnblock(b.userId)}
              style={{ minHeight: 0, boxSizing: 'border-box', padding: '3px 10px', fontSize: '10px', fontFamily: theme.fontFamily, background: 'transparent', border: `1px solid ${hexAlpha(primary, 0.4)}`, color: primary, cursor: 'pointer', letterSpacing: '0.04em' }}
            >UNBLOCK</button>
          </div>
        ))}
      </div>
    </>
  );
}

// ── Standalone Block Manager modal ──────────────────────────────────────────────
// Opened independently of Settings (e.g. from the overlay shell-settings panel
// via the `fcm-open-block-manager` event). Reuses BlockManagerBody so there's no
// DOM duplication. Portalled to <body> like the other overlay modals.
function BlockManagerModal({ theme, onClose, onBlockChange, chromeBgAlpha = 1 }: { theme: WebTheme; onClose: () => void; onBlockChange?: () => void; chromeBgAlpha?: number }) {
  const primary = theme.primaryColor;
  const panelBg = hexToRgba(theme.backgroundColor, Math.min(1, theme.bgAlpha * 1.4));
  const chromeBg = hexToRgba(theme.chromeColor, Math.min(1, theme.chromeAlpha * chromeBgAlpha));
  const borderCol = hexAlpha(primary, 0.35);
  const dimText = hexAlpha(theme.secondaryColor, 0.85);
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10002 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: panelBg, border: `1px solid ${borderCol}`, width: '420px', maxWidth: '95vw', maxHeight: '85vh', display: 'flex', flexDirection: 'column', fontFamily: theme.fontFamily, boxShadow: `0 0 40px ${hexAlpha(primary, 0.08)}` }}>
        <div style={{ background: chromeBg, borderBottom: `1px solid ${borderCol}`, padding: '12px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
          <div>
            <div style={{ fontSize: '14px', fontWeight: 'bold', color: primary, letterSpacing: '0.12em' }}>🚫 BLOCKED USERS</div>
            <div style={{ fontSize: '10px', color: dimText, marginTop: '2px' }}>Hidden from your chat &amp; member lists</div>
          </div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: dimText, cursor: 'pointer', fontSize: '16px', padding: '0 4px', fontFamily: theme.fontFamily, lineHeight: 1 }}>✕</button>
        </div>
        <div style={{ overflowY: 'auto', padding: '16px', flex: 1 }}>
          <BlockManagerBody theme={theme} onBlockChange={onBlockChange} />
        </div>
      </div>
    </div>
  );
}

// ── Settings modal ────────────────────────────────────────────────────────────

interface SettingsModalProps {
  settings: WebOverlaySettings;
  theme: WebTheme;
  onChange: (patch: Partial<WebOverlaySettings>) => void;
  onClose: () => void;
  // Logged-in user's own avatar + display name (for the modal header chip).
  selfAvatarUrl?: string | null;
  selfName?: string;
  // Called after the user blocks/unblocks someone here, so the parent overlay
  // can refresh its client-side block filter immediately.
  onBlockChange?: () => void;
  // When true (Electron shell), hide the chrome/text opacity sliders since
  // the shell's own settings panel is the source of truth for those.
  hideShellSliders?: boolean;
  chromeBgAlpha?: number;
  // Guild-feed mute controls are shown only to moderators/admins.
  isMod?: boolean;
  guilds?: { id: string; name: string; color?: string | null; tag?: string | null }[];
}

function SettingsModal({ settings, theme, onChange, onClose, selfAvatarUrl, selfName, onBlockChange, hideShellSliders = false, chromeBgAlpha = 1, isMod = false, guilds = [] }: SettingsModalProps) {
  const primary = theme.primaryColor;
  const panelBg = hexToRgba(theme.backgroundColor, Math.min(1, theme.bgAlpha * 1.4));
  const chromeBg = hexToRgba(theme.chromeColor, Math.min(1, theme.chromeAlpha * chromeBgAlpha));
  const borderCol = hexAlpha(primary, 0.35);
  const dimText = hexAlpha(theme.secondaryColor, 0.85);

  const inputStyle: React.CSSProperties = {
    background: hexToRgba(theme.inputBgColor, theme.inputAlpha),
    border: `1px solid ${hexAlpha(primary, 0.25)}`,
    color: theme.textColor,
    fontFamily: theme.fontFamily,
    fontSize: '13px',
    padding: '5px 10px',
    outline: 'none',
    width: '100%',
    boxSizing: 'border-box',
  };

  const labelStyle: React.CSSProperties = {
    display: 'block',
    fontSize: '10px',
    color: dimText,
    marginBottom: '4px',
    letterSpacing: '0.08em',
    fontFamily: theme.fontFamily,
  };

  const sectionStyle: React.CSSProperties = {
    fontSize: '11px',
    fontWeight: 'bold',
    letterSpacing: '0.15em',
    color: hexAlpha(primary, 0.6),
    borderBottom: `1px solid ${hexAlpha(primary, 0.2)}`,
    paddingBottom: '4px',
    marginBottom: '12px',
    fontFamily: theme.fontFamily,
  };

  const fieldRow: React.CSSProperties = {
    marginBottom: '14px',
  };

  const sliderRow: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
  };

  const sliderValueStyle: React.CSSProperties = {
    fontSize: '12px',
    fontWeight: 'bold',
    color: primary,
    minWidth: '36px',
    textAlign: 'right',
    fontFamily: theme.fontFamily,
  };

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.65)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 200,
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          background: panelBg,
          border: `1px solid ${borderCol}`,
          width: '460px',
          maxWidth: '95vw',
          maxHeight: '85vh',
          display: 'flex',
          flexDirection: 'column',
          fontFamily: theme.fontFamily,
          boxShadow: `0 0 40px ${hexAlpha(primary, 0.08)}`,
        }}
      >
        {/* Header */}
        <div style={{
          background: chromeBg,
          borderBottom: `1px solid ${borderCol}`,
          padding: '12px 16px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexShrink: 0,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            {/* Logged-in user's avatar (Discord image or letter fallback). */}
            <Avatar avatarUrl={selfAvatarUrl} name={selfName || 'You'} size={32} primaryColor={primary} />
            <div>
              <div style={{ fontSize: '14px', fontWeight: 'bold', color: primary, letterSpacing: '0.12em', display: 'flex', alignItems: 'center' }}>
                ◈ SETTINGS
              </div>
              <div style={{ fontSize: '10px', color: dimText, marginTop: '2px' }}>
                {selfName ? selfName : 'Appearance'}
              </div>
            </div>
          </div>
          <button
            onClick={onClose}
            style={{
              background: 'none', border: 'none', color: dimText,
              cursor: 'pointer', fontSize: '16px', padding: '0 4px',
              fontFamily: theme.fontFamily, lineHeight: 1,
            }}
          >✕</button>
        </div>

        {/* Body — scrollable */}
        <div style={{ overflowY: 'auto', padding: '16px', flex: 1 }}>

          {/* ── APPEARANCE ── */}
          <div style={sectionStyle}>APPEARANCE</div>

          {/* Theme */}
          <div style={fieldRow}>
            <label style={labelStyle}>THEME</label>
            <select
              value={settings.themeId}
              onChange={e => onChange({ themeId: e.target.value })}
              style={{ ...inputStyle, cursor: 'pointer', appearance: 'none' }}
            >
              {THEMES.map(t => (
                <option key={t.id} value={t.id}>{t.displayName}</option>
              ))}
            </select>
          </div>

          <div style={fieldRow}>
            <label htmlFor="chat-font" style={labelStyle}>FONT</label>
            <select id="chat-font" aria-label="Chat font" value={normalizeFontId(settings.fontId)}
              onChange={e => onChange({ fontId: normalizeFontId(e.target.value) })}
              style={{ ...inputStyle, cursor: 'pointer' }}>
              {FONT_OPTIONS.map(font => <option key={font.id} value={font.id}>{font.label}</option>)}
            </select>
            <div aria-label="Font preview" style={{ fontFamily: theme.fontFamily, lineHeight: 1.5 }}>{FONT_SAMPLE}</div>
          </div>

          {/* Chrome opacity — hidden in the Electron shell (shell panel owns this) */}
          {!hideShellSliders && (
            <div style={fieldRow}>
              <label style={labelStyle}>CHROME OPACITY (TABS / INPUT / HEADER)</label>
              <div style={sliderRow}>
                <input
                  type="range" min={0} max={100}
                  value={Math.round(settings.windowOpacity * 100)}
                  onChange={e => onChange({ windowOpacity: Number(e.target.value) / 100 })}
                  style={{ flex: 1, accentColor: primary }}
                />
                <span style={sliderValueStyle}>{Math.round(settings.windowOpacity * 100)}%</span>
              </div>
            </div>
          )}

          {/* Text opacity — hidden in the Electron shell (shell panel owns this) */}
          {!hideShellSliders && (
            <div style={fieldRow}>
              <label style={labelStyle}>TEXT OPACITY</label>
              <div style={sliderRow}>
                <input
                  type="range" min={0} max={100}
                  value={Math.round(settings.textOpacity * 100)}
                  onChange={e => onChange({ textOpacity: Number(e.target.value) / 100 })}
                  style={{ flex: 1, accentColor: primary }}
                />
                <span style={sliderValueStyle}>{Math.round(settings.textOpacity * 100)}%</span>
              </div>
            </div>
          )}

          {/* Font size */}
          <div style={fieldRow}>
            <label style={labelStyle}>TEXT SIZE</label>
            <div style={sliderRow}>
              <input
                type="range" min={7} max={24} step={1}
                value={settings.fontSize}
                onChange={e => onChange({ fontSize: Number(e.target.value) })}
                style={{ flex: 1, accentColor: primary }}
              />
              <span style={sliderValueStyle}>{settings.fontSize}px</span>
            </div>
          </div>

          {/* Show hints */}
          <div style={{ ...fieldRow, display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer' }}
            onClick={() => onChange({ showHints: !settings.showHints })}>
            <div style={{
              width: '14px', height: '14px', flexShrink: 0,
              border: `1px solid ${hexAlpha(primary, 0.6)}`,
              background: settings.showHints ? hexAlpha(primary, 0.3) : 'transparent',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}>
              {settings.showHints && <span style={{ color: primary, fontSize: '10px', lineHeight: 1 }}>✓</span>}
            </div>
            <span style={{ fontSize: '11px', color: theme.textColor }}>
              Show footer hints
            </span>
          </div>

          {/* Show timestamps (off by default) + 12h/24h picker when on */}
          <div style={{ ...fieldRow, display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer' }}
            onClick={() => onChange({ showTimestamps: !settings.showTimestamps })}>
            <div style={{
              width: '14px', height: '14px', flexShrink: 0,
              border: `1px solid ${hexAlpha(primary, 0.6)}`,
              background: settings.showTimestamps ? hexAlpha(primary, 0.3) : 'transparent',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}>
              {settings.showTimestamps && <span style={{ color: primary, fontSize: '10px', lineHeight: 1 }}>✓</span>}
            </div>
            <span style={{ fontSize: '11px', color: theme.textColor }}>
              Show message timestamps
            </span>
          </div>
          {settings.showTimestamps && (
            <div style={{ ...fieldRow, display: 'flex', alignItems: 'center', gap: '8px', paddingLeft: '24px' }}>
              <span style={{ fontSize: '11px', color: theme.textColor, opacity: 0.8 }}>Time format</span>
              {(['12h', '24h'] as const).map(fmt => (
                <button key={fmt} type="button"
                  onClick={() => onChange({ timestampFormat: fmt })}
                  style={{
                    fontSize: '11px', padding: '2px 8px', cursor: 'pointer',
                    border: `1px solid ${hexAlpha(primary, settings.timestampFormat === fmt ? 0.9 : 0.4)}`,
                    background: settings.timestampFormat === fmt ? hexAlpha(primary, 0.25) : 'transparent',
                    color: theme.textColor,
                  }}>
                  {fmt === '12h' ? '12-hour' : '24-hour'}
                </button>
              ))}
            </div>
          )}

          {isMod && (
            <>
              <div style={{ ...sectionStyle, marginTop: '20px' }}>GUILD FEED</div>
              <div style={{ fontSize: '11px', color: dimText, marginBottom: '10px', lineHeight: 1.45 }}>
                Mute guild chats from the General feed. A muted guild still shows on its own Guild tab.
                You can also type /guild mute TAG or /guild unmute TAG.
              </div>
              {guilds.length > 0 ? guilds.map(p => {
                const muted = settings.mutedGuildIds.includes(p.id);
                const toggle = () => onChange({
                  mutedGuildIds: muted
                    ? settings.mutedGuildIds.filter(id => id !== p.id)
                    : [...settings.mutedGuildIds, p.id],
                });
                return (
                  <div
                    key={p.id}
                    role="checkbox"
                    aria-checked={muted}
                    tabIndex={0}
                    onClick={toggle}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        toggle();
                      }
                    }}
                    style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', marginBottom: '8px' }}
                  >
                    <div style={{
                      width: '14px', height: '14px', flexShrink: 0,
                      border: `1px solid ${hexAlpha(primary, 0.6)}`,
                      background: muted ? hexAlpha(primary, 0.3) : 'transparent',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                    }}>
                      {muted && <span style={{ color: primary, fontSize: '10px', lineHeight: 1 }}>✓</span>}
                    </div>
                    {p.tag && <GuildChip tag={p.tag} color={p.color} fallbackColor={primary} />}
                    <span style={{ color: theme.textColor, fontSize: '11px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {p.name}
                    </span>
                    {muted && <span style={{ color: dimText, fontSize: '10px', marginLeft: 'auto' }}>MUTED</span>}
                  </div>
                );
              }) : (
                <div style={{ fontSize: '11px', color: dimText }}>No guilds are listed yet.</div>
              )}
              {settings.mutedGuildIds
                .filter(id => !guilds.some(p => p.id === id))
                .map(id => (
                  <div key={id} style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
                    <button
                      type="button"
                      onClick={() => onChange({ mutedGuildIds: settings.mutedGuildIds.filter(guildId => guildId !== id) })}
                      style={{
                        background: hexAlpha(primary, 0.12), border: `1px solid ${hexAlpha(primary, 0.45)}`,
                        color: primary, cursor: 'pointer', fontFamily: theme.fontFamily, fontSize: '10px', padding: '3px 7px',
                      }}
                    >SHOW</button>
                    <span style={{ color: dimText, fontSize: '10px' }}>Muted guild · {id.slice(0, 8)}…</span>
                  </div>
                ))}
            </>
          )}

          {/* ── BLOCKED USERS ── (shared body, also used by the standalone modal) */}
          <div style={{ ...sectionStyle, marginTop: '20px' }}>BLOCKED USERS</div>
          <BlockManagerBody theme={theme} onBlockChange={onBlockChange} />

        </div>

        {/* Footer */}
        <div style={{
          borderTop: `1px solid ${borderCol}`,
          padding: '10px 16px',
          display: 'flex',
          justifyContent: 'flex-end',
          flexShrink: 0,
          background: chromeBg,
        }}>
          <button
            onClick={onClose}
            style={{
              background: 'none',
              border: `1px solid ${hexAlpha(primary, 0.4)}`,
              color: primary,
              fontFamily: theme.fontFamily,
              fontSize: '11px',
              letterSpacing: '0.1em',
              padding: '6px 20px',
              cursor: 'pointer',
            }}
          >
            CLOSE
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Data types ────────────────────────────────────────────────────────────────

// Structured metadata attached to special messages (e.g. the nuke-codes
// embed). null/undefined for normal chat messages.
interface NukeCodesMetadata {
  type: 'nuke_codes';
  alpha: string;
  bravo: string;
  charlie: string;
  validUntil?: string | null;
}
interface ServerStatusMetadata {
  type: 'server_status';
  status: string;
  checkedAt: string;
}
interface CampItemMetadata {
  type: 'camp_item';
  name: string;
  category: string;
  subCategory: string;
  budgetCost: number | null;
  plan: string | null;
  source: string;
  sourceUrl: string;
  imageUrl: string | null;
  sourceLabel: string | null;
  atomPrice?: number | null;
  atomBundle?: string | null;
}
export const MINERVA_SOURCE_URL = 'https://www.falloutbuilds.com/fo76/minerva';
interface CardShareMetadata {
  type: 'card_share';
  command: string;
  label: string;
  accent: string;
  icon: string;
  sourceName?: string;
  sourceUrl?: string;
}
interface WikiShareMetadata {
  type: 'wiki_share';
  wikiEntryId?: string;
  name?: string;
  kind?: string;
  wikiTitle?: string;
}
interface GiveawayMetadata {
  type: 'giveaway';
  giveawayId: string;
  shortId: string;
  itemName: string;
  creatorName: string;
  createdByUserId: string;
  endsAt: string;
  durationMin: number;
  entryCount: number;
}
interface GiveawayWinnerMetadata {
  type: 'giveaway_winner';
  giveawayId: string;
  shortId: string;
  itemName: string;
  winnerName: string | null;
  entryCount: number;
  cancelled?: boolean;
}
interface GiveawayListEntry {
  giveawayId: string;
  shortId: string;
  itemName: string;
  creatorName: string;
  createdByUserId: string;
  endsAt: string;
  entryCount: number;
  status: string;
}
interface GiveawayListMetadata {
  type: 'giveaway_list';
  giveaways: GiveawayListEntry[];
}
interface GiveawayHistoryEntry {
  giveawayId: string;
  shortId: string;
  itemName: string;
  creatorName: string;
  winnerName: string | null;
  entryCount: number;
  status: string;
  createdAt: string;
}
interface GiveawayHistoryMetadata {
  type: 'giveaway_history';
  giveaways: GiveawayHistoryEntry[];
}
interface ScheduledEventMetadata {
  type: 'scheduled_event';
  kind: 'scheduled_event';
  eventCode: string;
  scheduledEventId: string;
  name: string;
  status: 'Upcoming' | 'Live' | 'Ended' | 'Canceled' | 'Deleted';
  startUtc: string | null;
  endUtc: string | null;
  location: string | null;
  descriptionSummary: string;
  announcementUrl: string | null;
  discordEventUrl: string | null;
  interestedCount: number;
  /** Client-local viewer state from a private event:attendance-viewer frame. */
  isViewerInterested?: boolean | null;
}
type ChatMessageMetadata = NukeCodesMetadata | ServerStatusMetadata | CampItemMetadata | CardShareMetadata | WikiShareMetadata | GiveawayMetadata | GiveawayWinnerMetadata | GiveawayListMetadata | GiveawayHistoryMetadata | ScheduledEventMetadata | { type?: string; [k: string]: unknown } | null;

interface ChatMessage {
  serverDisplayId?: string;
  id: string;
  content: string;
  username: string;
  userId?: string;
  channelId: string;
  source: string;
  timestamp?: string;
  editedAt?: string | null;
  responseColor?: string | null;
  avatarUrl?: string | null;
  metadata?: ChatMessageMetadata;
  // ── Supporter cosmetics, resolved server-side in ingestMessage.attachCosmetics ──
  /** Per-user name colour, `#rrggbb`. Absent for the vast majority of users. */
  nameColor?: string | null;
  /** Effect preset id — rendered as a `.fcm-name-fx--<id>` class (see nameEffects.css). */
  effectId?: string | null;
  /** Overseer tag rendered before the name. */
  tag?: string | null;
  /** e.g. ['supporter'] — rendered as a pill after the name. */
  badges?: string[];
  /** Validated catalog colour for the immutable supporter star. */
  starColor?: string | null;
  /** Guild tag (uppercase) rendered as a `[TAG]` chip before the supporter tag. */
  guildTag?: string | null;
  /** Guild colour, `#rrggbb` (one of the free name-colour presets). */
  guildColor?: string | null;
}

/**
 * Build the className / style / data attributes for a username span.
 *
 * Effects are pure CSS (nameEffects.css) driven by two custom properties. When an
 * effect is present the class owns `text-shadow` entirely — the outline is handed
 * over via `--fcm-name-outline` so the effect can compose with it rather than an
 * inline `textShadow` silently winning over the stylesheet.
 *
 * `data-fcm-name` is required by the glitch effect, whose ::before/::after copies
 * read it with `content: attr(...)`.
 *
 * Exported for unit tests.
 */
export function nameCosmeticProps(
  msg: { id?: string; userId?: string; timestamp?: string; nameColor?: string | null; effectId?: string | null },
  theme: {
    primaryText: string;
    primaryColor: string;
    textAlpha: number;
    textOutline: string;
    glowEnabled: boolean;
    /** Overlay chrome alpha; effect outlines get lighter as the background fades. */
    chromeBgAlpha?: number;
  },
  displayName: string,
): { className: string; style: React.CSSProperties; dataName?: string } {
  const color = msg.nameColor || theme.primaryText;
  const effect = msg.effectId || null;

  if (!effect) {
    // Unchanged from before cosmetics existed, so users without a colour render
    // byte-identically to how they always have.
    return {
      className: '',
      style: {
        fontWeight: 'bold',
        color,
        textShadow: theme.glowEnabled
          ? `0 0 3px ${hexAlpha(theme.primaryColor, 0.5 * theme.textAlpha)}, ${theme.textOutline}`
          : theme.textOutline,
      },
    };
  }

  const messageKey = msg.id || `${msg.userId || ''}:${msg.timestamp || ''}:${displayName}`;

  return {
    className: `fcm-name-fx--${effect}`,
    style: {
      // Heavy Outline is intentionally a visibly heavier face, not merely a
      // regular-bold name with a blur around it.
      fontWeight: effect === 'outline-heavy' ? 900 : 'bold',
      color,
      // No inline textShadow — the effect class composes it with the outline below.
      ['--fcm-name-color' as string]: color,
      ['--fcm-name-outline' as string]: theme.textOutline,
      ['--fcm-name-effect-outline' as string]: nameEffectOutline(theme.textAlpha, theme.chromeBgAlpha),
      ...nameEffectMotion(effect, messageKey),
    } as React.CSSProperties,
    dataName: displayName,
  };
}

/**
 * Keep animated names readable without turning into black blobs on a transparent
 * game overlay. The regular chat outline is intentionally dense for static UI text;
 * effects add their own glow/colour layers, so they use a smaller adaptive halo.
 */
export function nameEffectOutline(textAlpha: number, chromeBgAlpha = 1): string {
  const safeTextAlpha = Math.max(0, Math.min(1, textAlpha));
  const safeChromeAlpha = Math.max(0, Math.min(1, chromeBgAlpha));
  const tightAlpha = (0.18 + 0.42 * safeChromeAlpha) * safeTextAlpha;
  const softAlpha = tightAlpha * 0.58;
  return `0 0 1px rgba(0,0,0,${tightAlpha.toFixed(3)}), 0 0 2px rgba(0,0,0,${softAlpha.toFixed(3)})`;
}

/** Whether an authenticated user may be offered the self-edit action. */
export function canEditOwnMessage(
  message: { id?: string; userId?: string; source?: string },
  userId?: string | null,
  isPublicMode = false,
): boolean {
  return !isPublicMode
    && !!message.id
    && !!userId
    && message.userId === userId
    && message.source !== 'bot'
    && message.source !== 'system'
    && message.source !== 'server';
}

interface PrivateConversationSummary {
  conversationId: string;
  otherUserId: string;
  otherDisplayName: string;
  /** The other participant's guild tag/color (`pm:list`); absent without a tagged guild. */
  otherGuildTag?: string | null;
  otherGuildColor?: string | null;
  lastMessagePreview: string;
  lastMessageSenderId: string | null;
  lastMessageAt: string;
  unreadCount: number;
}

interface PrivateMessagePayload {
  id: string;
  conversationId: string;
  senderId: string;
  senderName: string;
  recipientId: string;
  content: string;
  createdAt: string;
  editedAt?: string | null;
}

interface PrivateUserSearchResult {
  userId: string;
  displayName: string;
  avatarUrl?: string | null;
}

interface SubChannel {
  id: string;
  name: string;
  color: string;
  parentId: string | null;
  allowGifs?: boolean;
  allowEmojis?: boolean;
}

interface Channel {
  id: string;
  name: string;
  color: string;
  parentId: string | null;
  children?: SubChannel[];
  isVirtual?: boolean;
  serverEndpoint?: string;
  allowGifs?: boolean;
  allowEmojis?: boolean;
}

// ── Main-tab ids ──────────────────────────────────────────────────────────────
// GUILD_MAIN_ID ('__guild__') lives in guilds/guildHelpers.

const PM_MAIN_ID = '__pm__';

// Per-channel initial history batch size (also the lazy-load page size). When a
// returned batch is smaller than this, we've hit the start of history.
const HISTORY_PAGE = 300;
// Generous in-memory cap on the combined (all-channels) message list. Large
// enough that lazy-loaded older batches aren't trimmed off the top when a new
// live message arrives, while still bounding memory.
const MESSAGE_CAP = 2000;

function toPrivateChatMessage(message: PrivateMessagePayload): ChatMessage {
  return {
    id: message.id,
    content: message.content,
    username: message.senderName,
    userId: message.senderId,
    channelId: message.conversationId,
    source: 'pm',
    timestamp: message.createdAt,
    editedAt: message.editedAt ?? null,
  };
}

function formatPrivateConversationPreview(
  conversation: PrivateConversationSummary,
  messages: ChatMessage[] | undefined,
  currentUserId: string,
): string {
  const latestMessage = messages && messages.length > 0 ? messages[messages.length - 1] : null;
  const previewText = latestMessage?.content ?? conversation.lastMessagePreview;
  if (!previewText) return '';

  const senderId = latestMessage?.userId ?? conversation.lastMessageSenderId;
  if (senderId === currentUserId) return `You: ${previewText}`;
  if (senderId && senderId === conversation.otherUserId) return `${conversation.otherDisplayName}: ${previewText}`;
  return previewText;
}


interface ServerFeedMessage {
  id: string;
  content: string;
  username: string;
  userId: string;
  serverEndpoint: string;
  isDeleted: boolean;
  createdAt: string;
}

interface ServerMember {
  id: string;
  username: string;
  discordUsername?: string;
  discordId?: string;
  discordAvatar?: string;
}

interface ModModalState {
  action: 'delete' | 'mute' | 'kick' | 'ban';
  target: ChatMessage;
  isServerMsg?: boolean;
}

interface SlashCommand {
  trigger: string;
  description: string;
  requiresArgs: boolean;
  actionType: string;
}

const SYNTHETIC_HELP: SlashCommand = {
  trigger: '/help',
  description: 'List all available commands',
  requiresArgs: false,
  actionType: 'message',
};

// Built-in relay shortcuts — trigger → (seeded channel UUID, fallback color if DB has none)
export const BUILTIN_RELAYS: { cmd: SlashCommand; channelId: string | null; fallbackColor: string }[] = [
  { cmd: { trigger: '/g',    description: 'Send to General',             requiresArgs: true, actionType: 'relay' }, channelId: '00000000-0000-0000-0000-000000000005', fallbackColor: '#C8A840' },
  { cmd: { trigger: '/t',    description: 'Send to Trading',             requiresArgs: true, actionType: 'relay' }, channelId: '00000000-0000-0000-0000-000000000002', fallbackColor: '#4A9FE0' },
  { cmd: { trigger: '/e',    description: 'Send to Events',              requiresArgs: true, actionType: 'relay' }, channelId: '00000000-0000-0000-0000-000000000003', fallbackColor: '#50C878' },
  { cmd: { trigger: '/r',    description: 'Send to Raids',               requiresArgs: true, actionType: 'relay' }, channelId: '00000000-0000-0000-0000-000000000004', fallbackColor: '#FF6644' },
  { cmd: { trigger: '/raid', description: 'Send to Raids (alias of /r)', requiresArgs: true, actionType: 'relay' }, channelId: '00000000-0000-0000-0000-000000000004', fallbackColor: '#FF6644' },
  { cmd: { trigger: '/i',    description: 'Send to Infests',             requiresArgs: true, actionType: 'relay' }, channelId: '983995c1-f9ab-44c0-9b78-8b4cbf497273', fallbackColor: '#CC44FF' },
  // /s is desktop-only and resolves the confirmed bridge room at send time.
];

// Hardcoded form/utility commands — mirrors the desktop overlay's _acCommands list exactly.
// These are excluded from the DB fetch so descriptions stay consistent.
export const BUILTIN_FORMS: SlashCommand[] = [
  { trigger: '/report bug',   description: 'Bug report — title, description, steps to reproduce, expected vs actual',            requiresArgs: true,  actionType: 'report'  },
  { trigger: '/report player', description: 'Player report — player name, reason, description',                                   requiresArgs: true,  actionType: 'report'  },
  { trigger: '/apply',        description: 'Join the mod team — in-game name, age, timezone, availability, experience, motivation', requiresArgs: false, actionType: 'message' },
  // FO76 data lookups — handled backend-side, reply privately to the sender.
  { trigger: '/online',       description: 'Show total users online in chat',                                                   requiresArgs: false, actionType: 'message' },
  { trigger: '/serverstatus', description: 'Show Fallout 76 server status (up/down)',                                            requiresArgs: false, actionType: 'message' },
  { trigger: '/nukecodes',    description: 'Show this week\'s nuke launch codes (Alpha/Bravo/Charlie)',                       requiresArgs: false, actionType: 'message' },
  { trigger: '/minerva',      description: 'Show Minerva\'s current or next Big Sale — location, list number, and dates',     requiresArgs: false, actionType: 'message' },
  { trigger: '/wiki',         description: 'Search the Fallout 76 wiki — weapons, armor, items, creatures, locations, quests…',  requiresArgs: true,  actionType: 'wiki'    },
  { trigger: '/camp',         description: 'Look up a CAMP item — category, sub-category, budget cost, and plan requirement',       requiresArgs: true,  actionType: 'message' },
  // Guild chat — routed client-side to guild:send (tinted with the guild color).
  { trigger: '/c',       description: 'Send to your guild',                                           requiresArgs: true,  actionType: 'message' },
  // Guild system — same verbs as the HUD and Discord; view verbs open the Guild tab here.
  { trigger: '/guild',          description: 'Guild commands (private reply): roster, find, join, invite, leave, help', requiresArgs: false, actionType: 'message' },
  { trigger: '/guild roster',   description: 'Open your guild roster',                                requiresArgs: false, actionType: 'message' },
  { trigger: '/guild find',     description: 'Search the guild directory',                            requiresArgs: true,  actionType: 'message' },
  { trigger: '/guild join',     description: 'Join an open guild by tag',                             requiresArgs: true,  actionType: 'message' },
  { trigger: '/guild mute',     description: 'Moderators: hide a guild chat from General',            requiresArgs: true,  actionType: 'message' },
  // Giveaways
  { trigger: '/giveaway start', description: 'Start a community item raffle (1–60 min, default 5)',   requiresArgs: true,  actionType: 'message' },
  { trigger: '/giveaway list',  description: 'Show all active giveaways',                             requiresArgs: false, actionType: 'message' },
  { trigger: '/giveaway last',  description: 'Show results of last 1–10 giveaways (default 5)',       requiresArgs: false, actionType: 'message' },
  { trigger: '/giveaway join',  description: 'Enter a giveaway by its short ID',                      requiresArgs: true,  actionType: 'message' },
  { trigger: '/giveaway leave', description: 'Leave a giveaway you entered',                          requiresArgs: true,  actionType: 'message' },
  { trigger: '/giveaway stop',  description: 'Cancel your giveaway (creator or mod only)',            requiresArgs: true,  actionType: 'message' },
];

const MOD_ROLES = ['owner', 'admin', 'moderator'];
const ADMIN_ROLES = ['owner', 'admin'];

/** Returns true when the role grants moderation privileges (owner/admin/moderator). */
export function isPrivilegedRole(role: string): boolean {
  return MOD_ROLES.includes(role);
}

// Guild feed rules live in guilds/guildHelpers; re-exported for existing importers.
export { shouldShowInMainFeed, isGuildMutedForModerator };

/**
 * Resolve hidden-channel NAMES (the user's "Hidden channels" filter) to the set of
 * channel IDs to exclude from the feed. Match is case-insensitive on channel name.
 * Pure + exported for tests.
 */
export function hiddenChannelIdSet(
  channelFilters: string[] | undefined,
  channels: { id: string; name?: string | null }[],
): Set<string> {
  const ids = new Set<string>();
  if (!channelFilters || channelFilters.length === 0) return ids;
  const wanted = new Set(channelFilters.map(f => f.trim().toLowerCase()).filter(Boolean));
  if (wanted.size === 0) return ids;
  for (const c of channels) {
    if (c.name && wanted.has(c.name.toLowerCase())) ids.add(c.id);
  }
  return ids;
}
const MUTE_DURATIONS = [
  { label: '1 hour', value: 60 },
  { label: '6 hours', value: 360 },
  { label: '24 hours', value: 1440 },
  { label: '7 days', value: 10080 },
  { label: 'Permanent', value: 525600 },
];

// ── @mention + link helpers (parity with desktop overlay) ──────────────────────
const MENTION_RE = /@[A-Za-z0-9_.\-]{2,32}/g;
const URL_RE = /https?:\/\/[^\s<>"']+/gi;
const EMOJI_RE = /<(a?):([A-Za-z0-9_]+):(\d{16,22})>/g;

/** Shorten a URL for in-overlay display (e.g. youtube.com/…); full URL is the href. */
export function truncateUrl(url: string): string {
  const trimmed = url.replace(/[.,;:!?)\]}'"]+$/, '');
  try {
    const u = new URL(trimmed);
    const host = u.hostname.replace(/^www\./i, '');
    const hasPath = u.pathname && u.pathname !== '/' || u.search || u.hash;
    const disp = hasPath ? `${host}/…` : host;
    return disp.length > 32 ? disp.slice(0, 31) + '…' : disp;
  } catch {
    return trimmed.length > 32 ? trimmed.slice(0, 31) + '…' : trimmed;
  }
}

/**
 * Detect inline media a Discord relay may have appended (attachment URLs,
 * resolved embed image/video URLs). Returns 'image' for animated GIFs / static
 * images, 'video' for MP4/WebM (Discord often serves animated GIFs as MP4),
 * or null for plain links.
 *
 * Host/extension rules mirror the desktop IsRenderableImageUrl exactly:
 *   - Direct image extensions: gif, png, jpg/jpeg, webp, bmp, apng
 *   - Tenor CDN shards: media.tenor.com, media1.tenor.com, media2.tenor.com, …
 *     (desktop regex: ^media\d*\.tenor\.com$)
 *   - Tenor alternate: c.tenor.com
 *   - Discord CDN: media.discordapp.net
 * For the host-based fallback, require path.length > 1 (i.e. not just "/")
 * matching the desktop's `path.Length > 1` guard.
 */
export function classifyMedia(url: string): 'image' | 'video' | null {
  let path = '';
  try { path = new URL(url).pathname.toLowerCase(); } catch { path = url.toLowerCase(); }
  if (/\.(gif|png|jpe?g|webp|apng|avif|bmp)(\?|$|#)/.test(path)) return 'image';
  if (/\.(mp4|webm|mov)(\?|$|#)/.test(path)) return 'video';
  // Tenor / Discord CDN host-based fallback (some links omit extensions).
  // media\d* covers numbered shards (media1, media2, …) as on desktop.
  const host = (() => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } })();
  if (/^(media\d*\.tenor\.com|c\.tenor\.com|media\.discordapp\.net)$/.test(host) && path.length > 1) return 'image';
  return null;
}

export function hudOpenUrlFromFrame(frame: unknown, overlayShell: boolean): string | null {
  if (!overlayShell || !frame || typeof frame !== 'object') return null;
  const candidate = frame as { type?: unknown; payload?: { url?: unknown } };
  if (candidate.type !== 'hud:open-url' || typeof candidate.payload?.url !== 'string') return null;
  try {
    const parsed = new URL(candidate.payload.url);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && !parsed.username && !parsed.password ? parsed.href : null;
  } catch {
    return null;
  }
}

type Part = {
  text: string;
  kind: 'plain' | 'mention' | 'url' | 'emoji' | 'channel';
  url?: string;
  /** Alternate Discord media host used after a CDN image load failure. */
  fallbackUrl?: string;
  discordId?: string;
  /** For emoji kind: the name portion of <:name:id> */
  emojiName?: string;
};

/**
 * Return two equivalent Discord CDN URLs for a custom emoji. The public
 * website renders the emoji itself rather than handing the token to Discord,
 * so a transient failure on cdn.discordapp.com would otherwise leave a broken
 * image icon in the chat feed. media.discordapp.net is Discord's separate
 * media edge and gives browsers a safe retry path without proxying user
 * content through FCM.
 */
export function discordEmojiAssetUrls(id: string, animated: boolean): { primary: string; fallback: string } {
  const extension = animated ? 'webp?animated=true' : 'png';
  return {
    primary: `https://cdn.discordapp.com/emojis/${id}.${extension}`,
    fallback: `https://media.discordapp.net/emojis/${id}.${extension}`,
  };
}

function InlineDiscordEmoji({ name, primaryUrl, fallbackUrl }: {
  name: string;
  primaryUrl: string;
  fallbackUrl: string;
}) {
  const [source, setSource] = useState<'primary' | 'fallback' | 'label'>('primary');
  const label = `:${name}:`;
  if (source === 'label') return <span title={label} aria-label={label}>{label}</span>;
  return (
    <img
      src={source === 'primary' ? primaryUrl : fallbackUrl}
      alt={label}
      title={label}
      onError={() => setSource(current => current === 'primary' ? 'fallback' : 'label')}
      // display:inline overrides Tailwind v4 preflight `img { display:block }` so
      // the emoji stays on the same line as surrounding text.
      style={{ display: 'inline', height: 20, verticalAlign: 'middle', marginInline: 1 }}
    />
  );
}

/** Split content into plain / @mention / url / emoji segments so each can render its own way. */
type ChatEntity =
  | { type: 'user'; discordId: string; label: string }
  | { type: 'role'; discordId: string; label: string }
  | { type: 'channel'; discordId: string; label: string; url: string };

export function chatEntities(metadata: ChatMessageMetadata): ChatEntity[] {
  if (!metadata || !('entities' in metadata) || !Array.isArray(metadata.entities)) return [];
  return metadata.entities.filter((value: unknown): value is ChatEntity => {
    if (!value || typeof value !== 'object') return false;
    const entity = value as Record<string, unknown>;
    if (!/^\d{16,22}$/.test(typeof entity.discordId === 'string' ? entity.discordId : '')) return false;
    if (typeof entity.label !== 'string' || entity.label.length === 0 || entity.label.length > 100) return false;
    return entity.type === 'user'
      || entity.type === 'role'
      || (entity.type === 'channel' && typeof entity.url === 'string' && /^https:\/\/discord(?:app)?\.com\/channels\//i.test(entity.url));
  });
}

export function splitParts(content: string, entities: readonly ChatEntity[] = []): Part[] {
  type Span = { start: number; end: number; kind: 'mention' | 'url' | 'emoji' | 'channel'; url?: string; fallbackUrl?: string; emojiName?: string; discordId?: string; priority?: number };
  const spans: Span[] = [];
  for (const entity of entities) {
    const token = `${entity.type === 'channel' ? '#' : '@'}${entity.label}`;
    let from = 0;
    while (from < content.length) {
      const start = content.indexOf(token, from);
      if (start < 0) break;
      spans.push({
        start, end: start + token.length,
        kind: entity.type === 'channel' ? 'channel' : 'mention',
        discordId: entity.discordId,
        url: entity.type === 'channel' ? entity.url : undefined,
        priority: 1,
      });
      from = start + token.length;
    }
  }
  for (const m of content.matchAll(MENTION_RE))
    spans.push({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length, kind: 'mention' });
  for (const m of content.matchAll(URL_RE))
    spans.push({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length, kind: 'url', url: m[0] });
  for (const m of content.matchAll(EMOJI_RE)) {
    const animated = m[1] === 'a';
    const name = m[2];
    const id = m[3];
    // Animated emojis: use .webp?animated=true, not .gif — emojis uploaded as
    // animated WebP/APNG 415 on the .gif rendition. WebP animates in <img>.
    const urls = discordEmojiAssetUrls(id, animated);
    spans.push({
      start: m.index ?? 0,
      end: (m.index ?? 0) + m[0].length,
      kind: 'emoji',
      url: urls.primary,
      fallbackUrl: urls.fallback,
      emojiName: name,
    });
  }
  spans.sort((a, b) => a.start - b.start || (b.priority ?? 0) - (a.priority ?? 0) || b.end - a.end);

  const parts: Part[] = [];
  let pos = 0;
  for (const s of spans) {
    if (s.start < pos) continue; // overlapping spans (e.g. URL inside mention text)
    if (s.start > pos) parts.push({ text: content.slice(pos, s.start), kind: 'plain' });
    parts.push({
      text: content.slice(s.start, s.end), kind: s.kind, url: s.url, emojiName: s.emojiName,
      ...(s.fallbackUrl ? { fallbackUrl: s.fallbackUrl } : {}),
      ...(s.discordId ? { discordId: s.discordId } : {}),
    });
    pos = s.end;
  }
  if (pos < content.length) parts.push({ text: content.slice(pos), kind: 'plain' });
  return parts;
}

/** Legacy split kept for any non-link callers (none currently use it). */
export function splitMentions(content: string): { text: string; mention: boolean }[] {
  return splitParts(content).map(p => ({ text: p.text, mention: p.kind === 'mention' }));
}

/** Does `content` contain an @mention of `name` (case-insensitive, word-boundary)? */
export function contentMentionsName(content: string, name: string): boolean {
  if (!content || name.length < 2) return false;
  const lc = content.toLowerCase();
  const needle = ('@' + name).toLowerCase();
  let idx = lc.indexOf(needle);
  while (idx >= 0) {
    const after = idx + needle.length;
    if (after >= content.length || !/[A-Za-z0-9]/.test(content[after])) return true;
    idx = lc.indexOf(needle, after);
  }
  return false;
}

/**
 * Does `content` contain the user-configured notification keyword `keyword`?
 * (issue #422)
 *
 * Deliberately NOT contentMentionsName: that one hard-codes an '@' prefix, so it
 * can never match a bare word like "nuke" or "WTS". This is its sibling for
 * plain keywords.
 *
 * Matching rules, chosen to avoid the false positives an over-eager filter
 * causes:
 *   - case-insensitive
 *   - bounded on BOTH sides by a non-alphanumeric, so "ore" does not fire on
 *     "before" and "nuke" does not fire on "nukes"... except that trailing
 *     boundary would also miss the plural the user almost certainly wants, so
 *     the trailing edge allows a word character ONLY when the keyword is a
 *     prefix of a longer word the user typed — see below.
 *   - a keyword shorter than 2 chars is ignored (too noisy to be useful)
 *
 * Concretely we require a leading boundary and allow the match to be followed by
 * letters (so "nuke" hits "nukes"/"nuked") but not preceded by them (so "ore"
 * does not hit "before"). That asymmetry is what people actually expect from a
 * keyword watch list.
 */
export function contentMatchesKeyword(content: string, keyword: string): boolean {
  const kw = keyword.trim().toLowerCase();
  if (!content || kw.length < 2) return false;
  const lc = content.toLowerCase();
  let idx = lc.indexOf(kw);
  while (idx >= 0) {
    const before = idx === 0 ? '' : content[idx - 1];
    if (!before || !/[A-Za-z0-9]/.test(before)) return true;
    idx = lc.indexOf(kw, idx + kw.length);
  }
  return false;
}

/**
 * Rate-limit the notification ping (#437).
 *
 * A busy Trading channel with a common keyword ("fixer") can trigger many times a
 * second. Without a floor the overlay would machine-gun the sound, which is worse
 * than no sound at all. Pure so the policy is testable without an audio device.
 *
 * Returns true when enough time has passed since the last ping.
 */
export const NOTIFY_SOUND_MIN_GAP_MS = 3000;

export function shouldPlayNotifySound(
  nowMs: number,
  lastPlayedMs: number | null,
  minGapMs: number = NOTIFY_SOUND_MIN_GAP_MS,
): boolean {
  if (lastPlayedMs == null) return true;
  return nowMs - lastPlayedMs >= minGapMs;
}

/**
 * Should this message be highlighted / badged for the viewer? True when it
 * @mentions one of the viewer's own names OR contains one of their configured
 * notification keywords (#422). Own messages never trigger.
 */
export function messageTriggersNotify(
  content: string,
  myNames: string[],
  keywords: string[],
  entities: readonly ChatEntity[] = [],
  viewerDiscordId?: string,
): boolean {
  if (viewerDiscordId && entities.some(entity => entity.type === 'user' && entity.discordId === viewerDiscordId)) return true;
  if (myNames.some(n => contentMentionsName(content, n))) return true;
  return keywords.some(k => contentMatchesKeyword(content, k));
}

/**
 * Compute the per-message channel/source tag (label + color) shown before the
 * message body. Pure extraction of the inline tag logic in the render path so it
 * can be unit-tested. Rules (parity with desktop overlay):
 *   - system messages (source 'bot') → no tag (null label, defaultColor)
 *   - discord-relayed → purple [Discord]
 *   - server messages (source 'server' or channelId starting "server:") → [Server] amber
 *   - guild messages (source 'guild') → [GuildName] (guild.color if set, else defaultColor)
 *   - otherwise → channel name (Trading renamed to "Trade"), channel.color if set
 * `channels` is the flattened channel list; `defaultColor` is the theme's
 * inactive-tab color used when nothing overrides it.
 */
export interface ChannelTag { label: string | null; color: string }
export function channelTag(
  msg: Pick<ChatMessage, 'source' | 'channelId'>,
  channels: Pick<Channel, 'id' | 'name' | 'color'>[],
  guilds: readonly { id: string; name: string; color?: string | null }[],
  defaultColor = '',
  activeChannelId?: string,
): ChannelTag {
  const isSystemMsg = msg.source === 'bot';
  const isServerMsg = !isSystemMsg && (msg.source === 'server' || (msg.channelId?.startsWith('server:') ?? false));
  let label: string | null = null;
  let color = defaultColor;
  if (!isSystemMsg) {
    if (msg.source === 'discord') {
      // In a feed view (activeChannelId differs from the message's channel), show
      // the source channel label so users know which channel the activity came from.
      const crossChannel = activeChannelId && msg.channelId !== activeChannelId;
      if (crossChannel) {
        const ch = channels.find(c => c.id === msg.channelId);
        if (ch) {
          label = ch.name === 'Trading' ? 'Trade' : ch.name;
          if (ch.color && ch.color.trim()) color = ch.color;
        } else {
          label = 'Discord';
          color = '#B57AFF';
        }
      } else {
        label = 'Discord';
        color = '#B57AFF';
      }
    } else if (isServerMsg) {
      label = 'Server';
      color = '#FFB000';
    } else if (msg.source === 'guild') {
      const guild = guilds.find(g => g.id === msg.channelId);
      label = guild ? guild.name : 'Guild';
      if (guild?.color && guild.color.trim()) color = guild.color;
    } else {
      const ch = channels.find(c => c.id === msg.channelId);
      if (ch) {
        label = ch.name === 'Trading' ? 'Trade' : ch.name;
        if (ch.color && ch.color.trim()) color = ch.color;
      }
    }
  }
  return { label, color };
}

/**
 * Compute the fixed-position anchor (viewport-edge distances) for the emoji/GIF
 * picker so it opens bottom-right ABOVE the given trigger rect, clamped to stay
 * fully on-screen and capped in height so an oversized picker scrolls internally.
 *
 * ZOOM CORRECTION (Electron overlay only): the overlay shell scales #root with
 * CSS `zoom` at non-default font sizes (shell.ts applyScale). In Chromium, an
 * element inside a `zoom`ed subtree reports getBoundingClientRect() in PRE-ZOOM
 * (layout) coordinates, but it VISUALLY renders at `rect × zoom`. The picker is
 * portaled to <body> (unzoomed), so to place it at the trigger's VISUAL position
 * we must multiply the trigger's reported rect by the ancestor zoom factor —
 * otherwise (at zoom 1.14) the picker anchors to the smaller layout coordinates
 * and lands up-and-left of where the button actually appears (the user's reported
 * "opens in the middle" bug at fontSize 16). Verified empirically: at fontSize 16
 * the ☢ trigger reports top=438 but renders at ~500 (438 × 1.14). On the website
 * there is no #root zoom (factor 1) → this is a no-op.
 */
export function computePickerAnchor(
  rect: DOMRect, pickerW: number, pickerH: number, gap: number,
): { bottom: number; right: number; maxHeight: number; maxWidth: number } {
  // Ancestor zoom applied to #root by the overlay shell (1 on the website).
  let zoom = 1;
  const root = document.getElementById('root');
  if (root) {
    const z = parseFloat(root.style.zoom || '');
    if (Number.isFinite(z) && z > 0) zoom = z;
  }
  const vw = window.innerWidth, vh = window.innerHeight;
  // Convert the trigger's PRE-ZOOM layout rect into the VISUAL viewport position
  // the portaled, position:fixed picker (on the unzoomed <body>) is measured in.
  const top = rect.top * zoom;
  const rightEdge = rect.right * zoom;
  // Desired anchor: picker bottom at the trigger's top edge, right edge aligned
  // with the trigger's right edge (opens up-and-left, above the button).
  let bottom = vh - top;
  let right = vw - rightEdge;
  // Cap height AND width to the viewport (with margins) so a picker bigger than
  // the window scrolls internally / reflows rather than clipping or running
  // off-screen. The picker components consume maxWidth/maxHeight + internal scroll.
  const maxHeight = Math.min(pickerH, vh - gap * 2);
  const maxWidth = Math.min(pickerW, vw - gap * 2);
  // Clamp so the picker never overflows any window edge (only moves it when
  // there isn't room; otherwise the values are untouched).
  bottom = Math.max(gap, Math.min(bottom, vh - maxHeight - gap));
  right = Math.max(gap, Math.min(right, vw - maxWidth - gap));
  return { bottom, right, maxHeight, maxWidth };
}

// ── Guild error boundary ──────────────────────────────────────────────────────
//
// Isolates ALL guild UI (main-tab content, directory, roster, settings,
// invite toasts, dialogs). If anything inside throws during render,
// this catches it and renders a tiny inline fallback instead of letting the
// exception bubble up and unmount the entire (transparent) chat overlay.
// A guild-feature bug must NEVER take down chat.
class GuildErrorBoundary extends React.Component<
  { children: React.ReactNode; fallback?: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { children: React.ReactNode; fallback?: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }
  componentDidCatch(error: unknown, info: unknown) {
    // Log but never rethrow — the overlay must keep rendering.
    // eslint-disable-next-line no-console
    console.error('[GuildErrorBoundary] guild UI threw — contained:', error, info);
  }
  render() {
    if (this.state.hasError) {
      return this.props.fallback ?? (
        <div style={{
          padding: '10px 12px', fontSize: '10px', opacity: 0.6,
          fontFamily: 'inherit',
        }}>
          Guild unavailable
        </div>
      );
    }
    return this.props.children;
  }
}

// ── Wiki thumbnail helper (autocomplete rows) ──────────────────────────────────
// wikiKindIcon / wikiKindLabel / wikiKindColor are now derived from WIKI_KINDS above.

// Loads the entry thumbnail; falls back to a per-category glyph when there is no
// image or it fails to load (so the autocomplete never shows a bare "?").
function WikiAcThumb({ url, kind, primaryColor }: { url: string | null; kind: string | null; primaryColor: string }) {
  const [err, setErr] = React.useState(false);
  if (!url || err) {
    return <span title={kind || undefined} style={{ fontSize: '13px', lineHeight: 1, color: hexAlpha(primaryColor, 0.7) }}>{wikiKindIcon(kind)}</span>;
  }
  return (
    <img
      src={resolveMediaUrl(url)} alt=""
      onError={() => setErr(true)}
      style={{ width: '28px', height: '24px', objectFit: 'contain', background: 'transparent', display: 'block' }}
    />
  );
}

// Per-category SVG icon for CAMP items (no emoji, icons only).
function campCategoryIcon(category: string | null | undefined): React.ReactNode {
  const c = (category || '').toLowerCase();
  if (c.includes('structure') || c.includes('wall') || c.includes('floor') || c.includes('roof')) {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
        <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        <polyline points="9 22 9 12 15 12 15 22" />
      </svg>
    );
  }
  if (c.includes('furniture') || c.includes('decor') || c.includes('display')) {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
        <rect x="3" y="10" width="18" height="4" rx="1" />
        <line x1="5" y1="14" x2="5" y2="20" />
        <line x1="19" y1="14" x2="19" y2="20" />
        <line x1="3" y1="10" x2="3" y2="7" />
        <line x1="21" y1="10" x2="21" y2="7" />
      </svg>
    );
  }
  if (c.includes('craft') || c.includes('station') || c.includes('workbench')) {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
        <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
      </svg>
    );
  }
  if (c.includes('power') || c.includes('generator') || c.includes('electric')) {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
        <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
      </svg>
    );
  }
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
      <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

// Thumbnail for CAMP autocomplete rows — image with per-category icon fallback.
function CampAcThumb({ url, category, primaryColor }: { url: string | null; category: string | null; primaryColor: string }) {
  const [err, setErr] = React.useState(false);
  if (!url || err) {
    return <span title={category || undefined} style={{ fontSize: '13px', lineHeight: 1, color: hexAlpha(primaryColor, 0.7) }}>{campCategoryIcon(category)}</span>;
  }
  return (
    <img
      src={resolveMediaUrl(url)} alt=""
      onError={() => setErr(true)}
      style={{ width: '28px', height: '24px', objectFit: 'contain', background: 'transparent', display: 'block' }}
    />
  );
}

// ── Wiki types ────────────────────────────────────────────────────────────────

// must match backend backend/src/services/wikiCatalogService.ts WikiSearchResult
interface WikiSearchResult {
  id: string;
  wikiTitle: string;
  name: string;
  kind: string | null;
  thumbnailUrl: string | null;
  score: number;
}

// must match backend backend/src/services/wikiCatalogService.ts WikiEntryImage
interface WikiEntryImage {
  url: string;
  aspect: string | null;
  isMap: boolean;
  width: number | null;
  height: number | null;
}

// must match backend backend/src/services/wikiCatalogService.ts WikiEntryResult
interface WikiEntry {
  id: string;
  wikiTitle: string;
  name: string;
  kind: string | null;
  fields: Record<string, string>;
  imageUrl: string | null;       // back-compat: equals images[0]?.url
  imageAspect: 'ultrawide' | 'portrait' | 'square' | 'unknown' | null;
  imageMime: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  images: WikiEntryImage[];      // primary first (position/order 0 first); maps have isMap=true
  // Each location row is an array of segments; a segment with `title` is a link
  // to that location's wiki page (only the name is a hyperlink, not the line).
  locations: WikiLocationSegment[][];
  articleUrl: string;
  attribution: string;
  campData?: CampMatch[];
  isStale?: boolean;
}

interface WikiLocationSegment {
  text: string;
  title?: string;
}

// must match backend backend/src/services/campService.ts CampMatch
interface CampMatch {
  id: string;
  name: string;
  category: string;
  subCategory: string;
  budgetCost: number | null;  // nullable — guard before .toFixed()/numeric use
  plan: string | null;
  sourceLabel: string | null;
  imageUrl: string | null;
  atomPrice?: number | null;
  atomBundle?: string | null;
}

/**
 * WIKI_KINDS — consolidated per-kind metadata (color, icon, label, fields).
 * Field lists must match backend/src/services/wikiCatalogService.ts KIND_FIELDS.
 */
interface WikiKindDef {
  color: string;
  /** Autocomplete row icon (glyph or SVG node). */
  icon: React.ReactNode;
  label: string;
  /** Infobox field allow-list (ordered by importance). */
  fields: string[] | null;
}

const WIKI_KINDS: Record<string, WikiKindDef> = {
  weapon: {
    color: '#FF8C42', icon: '⚔', label: 'WEAPON',
    fields: ['type','class','level','base type','damage','attack time','fire rate','range','accuracy','crit','ap used','projectiles','ammo','clip size','reload time','draw','sight','bash','block','stagger','speed','sound level','special','effects','perk mod','perk dmg','perk repair','perk leg','perk sneak','perk pen','modifiers','repair','craft','scrap','weight','value','plan','formid'],
  },
  armor: {
    color: '#4FC3F7', icon: '⛨', label: 'ARMOR',
    fields: ['type','class','dr','er','rr','resist','physical resistance','energy resistance','radiation resistance','variants','slots','effects','perks','weight','value','plan','formid'],
  },
  creature: {
    color: '#EF9A9A', icon: '☣', label: 'CREATURE',
    fields: ['type','class','level','variants','hp','xp','drops','perks','affiliation','quests','weakness','events','location','locations','formid'],
  },
  item: {
    color: '#A5D6A7', icon: '◆', label: 'ITEM',
    fields: ['type','effect','effects','duration','hunger','thirst','rads','modifies','mod slot','components','weight','value','food','component of','quests','disease','spoil','formid'],
  },
  perk: {
    color: '#CE93D8', icon: '★', label: 'PERK',
    fields: ['effects','equip cost','unlocked','race(s)','editor id','form id','type','requires'],
  },
  location: {
    color: '#80CBC4', icon: '⚑', label: 'LOCATION',
    fields: ['type','part of','factions','creatures','robots','quests','leaders','owners','terminal','refid','cell name','map marker','edid'],
  },
  character: {
    color: '#F48FB1', icon: '☻', label: 'CHARACTER',
    fields: ['race','role','class','level','gender','affiliation','factions','location','actor','aggression','refid','formid'],
  },
  currency: {
    color: '#DCE775', icon: '¤', label: 'CURRENCY',
    fields: ['uses','type','value','weight','tradeable','max','requirements','edid','formid'],
  },
  plan: {
    color: '#FFCA6B',
    icon: (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
        <line x1="8" y1="13" x2="16" y2="13" />
        <line x1="8" y1="17" x2="13" y2="17" />
      </svg>
    ),
    label: 'PLAN',
    fields: ['unlocks','unlock types','value','value type','tradeable','weight','locations','formid'],
  },
  quest: {
    color: '#9FA8DA', icon: '※', label: 'QUEST',
    fields: ['type','location','given by','reward','related','leads to','previous','baddies','other npcs','formid'],
  },
  mutation: {
    color: '#B2DFDB', icon: 'ψ', label: 'MUTATION',
    fields: ['effects pos', 'effects neg', 'serum', 'suppressed by', 'formid'],
  },
  world_object: {
    color: '#D7CCC8', icon: '⌂', label: 'WORLD OBJECT',
    fields: ['type','location','edid','formid','learned by','components','objecttype','shelter','workshop','use','used for','perk'],
  },
  faction: {
    color: '#FFF176', icon: '⚐', label: 'FACTION',
    fields: ['type', 'status', 'leader', 'founded by', 'headquarters', 'members', 'divisions', 'locations', 'parent', 'related', 'formid'],
  },
  ammo: {
    color: '#FFAB91', icon: '⁌', label: 'AMMO',
    fields: ['item name', 'weight', 'value', 'edid', 'formid', 'item name2', 'weight2', 'value2', 'edid2', 'formid2'],
  },
  radio_station: {
    color: '#C5CAE9', icon: '⊚', label: 'RADIO STATION',
    fields: ['origin', 'range', 'quests', 'refid'],
  },
  other: {
    color: '#B0BEC5', icon: '◈', label: 'OTHER',
    fields: null,
  },
};

function wikiKindColor(kind: string | null | undefined): string {
  if (!kind) return WIKI_KINDS.other.color;
  return (WIKI_KINDS[kind.toLowerCase()] ?? WIKI_KINDS.other).color;
}

function wikiKindIcon(kind: string | null | undefined): React.ReactNode {
  if (!kind) return WIKI_KINDS.other.icon;
  return (WIKI_KINDS[kind.toLowerCase()] ?? WIKI_KINDS.other).icon;
}

function wikiKindLabel(kind: string | null | undefined): string {
  if (!kind) return WIKI_KINDS.other.label;
  return (WIKI_KINDS[kind.toLowerCase()] ?? WIKI_KINDS.other).label;
}

function wikiArticleUrl(wikiTitle: string): string {
  return `https://fallout.wiki/wiki/${encodeURIComponent(wikiTitle.replace(/ /g, '_'))}`;
}

function wikiImageMaxHeight(aspect: WikiEntry['imageAspect']): number {
  if (aspect === 'ultrawide') return 72;
  if (aspect === 'portrait')  return 200;
  if (aspect === 'square')    return 160;
  return 140;
}

function wikiStatRows(entry: WikiEntry): { key: string; label: string; value: string }[] {
  const fields = (WIKI_KINDS[entry.kind?.toLowerCase() ?? ''] ?? WIKI_KINDS.other).fields;
  const ib = entry.fields ?? {};
  if (!fields) {
    return Object.entries(ib).slice(0, 14).map(([k, v]) => ({ key: k, label: k.replace(/_/g, ' '), value: String(v) }));
  }
  const rows: { key: string; label: string; value: string }[] = [];
  for (const k of fields) {
    // entry.fields keys are space-normalized server-side; accept either form.
    const v = ib[k] ?? ib[k.replace(/_/g, ' ')];
    if (v && String(v).trim()) {
      let value = String(v).trim();
      // Caps is the currency — label the value field clearly.
      if (k === 'value' && /^[\d,]+$/.test(value)) value = `${value} caps`;
      rows.push({ key: k, label: k.replace(/_/g, ' '), value });
    }
  }
  return rows;
}

// ── WikiPanel component ────────────────────────────────────────────────────────

interface WikiPanelProps {
  theme: WebTheme;
  chromeBgAlpha: number;
  primaryColor: string;
  isPublicMode: boolean;
  onClose: () => void;
  initialTerm?: string;
  /**
   * When true, `initialTerm` is treated as an exact `wikiTitle` — the panel
   * calls `doFetchEntry` only and never falls back to fuzzy `fetchBestMatch`.
   * Use this for wiki-share embed clicks where `wikiTitle` is the canonical
   * stored title, so a "(Fallout 76)" suffix cannot fuzzy-match a wrong article
   * (e.g. "SOAP (Fallout 76)" mis-hitting "Fallout 76 Railways").
   */
  exactTitle?: boolean;
  onShareToChat: (entry: WikiEntry, channelId: string) => Promise<void>;
  /** The caller's guild, offered as a share target (sent as guild chat). */
  myGuild: { id: string; name: string } | null;
}

// Channel options for the Share modal — FO76 built-in subs (no Main channel).
const WIKI_SHARE_CHANNELS: { id: string; label: string }[] = [
  { id: '00000000-0000-0000-0000-000000000005', label: 'General' },
  { id: '00000000-0000-0000-0000-000000000002', label: 'Trade' },
  { id: '00000000-0000-0000-0000-000000000003', label: 'Events' },
  { id: '00000000-0000-0000-0000-000000000004', label: 'Raids' },
];

function WikiPanel({
  theme, chromeBgAlpha, primaryColor, isPublicMode, onClose, initialTerm, exactTitle = false, onShareToChat, myGuild,
}: WikiPanelProps) {
  const { panelBg, chromeBg, borderCol, dimText } = deriveThemeTokens(theme, primaryColor, chromeBgAlpha);
  const glowEnabled = theme.glowEnabled;
  const ff        = theme.fontFamily;

  type PanelState = 'loading' | 'success' | 'no-infobox' | 'error' | 'not-found';
  const [panelState, setPanelState] = React.useState<PanelState>('loading');
  const [entry, setEntry] = React.useState<WikiEntry | null>(null);
  const [errorMsg, setErrorMsg] = React.useState<string>('');
  const [history, setHistory] = React.useState<string[]>([]);
  const [imgError, setImgError] = React.useState(false);
  const [imgLoaded, setImgLoaded] = React.useState(false);
  const [imgRetry, setImgRetry] = React.useState(0);
  const [shareState, setShareState] = React.useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [shareModalOpen, setShareModalOpen] = React.useState(false);
  const [shareTargetId, setShareTargetId] = React.useState<string>(WIKI_SHARE_CHANNELS[0].id);
  const [copyFlashWiki, setCopyFlashWiki] = React.useState(false);
  const [carouselIdx, setCarouselIdx] = React.useState(0);
  // Image lightbox (click-to-expand fills the panel; scroll-wheel zooms at cursor).
  const [expandedImage, setExpandedImage] = React.useState<string | null>(null);
  const [zoom, setZoom] = React.useState(1);
  const [pan, setPan] = React.useState({ x: 0, y: 0 });
  const dragRef = React.useRef<{ mx: number; my: number; px: number; py: number } | null>(null);
  const draggedRef = React.useRef(false); // true once a press has moved — so drag ≠ click
  const closeLightbox = React.useCallback(() => { setExpandedImage(null); setZoom(1); setPan({ x: 0, y: 0 }); }, []);
  const [locationFocusIdx, setLocationFocusIdx] = React.useState(-1);
  // Roving focus index across panel interactive targets (-1 = none).
  const [panelFocusIdx, setPanelFocusIdx] = React.useState(-1);
  const lastTermRef = React.useRef<string>('');

  const doFetchEntry = React.useCallback(async (title: string): Promise<boolean> => {
    try {
      const res = await fetch(`/api/wiki/entry/${encodeURIComponent(title)}`);
      if (res.status === 404) { setPanelState('not-found'); return false; }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const e: WikiEntry = json.data;
      setEntry(e);
      const hasFields = e.fields && Object.keys(e.fields).length > 0;
      setPanelState(hasFields ? 'success' : 'no-infobox');
      return true;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lookup failed');
      setPanelState('error');
      return false;
    }
  }, []);

  const fetchEntry = React.useCallback(async (title: string, pushHistory = false) => {
    setPanelState('loading');
    setErrorMsg('');
    setImgError(false);
    setImgLoaded(false);
    setImgRetry(0);
    setCarouselIdx(0);
    setShareState('idle');
    if (pushHistory) {
      setEntry(prev => {
        if (prev?.wikiTitle) setHistory(h => [...h, prev.wikiTitle].slice(-10));
        return prev;
      });
    }
    setEntry(null);
    await doFetchEntry(title);
  }, [doFetchEntry]);

  const fetchBestMatch = React.useCallback(async (term: string) => {
    lastTermRef.current = term;
    setPanelState('loading');
    setEntry(null);
    setErrorMsg('');
    setImgError(false);
    setImgLoaded(false);
    setImgRetry(0);
    setCarouselIdx(0);
    setShareState('idle');
    try {
      const res = await fetch(`/api/wiki/search?q=${encodeURIComponent(term)}&limit=1`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const results: WikiSearchResult[] = json.data ?? [];
      if (results.length === 0) { setPanelState('not-found'); return; }
      await doFetchEntry(results[0].wikiTitle);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lookup failed');
      setPanelState('error');
    }
  }, [doFetchEntry]);

  // Navigate to a new entry, pushing the current entry onto the history stack.
  const navigate = React.useCallback((title: string) => {
    setLocationFocusIdx(-1);
    setPanelFocusIdx(-1);
    fetchEntry(title, true);
  }, [fetchEntry]);

  React.useEffect(() => {
    if (!initialTerm) return;
    lastTermRef.current = initialTerm;
    (async () => {
      // initialTerm is an exact entry name (AC selection) or a typed term.
      // Try a DIRECT entry fetch first (resolves by name, case-insensitive) and
      // only fall back to fuzzy best-match for partial/typo terms. This avoids
      // ever fuzzy-searching a "(Fallout 76)" wiki title (which mis-hits
      // "Fallout 76 railways") and is what makes a repeat /wiki swap to the
      // newly-typed entry instead of a stale fuzzy result.
      //
      // When exactTitle=true (wiki-share embed click), the caller has the canonical
      // stored wikiTitle — never fuzzy-search it, since "(Fallout 76)" in the title
      // would hit the wrong article if doFetchEntry returns 404 for any reason.
      const ok = await doFetchEntry(initialTerm);
      if (!ok && !exactTitle) await fetchBestMatch(initialTerm);
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Build the image list for carousel: prefer entry.images; fallback to single-item list from imageUrl.
  // Defined early so focusTargets useMemo can reference carouselImages.length.
  const carouselImages: WikiEntryImage[] = React.useMemo(() => {
    if (!entry) return [];
    if (entry.images && entry.images.length > 0) {
      // For LOCATIONS, always lead with the map image (that's the most useful
      // view of a place). Stable: keeps relative order within maps / non-maps.
      if (entry.kind === 'location' && entry.images.some(i => i.isMap)) {
        return [...entry.images.filter(i => i.isMap), ...entry.images.filter(i => !i.isMap)];
      }
      return entry.images;
    }
    const fb = entry.imageUrl;
    if (fb) return [{ url: fb, aspect: entry.imageAspect, isMap: false, width: null, height: null }];
    return [];
  }, [entry]);

  // ── Roving-focus target list ─────────────────────────────────────────────────
  // Computed from current state. Each entry has a string id and an action fn.
  // The carousel prev/next/dot targets are tagged so Left/Right cycle the carousel
  // instead of moving the focus ring.
  type FocusTarget = {
    id: string;
    isCarousel?: boolean;
    action: () => void;
  };

  // Flatten locations into renderable rows + a flat list of linkable location
  // titles. Only segments with a `title` are links (just the place name).
  const { locationRows, locationLinks } = React.useMemo(() => {
    const links: string[] = [];
    const rows = (entry?.locations ?? []).map((row) => {
      const segs = Array.isArray(row) ? row : [{ text: String(row) } as WikiLocationSegment];
      return segs.map((seg) => {
        const s = (typeof seg === 'string' ? { text: seg } : seg) as WikiLocationSegment;
        const text = String(s?.text ?? '');
        const title = s && typeof s === 'object' && s.title ? String(s.title) : undefined;
        if (title) { const linkIdx = links.length; links.push(title); return { text, title, linkIdx }; }
        return { text, linkIdx: undefined as number | undefined };
      });
    });
    return { locationRows: rows, locationLinks: links };
  }, [entry]);

  const focusTargets: FocusTarget[] = React.useMemo(() => {
    const targets: FocusTarget[] = [];
    // Chrome bar (back button removed — Backspace still navigates back)
    targets.push({ id: 'close', action: () => onClose() });
    // Carousel controls (only when >1 image)
    if (carouselImages.length > 1) {
      targets.push({ id: 'carousel-prev', isCarousel: true, action: () => { setCarouselIdx(i => (i - 1 + carouselImages.length) % carouselImages.length); setImgError(false); setImgLoaded(false); setImgRetry(0); } });
      for (let di = 0; di < carouselImages.length; di++) {
        const dotIdx = di;
        targets.push({ id: `carousel-dot-${dotIdx}`, isCarousel: true, action: () => { setCarouselIdx(dotIdx); setImgError(false); setImgLoaded(false); setImgRetry(0); } });
      }
      targets.push({ id: 'carousel-next', isCarousel: true, action: () => { setCarouselIdx(i => (i + 1) % carouselImages.length); setImgError(false); setImgLoaded(false); setImgRetry(0); } });
    }
    // Action buttons (only when entry loaded)
    if (entry && (panelState === 'success' || panelState === 'no-infobox')) {
      if (!isPublicMode) targets.push({ id: 'share', action: () => handleShare() });
      targets.push({ id: 'view-article', action: () => handleViewArticle() });
      targets.push({ id: 'copy-link', action: () => handleCopyLink() });
    }
    // Location links — one focus target per actual location-name link.
    locationLinks.forEach((title, li) => {
      targets.push({ id: `loc-${li}`, action: () => navigate(title) });
    });
    return targets;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry, panelState, history.length, carouselImages.length, isPublicMode, locationLinks]);

  // Keep panelFocusIdx in bounds when targets list changes.
  React.useEffect(() => {
    setPanelFocusIdx(i => (i >= focusTargets.length ? -1 : i));
  }, [focusTargets.length]);

  // Sync locationFocusIdx with panelFocusIdx so location rows show the highlight.
  React.useEffect(() => {
    const target = panelFocusIdx >= 0 ? focusTargets[panelFocusIdx] : null;
    if (target?.id.startsWith('loc-')) {
      const locIdx = parseInt(target.id.slice(4), 10);
      setLocationFocusIdx(locIdx);
    } else {
      setLocationFocusIdx(-1);
    }
  }, [panelFocusIdx, focusTargets]);

  React.useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // The share modal owns the keyboard while it's open.
      if (shareModalOpen) return;
      // The expanded-image lightbox is modal: Esc/Delete/Backspace close it.
      if (expandedImage) {
        if (e.key === 'Escape' || e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); e.stopPropagation(); closeLightbox(); }
        return;
      }
      // Are we actively editing text? (don't hijack Backspace/Delete then)
      const ae = document.activeElement as HTMLElement | null;
      const typing = !!ae && (ae.isContentEditable || ae instanceof HTMLInputElement || ae instanceof HTMLTextAreaElement)
        && (((ae as HTMLInputElement).value ?? ae.textContent ?? '').length > 0);

      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); return; }
      if (typing) return;

      // Delete → close the wiki window (intercept the overlay's hide binding).
      if (e.key === 'Delete') { e.preventDefault(); e.stopPropagation(); onClose(); return; }
      // Backspace → go back a page.
      if (e.key === 'Backspace' && history.length > 0) { e.preventDefault(); e.stopPropagation(); goBack(); return; }

      // Tab → move focus ring forward (shift+tab = backward).
      if (e.key === 'Tab' && focusTargets.length > 0) {
        e.preventDefault();
        setPanelFocusIdx(i => {
          if (e.shiftKey) return i <= 0 ? focusTargets.length - 1 : i - 1;
          return i >= focusTargets.length - 1 ? 0 : i + 1;
        });
        return;
      }

      // ArrowDown / ArrowUp → move focus ring through all targets.
      if (e.key === 'ArrowDown' && focusTargets.length > 0) {
        e.preventDefault();
        setPanelFocusIdx(i => i >= focusTargets.length - 1 ? 0 : i + 1);
        return;
      }
      if (e.key === 'ArrowUp' && focusTargets.length > 0) {
        e.preventDefault();
        setPanelFocusIdx(i => i <= 0 ? focusTargets.length - 1 : i - 1);
        return;
      }

      // ArrowLeft / ArrowRight:
      //   • When current focus is on a carousel target → cycle carousel images.
      //   • Otherwise → move focus ring (same as Up/Down but horizontal feel).
      const currentTarget = panelFocusIdx >= 0 ? focusTargets[panelFocusIdx] : null;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (currentTarget?.isCarousel && entry) {
          // Cycle the carousel.
          const imgCount = carouselImages.length;
          if (imgCount > 1) {
            e.preventDefault();
            if (e.key === 'ArrowLeft') {
              setCarouselIdx(i => (i - 1 + imgCount) % imgCount);
            } else {
              setCarouselIdx(i => (i + 1) % imgCount);
            }
            setImgError(false); setImgLoaded(false); setImgRetry(0);
          }
        } else if (focusTargets.length > 0) {
          // Move the focus ring left/right.
          e.preventDefault();
          if (e.key === 'ArrowLeft') {
            setPanelFocusIdx(i => i <= 0 ? focusTargets.length - 1 : i - 1);
          } else {
            setPanelFocusIdx(i => i >= focusTargets.length - 1 ? 0 : i + 1);
          }
        }
        return;
      }

      // Enter → activate focused target.
      if (e.key === 'Enter' && panelFocusIdx >= 0 && panelFocusIdx < focusTargets.length) {
        e.preventDefault();
        focusTargets[panelFocusIdx].action();
        return;
      }
    };
    // Capture phase so we intercept Delete/Backspace before the overlay's global keybinds.
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [onClose, entry, history, navigate, focusTargets, panelFocusIdx, carouselImages, shareModalOpen, expandedImage, closeLightbox]); // eslint-disable-line react-hooks/exhaustive-deps

  // Close the lightbox whenever the open entry changes (navigation / Back).
  React.useEffect(() => { closeLightbox(); }, [entry?.id, closeLightbox]);

  function goBack() {
    if (history.length === 0) return;
    const prev = history[history.length - 1];
    setHistory(h => h.slice(0, -1));
    setLocationFocusIdx(-1);
    setPanelFocusIdx(-1);
    fetchEntry(prev);
  }

  function handleShare() {
    if (!entry) return;
    setShareTargetId(WIKI_SHARE_CHANNELS[0].id);
    setShareModalOpen(true);
  }

  async function confirmShare() {
    if (!entry) return;
    setShareModalOpen(false);
    setShareState('sending');
    try {
      await onShareToChat(entry, shareTargetId);
      setShareState('sent');
      setTimeout(() => setShareState('idle'), 3000);
    } catch {
      setShareState('error');
      setTimeout(() => setShareState('idle'), 3000);
    }
  }

  // Flat option list for the share target picker (channels + a separator + guild).
  const shareOptions = React.useMemo(() => {
    const opts: { id: string; label: string; selectable: boolean }[] =
      WIKI_SHARE_CHANNELS.map(ch => ({ id: ch.id, label: ch.label, selectable: true }));
    if (myGuild) {
      opts.push({ id: '__sep__', label: '── Your Guild ──', selectable: false });
      opts.push({ id: myGuild.id, label: myGuild.name, selectable: true });
    }
    return opts;
  }, [myGuild]);

  // Full keyboard control of the share modal: ↑↓ move, Enter share, Esc/Del close.
  React.useEffect(() => {
    if (!shareModalOpen) return;
    const selectable = shareOptions.filter(o => o.selectable);
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); e.stopPropagation();
        const idx = selectable.findIndex(o => o.id === shareTargetId);
        const next = e.key === 'ArrowDown'
          ? selectable[(idx + 1) % selectable.length]
          : selectable[(idx - 1 + selectable.length) % selectable.length];
        if (next) setShareTargetId(next.id);
      } else if (e.key === 'Enter') {
        e.preventDefault(); e.stopPropagation(); confirmShare();
      } else if (e.key === 'Escape' || e.key === 'Delete') {
        e.preventDefault(); e.stopPropagation(); setShareModalOpen(false);
      }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shareModalOpen, shareOptions, shareTargetId]);

  // While the Share-to-Chat modal is open, pin the overlay fully interactive so
  // its options are clickable (the modal is a document.body portal, outside the
  // auto-click-through region) — and so the pass-through click that would blur +
  // auto-hide the overlay can't happen. Same mechanism settings/onboarding use.
  React.useEffect(() => {
    const br = (window as any).relayBridge;
    try { br?.setModalInteractive?.(shareModalOpen); } catch { /* web/no-bridge */ }
    return () => { try { br?.setModalInteractive?.(false); } catch { /* noop */ } };
  }, [shareModalOpen]);

  function handleViewArticle() {
    if (!entry) return;
    openUrl(wikiArticleUrl(entry.wikiTitle));
  }

  function handleCopyLink() {
    if (!entry) return;
    const url = wikiArticleUrl(entry.wikiTitle);
    if ((window as any).relayBridge?.writeClipboard) {
      (window as any).relayBridge.writeClipboard(url);
    } else if (navigator.clipboard) {
      navigator.clipboard.writeText(url).catch(() => {});
    } else {
      const ta = document.createElement('textarea');
      ta.value = url; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
    }
    setCopyFlashWiki(true);
    setTimeout(() => setCopyFlashWiki(false), 2000);
  }

  const btnStyle: React.CSSProperties = {
    minHeight: 0, boxSizing: 'border-box', padding: '4px 12px',
    fontSize: '10px', fontFamily: ff, background: 'transparent',
    border: `1px solid ${hexAlpha(primaryColor, 0.4)}`,
    color: primaryColor, cursor: 'pointer', letterSpacing: '0.05em',
    textShadow: glowEnabled ? `0 0 4px ${hexAlpha(primaryColor, 0.5)}` : 'none',
  };

  // Returns extra style for a button when it's the roving-focus target.
  const focusedStyle = (targetId: string): React.CSSProperties => {
    const idx = focusTargets.findIndex(t => t.id === targetId);
    if (idx < 0 || panelFocusIdx !== idx) return {};
    return {
      outline: `2px solid ${primaryColor}`,
      outlineOffset: '1px',
      background: hexAlpha(primaryColor, 0.12),
    };
  };

  const safeCarouselIdx = carouselImages.length > 0 ? Math.min(carouselIdx, carouselImages.length - 1) : 0;
  const currentCarouselImage = carouselImages[safeCarouselIdx] ?? null;
  const maxImgH = wikiImageMaxHeight((currentCarouselImage?.aspect as WikiEntry['imageAspect']) ?? entry?.imageAspect ?? null);

  // Fills the chat feed area (the input box stays visible below); not a portal.
  return (
    <>
    <div
      style={{
        flex: 1, minHeight: 0, position: 'relative',
        background: panelBg,
        display: 'flex', flexDirection: 'column', fontFamily: ff,
      }}
    >
        {/* Image lightbox — fills the panel frame; scroll to zoom at cursor, drag to pan. */}
        {expandedImage && (
          <div
            style={{ position: 'absolute', inset: 0, zIndex: 60, background: 'rgba(0,0,0,0.93)', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', cursor: dragRef.current ? 'grabbing' : 'grab' }}
            onWheel={(e) => {
              e.preventDefault();
              const rect = e.currentTarget.getBoundingClientRect();
              const mx = e.clientX - rect.left - rect.width / 2;
              const my = e.clientY - rect.top - rect.height / 2;
              const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2;
              const nz = Math.min(8, Math.max(1, zoom * factor));
              const ratio = nz / zoom;
              // Zoom toward the cursor; keep the dragged position (no snap-back).
              setPan({ x: mx - (mx - pan.x) * ratio, y: my - (my - pan.y) * ratio });
              setZoom(nz);
            }}
            // Drag to pan at ANY zoom — image can be pulled out of frame and stays put.
            onMouseDown={(e) => { dragRef.current = { mx: e.clientX, my: e.clientY, px: pan.x, py: pan.y }; draggedRef.current = false; }}
            onMouseMove={(e) => {
              const d = dragRef.current; if (!d) return;
              if (Math.abs(e.clientX - d.mx) > 3 || Math.abs(e.clientY - d.my) > 3) draggedRef.current = true;
              setPan({ x: d.px + (e.clientX - d.mx), y: d.py + (e.clientY - d.my) });
            }}
            onMouseUp={() => { dragRef.current = null; }}
            onMouseLeave={() => { dragRef.current = null; }}
            onClick={(e) => { if (e.target === e.currentTarget && !draggedRef.current) closeLightbox(); }}
          >
            <img
              src={resolveMediaUrl(expandedImage)}
              alt={entry?.name || ''}
              draggable={false}
              style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, transition: dragRef.current ? 'none' : 'transform 0.08s ease-out', userSelect: 'none' }}
            />
            {/* Close — same top-right position as the panel's chrome ✕ */}
            <button
              onClick={(e) => { e.stopPropagation(); closeLightbox(); }}
              title="Close image"
              style={{ ...btnStyle, position: 'absolute', top: '8px', right: '12px', padding: '3px 8px', fontSize: '12px', zIndex: 61 }}
            >&#10005;</button>
            <div style={{ position: 'absolute', bottom: '6px', left: 0, right: 0, textAlign: 'center', fontSize: '9px', letterSpacing: '0.04em', color: hexAlpha(primaryColor, 0.45), pointerEvents: 'none' }}>
              scroll to zoom · drag to pan · ✕ to close
            </div>
          </div>
        )}
        {/* Chrome bar — compact single row (no back button; Backspace goes back). */}
        <div style={{
          background: chromeBg, borderBottom: `1px solid ${borderCol}`,
          padding: '3px 10px', display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0,
        }}>
          <button
            onClick={() => openUrl('https://fallout.wiki')}
            title="Open the Fallout Wiki home page"
            style={{
              flex: 1, display: 'flex', alignItems: 'baseline', justifyContent: 'center', gap: '6px',
              cursor: 'pointer', background: 'transparent', border: 'none', fontFamily: ff, lineHeight: 1, minWidth: 0,
              padding: 0, minHeight: 0, // override the global 44px touch-target min-height
            }}
          >
            <span style={{
              fontSize: '11px', fontWeight: 'bold', color: primaryColor, letterSpacing: '0.1em', whiteSpace: 'nowrap',
              textShadow: glowEnabled ? `0 0 6px ${hexAlpha(primaryColor, 0.6)}` : 'none',
            }}>&#9672; FALLOUT WIKI &#8599;</span>
            <span style={{ fontSize: '8px', color: hexAlpha(theme.secondaryColor, 0.45), letterSpacing: '0.03em', whiteSpace: 'nowrap' }}>&middot; CC-BY-SA 3.0</span>
          </button>
          <button onClick={onClose} title="Close" style={{ ...btnStyle, padding: '1px 7px', fontSize: '11px', ...focusedStyle('close') }}>&#10005;</button>
        </div>

        {/* Body */}
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
          {panelState === 'loading' && (
            <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '40px', flexDirection: 'column', gap: '12px' }}>
              <div style={{
                width: '24px', height: '24px', border: `2px solid ${hexAlpha(primaryColor, 0.3)}`,
                borderTop: `2px solid ${primaryColor}`, borderRadius: '50%',
                animation: 'fcm-spin 0.8s linear infinite',
              }} />
              <span style={{ fontSize: '11px', color: dimText, letterSpacing: '0.06em' }}>LOOKING UP…</span>
            </div>
          )}
          {panelState === 'not-found' && (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '32px 20px', gap: '12px' }}>
              <div style={{ fontSize: '28px', opacity: 0.4, color: dimText }}>?</div>
              <div style={{ fontSize: '13px', color: dimText, textAlign: 'center' }}>Entry not found in the catalog.</div>
              <button onClick={onClose} style={btnStyle}>CLOSE</button>
            </div>
          )}
          {panelState === 'error' && (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '32px 20px', gap: '12px' }}>
              <div style={{ fontSize: '11px', color: '#FF6060', textAlign: 'center' }}>{errorMsg || 'Lookup failed'}</div>
              <button onClick={() => lastTermRef.current ? fetchBestMatch(lastTermRef.current) : (entry ? fetchEntry(entry.wikiTitle) : onClose())} style={btnStyle}>RETRY</button>
            </div>
          )}
          {(panelState === 'success' || panelState === 'no-infobox') && entry && (
            <>
              {/* Header */}
              <div style={{ padding: '12px 14px 8px', borderBottom: `1px solid ${hexAlpha(primaryColor, 0.12)}` }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{
                    fontSize: '15px', fontWeight: 'bold', color: primaryColor, flex: 1, minWidth: 0,
                    wordBreak: 'break-word',
                    textShadow: glowEnabled ? `0 0 6px ${hexAlpha(primaryColor, 0.5)}` : 'none',
                  }}>{entry.name}</span>
                  {entry.kind && (
                    <span style={{
                      flexShrink: 0, fontSize: '9px', letterSpacing: '0.08em', fontWeight: 'bold',
                      padding: '2px 6px', border: `1px solid ${primaryColor}`,
                      color: primaryColor, background: hexAlpha(primaryColor, 0.1),
                    }}>{wikiKindLabel(entry.kind)}</span>
                  )}
                </div>
              </div>
              {/* Image / Carousel */}
              {carouselImages.length > 0 && currentCarouselImage && (
                <div style={{
                  padding: '10px 14px', borderBottom: `1px solid ${hexAlpha(primaryColor, 0.08)}`,
                  background: 'transparent',
                }}>
                  {/* Image display with MAP badge */}
                  {/* Reserved, stable height so cycling images never resizes/flashes the layout. */}
                  <div style={{ position: 'relative', display: 'flex', justifyContent: 'center', alignItems: 'center', height: `${maxImgH}px`, transition: 'height 0.15s ease' }}>
                    {!imgError && (
                      <img
                        key={currentCarouselImage.url + '#' + imgRetry}
                        src={resolveMediaUrl(currentCarouselImage.url) + (imgRetry ? `?r=${imgRetry}` : '')} alt={entry.name}
                        onLoad={() => setImgLoaded(true)}
                        onError={() => {
                          // Don't latch on the first failure — retry a couple times
                          // (handles transient proxy/cache races) before giving up.
                          if (imgRetry < 2) setTimeout(() => setImgRetry(r => r + 1), 400);
                          else setImgError(true);
                        }}
                        onClick={() => currentCarouselImage && setExpandedImage(currentCarouselImage.url)}
                        title="Click to expand"
                        style={{
                          maxHeight: '100%', maxWidth: '100%',
                          objectFit: 'contain', background: 'transparent', cursor: 'zoom-in',
                          opacity: imgLoaded ? 1 : 0, transition: 'opacity 0.18s ease',
                        }}
                      />
                    )}
                    {!imgLoaded && !imgError && (
                      <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
                        <div style={{ width: '16px', height: '16px', border: `2px solid ${hexAlpha(primaryColor, 0.3)}`, borderTop: `2px solid ${primaryColor}`, borderRadius: '50%', animation: 'fcm-spin 0.8s linear infinite' }} />
                      </div>
                    )}
                    {imgError && (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px', opacity: 0.5 }}>
                        <span style={{ fontSize: '20px', color: dimText }}>?</span>
                        <span style={{ fontSize: '9px', color: dimText, letterSpacing: '0.06em' }}>IMAGE UNAVAILABLE</span>
                      </div>
                    )}
                    {/* MAP label — read-only indicator that this image is a map (not a button). */}
                    {currentCarouselImage.isMap && imgLoaded && !imgError && (
                      <div
                        title="This image is a map view of the location"
                        style={{
                          position: 'absolute', top: '4px', right: '4px',
                          fontSize: '8px', fontWeight: 'bold', letterSpacing: '0.08em',
                          padding: '2px 6px', background: hexAlpha(primaryColor, 0.75),
                          color: theme.backgroundColor, pointerEvents: 'none',
                          borderRadius: '3px', cursor: 'default', userSelect: 'none',
                        }}
                      >MAP</div>
                    )}
                  </div>
                  {/* Carousel controls — only when multiple images */}
                  {carouselImages.length > 1 && (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', marginTop: '8px' }}>
                      <button
                        onClick={() => { setCarouselIdx(i => (i - 1 + carouselImages.length) % carouselImages.length); setImgError(false); setImgLoaded(false); setImgRetry(0); }}
                        style={{ ...btnStyle, padding: '2px 7px', fontSize: '12px', lineHeight: 1, ...focusedStyle('carousel-prev') }}
                        aria-label="Previous image"
                      >&#8249;</button>
                      {/* Dot indicators — flexShrink:0 keeps them circular even
                          with many images (they wrap instead of squishing to ovals) */}
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center', justifyContent: 'center', maxWidth: '55%' }}>
                        {carouselImages.map((_, i) => (
                          <button
                            key={i}
                            onClick={() => { setCarouselIdx(i); setImgError(false); setImgLoaded(false); setImgRetry(0); }}
                            style={{
                              width: i === safeCarouselIdx ? '8px' : '6px',
                              height: i === safeCarouselIdx ? '8px' : '6px',
                              minWidth: 0, minHeight: 0, lineHeight: 0,
                              appearance: 'none', WebkitAppearance: 'none', display: 'block',
                              flexShrink: 0, boxSizing: 'border-box', borderRadius: '50%',
                              background: i === safeCarouselIdx ? primaryColor : hexAlpha(primaryColor, 0.3),
                              border: 'none', padding: 0, cursor: 'pointer', transition: 'all 0.15s',
                              ...focusedStyle(`carousel-dot-${i}`),
                            }}
                            aria-label={`Image ${i + 1}`}
                          />
                        ))}
                      </div>
                      <span style={{ fontSize: '9px', color: dimText, letterSpacing: '0.05em', minWidth: '32px', textAlign: 'center' }}>
                        {safeCarouselIdx + 1} / {carouselImages.length}
                      </span>
                      <button
                        onClick={() => { setCarouselIdx(i => (i + 1) % carouselImages.length); setImgError(false); setImgLoaded(false); setImgRetry(0); }}
                        style={{ ...btnStyle, padding: '2px 7px', fontSize: '12px', lineHeight: 1, ...focusedStyle('carousel-next') }}
                        aria-label="Next image"
                      >&#8250;</button>
                    </div>
                  )}
                </div>
              )}
              {/* Stats */}
              {panelState === 'success' && (
                <div style={{ padding: '8px 14px', flex: 1, display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: '16px', rowGap: '1px', alignContent: 'start' }}>
                  {wikiStatRows(entry).map(row => (
                    <div key={row.key} style={{ display: 'flex', gap: '6px', alignItems: 'baseline', padding: '2px 0', borderBottom: `1px solid ${hexAlpha(primaryColor, 0.06)}`, minWidth: 0 }}>
                      <span style={{
                        flexShrink: 0, fontSize: '9px', letterSpacing: '0.06em',
                        color: dimText, textTransform: 'uppercase',
                        fontFamily: /courier|mono/i.test(ff) ? ff : '"Courier New", monospace',
                      }}>{row.label}</span>
                      <span style={{ fontSize: '11px', color: theme.textColor, wordBreak: 'break-word', flex: 1, minWidth: 0, textAlign: 'right' }}>{row.value}</span>
                    </div>
                  ))}
                  {wikiStatRows(entry).length === 0 && (
                    <div style={{ gridColumn: '1 / -1', fontSize: '11px', color: dimText, padding: '8px 0' }}>No stat data available.</div>
                  )}
                </div>
              )}
              {panelState === 'no-infobox' && (
                <div style={{ padding: '14px', color: dimText, fontSize: '11px' }}>No stat data available for this entry.</div>
              )}
              {/* Locations */}
              {locationRows.length > 0 && (
                <div style={{ padding: '8px 14px', borderTop: `1px solid ${hexAlpha(primaryColor, 0.08)}` }}>
                  <div style={{
                    fontSize: '9px', fontWeight: 'bold', letterSpacing: '0.1em',
                    color: dimText, textTransform: 'uppercase', marginBottom: '6px',
                    fontFamily: /courier|mono/i.test(ff) ? ff : '"Courier New", monospace',
                  }}>LOCATIONS</div>
                  <ul style={{ margin: 0, padding: '0 0 0 14px', listStyle: 'disc' }}>
                    {locationRows.map((segs, i) => (
                      <li key={i} style={{
                        fontSize: '11px', wordBreak: 'break-word', overflowWrap: 'anywhere',
                        paddingBottom: '2px', lineHeight: 1.4, color: theme.textColor,
                      }}>
                        {segs.map((seg, si) => (
                          seg.linkIdx != null ? (
                            <span
                              key={si}
                              role="button"
                              tabIndex={0}
                              title={`Open ${seg.text} in the wiki`}
                              onClick={() => navigate(seg.title!)}
                              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate(seg.title!); } }}
                              onMouseEnter={() => setLocationFocusIdx(seg.linkIdx!)}
                              onMouseLeave={() => setLocationFocusIdx(-1)}
                              style={{
                                color: primaryColor, cursor: 'pointer',
                                textDecoration: 'underline', textUnderlineOffset: '2px',
                                background: locationFocusIdx === seg.linkIdx ? hexAlpha(primaryColor, 0.18) : 'transparent',
                                textShadow: locationFocusIdx === seg.linkIdx ? `0 0 6px ${hexAlpha(primaryColor, 0.7)}` : undefined,
                                outline: 'none',
                              }}
                            >{seg.text}</span>
                          ) : (
                            <span key={si}>{seg.text}</span>
                          )
                        ))}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {/* C.A.M.P. */}
              {entry && entry.campData && entry.campData.length > 0 && (
                <div style={{ padding: '8px 14px', borderTop: `1px solid ${hexAlpha(primaryColor, 0.08)}` }}>
                  <div style={{
                    fontSize: '9px', fontWeight: 'bold', letterSpacing: '0.1em',
                    color: '#B57BFF', textTransform: 'uppercase', marginBottom: '6px',
                    fontFamily: /courier|mono/i.test(ff) ? ff : '"Courier New", monospace',
                  }}>C.A.M.P.</div>
                  {entry.campData.map((c, i) => (
                    <div key={c.id} style={{
                      marginBottom: i < entry.campData!.length - 1 ? '8px' : 0,
                      paddingBottom: i < entry.campData!.length - 1 ? '8px' : 0,
                      borderBottom: i < entry.campData!.length - 1 ? `1px solid ${hexAlpha(primaryColor, 0.06)}` : 'none',
                    }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: '16px', rowGap: '1px' }}>
                        <div style={{ display: 'flex', gap: '6px', alignItems: 'baseline', padding: '2px 0', borderBottom: `1px solid ${hexAlpha(primaryColor, 0.06)}` }}>
                          <span style={{ flexShrink: 0, fontSize: '9px', letterSpacing: '0.06em', color: dimText, textTransform: 'uppercase', fontFamily: /courier|mono/i.test(ff) ? ff : '"Courier New", monospace' }}>Category</span>
                          <span style={{ fontSize: '11px', color: theme.textColor, wordBreak: 'break-word', flex: 1, minWidth: 0, textAlign: 'right' }}>{c.category} › {c.subCategory}</span>
                        </div>
                        <div style={{ display: 'flex', gap: '6px', alignItems: 'baseline', padding: '2px 0', borderBottom: `1px solid ${hexAlpha(primaryColor, 0.06)}` }}>
                          <span style={{ flexShrink: 0, fontSize: '9px', letterSpacing: '0.06em', color: dimText, textTransform: 'uppercase', fontFamily: /courier|mono/i.test(ff) ? ff : '"Courier New", monospace' }}>Budget</span>
                          <span style={{ fontSize: '11px', color: theme.textColor, flex: 1, minWidth: 0, textAlign: 'right' }}>{c.budgetCost != null ? c.budgetCost : '—'}</span>
                        </div>
                        <div style={{ display: 'flex', gap: '6px', alignItems: 'baseline', padding: '2px 0', borderBottom: `1px solid ${hexAlpha(primaryColor, 0.06)}`, gridColumn: '1 / -1' }}>
                          <span style={{ flexShrink: 0, fontSize: '9px', letterSpacing: '0.06em', color: dimText, textTransform: 'uppercase', fontFamily: /courier|mono/i.test(ff) ? ff : '"Courier New", monospace' }}>Source</span>
                          <span style={{ fontSize: '11px', color: theme.textColor, flex: 1, minWidth: 0, textAlign: 'right' }}>{c.sourceLabel}</span>
                        </div>
                        {c.plan && (
                          <div style={{ display: 'flex', gap: '6px', alignItems: 'baseline', padding: '2px 0', borderBottom: `1px solid ${hexAlpha(primaryColor, 0.06)}`, gridColumn: '1 / -1' }}>
                            <span style={{ flexShrink: 0, fontSize: '9px', letterSpacing: '0.06em', color: dimText, textTransform: 'uppercase', fontFamily: /courier|mono/i.test(ff) ? ff : '"Courier New", monospace' }}>Plan</span>
                            <span style={{ fontSize: '11px', color: theme.textColor, wordBreak: 'break-word', flex: 1, minWidth: 0, textAlign: 'right' }}>{c.plan}</span>
                          </div>
                        )}
                        {c.atomPrice != null && (
                          <div style={{ display: 'flex', gap: '6px', alignItems: 'baseline', padding: '2px 0', borderBottom: `1px solid ${hexAlpha(primaryColor, 0.06)}`, gridColumn: '1 / -1' }}>
                            <span style={{ flexShrink: 0, fontSize: '9px', letterSpacing: '0.06em', color: dimText, textTransform: 'uppercase', fontFamily: /courier|mono/i.test(ff) ? ff : '"Courier New", monospace' }}>Atoms</span>
                            <span style={{ fontSize: '11px', color: theme.textColor, flex: 1, minWidth: 0, textAlign: 'right' }}>{c.atomPrice} · last known</span>
                          </div>
                        )}
                        {c.atomBundle != null && (
                          <div style={{ display: 'flex', gap: '6px', alignItems: 'baseline', padding: '2px 0', borderBottom: `1px solid ${hexAlpha(primaryColor, 0.06)}`, gridColumn: '1 / -1' }}>
                            <span style={{ flexShrink: 0, fontSize: '9px', letterSpacing: '0.06em', color: dimText, textTransform: 'uppercase', fontFamily: /courier|mono/i.test(ff) ? ff : '"Courier New", monospace' }}>Bundle</span>
                            <span style={{ fontSize: '11px', color: theme.textColor, wordBreak: 'break-word', flex: 1, minWidth: 0, textAlign: 'right' }}>{c.atomBundle}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        {/* Actions bar */}
        {(panelState === 'success' || panelState === 'no-infobox') && entry && (
          <div style={{
            borderTop: `1px solid ${borderCol}`, padding: '8px 12px',
            display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
            background: chromeBg,
          }}>
            {!isPublicMode && (
              <button
                onClick={handleShare}
                disabled={shareState === 'sending' || shareState === 'sent'}
                style={{ ...btnStyle, opacity: (shareState === 'sending' || shareState === 'sent') ? 0.6 : 1, background: shareState === 'sent' ? hexAlpha(primaryColor, 0.12) : 'transparent', ...focusedStyle('share') }}
              >
                {shareState === 'idle' ? 'SHARE TO CHAT' : shareState === 'sending' ? 'SHARING…' : shareState === 'sent' ? 'SHARED ✓' : 'ERROR'}
              </button>
            )}
            <button onClick={handleViewArticle} style={{ ...btnStyle, ...focusedStyle('view-article') }}>VIEW ARTICLE &#8599;</button>
            <button onClick={handleCopyLink} style={{ ...btnStyle, ...focusedStyle('copy-link') }}>{copyFlashWiki ? 'COPIED!' : 'COPY LINK'}</button>
          </div>
        )}

        {/* Keyboard-hint footer */}
        <div style={{
          padding: '4px 10px', flexShrink: 0,
          borderTop: `1px solid ${hexAlpha(primaryColor, 0.1)}`,
          background: hexAlpha(theme.chromeColor, Math.min(1, theme.chromeAlpha * 1.2)),
          display: 'flex', justifyContent: 'center', flexWrap: 'wrap', gap: '0 10px',
        }}>
          {[
            '↑↓ navigate',
            '←→ images / move',
            'Enter select',
            'Backspace back',
            'Del close',
          ].map(hint => (
            <span key={hint} style={{ fontSize: '8px', color: hexAlpha(theme.secondaryColor, 0.45), letterSpacing: '0.04em', whiteSpace: 'nowrap' }}>
              {hint}
            </span>
          ))}
        </div>

    </div>

    {/* ── Share-to-Chat modal (portal to body) ─────────────────────────── */}
    {shareModalOpen && entry && createPortal(

      <div
        role="dialog"
        aria-modal="true"
        aria-label="Share to Chat"
        style={{
          position: 'fixed', inset: 0, zIndex: 9100,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: 'rgba(0,0,0,0.65)',
        }}
        onClick={e => { if (e.target === e.currentTarget) setShareModalOpen(false); }}
      >
        <div style={{
          background: hexToRgba(theme.chromeColor, Math.min(1, theme.chromeAlpha * 1.6)),
          border: `1px solid ${hexAlpha(primaryColor, 0.5)}`,
          fontFamily: ff, color: theme.secondaryColor,
          padding: '16px 18px', minWidth: '260px', maxWidth: '340px', width: '90%',
          display: 'flex', flexDirection: 'column', gap: '12px',
          boxShadow: `0 0 24px ${hexAlpha(primaryColor, 0.18)}`,
        }}>
          {/* Header */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ color: primaryColor, fontWeight: 'bold', letterSpacing: '0.08em', fontSize: '13px' }}>
              &#9672; SHARE TO CHAT
            </span>
            <button
              onClick={() => setShareModalOpen(false)}
              style={{
                background: 'transparent', border: 'none', color: hexAlpha(primaryColor, 0.7),
                cursor: 'pointer', fontSize: '16px', lineHeight: 1, padding: '0 2px',
                fontFamily: ff,
              }}
            >&#x2715;</button>
          </div>
          {/* Entry name preview */}
          <div style={{ fontSize: '12px', color: hexAlpha(theme.secondaryColor, 0.75), borderLeft: `2px solid ${hexAlpha(primaryColor, 0.4)}`, paddingLeft: '8px' }}>
            {entry.name}
          </div>
          {/* Channel selector — themed list (no native white <select>), full keyboard nav */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <label style={{ fontSize: '10px', letterSpacing: '0.08em', color: hexAlpha(primaryColor, 0.8), fontWeight: 'bold' }}>
              SEND TO
            </label>
            <div role="listbox" aria-label="Send to" style={{
              display: 'flex', flexDirection: 'column',
              border: `1px solid ${hexAlpha(primaryColor, 0.35)}`,
              background: hexAlpha(primaryColor, 0.05),
              maxHeight: '190px', overflowY: 'auto',
            }}>
              {shareOptions.map(opt => (
                !opt.selectable ? (
                  <div key={opt.id} style={{
                    fontSize: '9px', letterSpacing: '0.08em', color: hexAlpha(primaryColor, 0.5),
                    padding: '4px 9px 2px', textTransform: 'uppercase',
                  }}>{opt.label}</div>
                ) : (
                  <div
                    key={opt.id}
                    role="option"
                    aria-selected={shareTargetId === opt.id}
                    onClick={() => setShareTargetId(opt.id)}
                    onDoubleClick={() => { setShareTargetId(opt.id); confirmShare(); }}
                    onMouseEnter={() => setShareTargetId(opt.id)}
                    style={{
                      padding: '5px 9px', cursor: 'pointer', fontSize: '12px',
                      fontFamily: ff, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                      color: shareTargetId === opt.id ? primaryColor : theme.secondaryColor,
                      background: shareTargetId === opt.id ? hexAlpha(primaryColor, 0.16) : 'transparent',
                      borderLeft: `2px solid ${shareTargetId === opt.id ? primaryColor : 'transparent'}`,
                    }}
                  >{opt.label}</div>
                )
              ))}
            </div>
            <div style={{ fontSize: '8px', color: hexAlpha(theme.secondaryColor, 0.5), letterSpacing: '0.04em', paddingTop: '1px' }}>
              ↑↓ choose · Enter share · Esc close
            </div>
          </div>
          {/* Actions */}
          <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
            <button
              onClick={() => setShareModalOpen(false)}
              style={{ ...btnStyle, border: `1px solid ${hexAlpha(primaryColor, 0.3)}`, color: hexAlpha(theme.secondaryColor, 0.7) }}
            >CANCEL</button>
            <button
              onClick={confirmShare}
              style={{ ...btnStyle, background: hexAlpha(primaryColor, 0.15), border: `1px solid ${hexAlpha(primaryColor, 0.6)}`, color: primaryColor, fontWeight: 'bold' }}
            >SHARE</button>
          </div>
        </div>
      </div>,
      document.body,
    )}
    </>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export default function ChatOverlay() {
  const queryClient = useQueryClient();
  const outletCtx = useOutletContext<{ user?: AuthUser }>() || {};
  const user = outletCtx.user;
  // Public/logged-out mode: no auth, read-only REST polling, no guilds/input.
  // ONLY the public website — never the Electron overlay, which has no web `user`
  // but authenticates via its install-token session and must always use the WS.
  // The overlay shell global (__FCM_OVERLAY_SHELL__) distinguishes the two.
  const isPublicMode = !user && !getOverlayShell();
  const userRole = user?.role || '';
  const isMod = MOD_ROLES.includes(userRole);
  const isAdmin = ADMIN_ROLES.includes(userRole);

  // ── Settings + theme ──────────────────────────────────────────────────────
  const [settings, setSettingsRaw] = useState<WebOverlaySettings>(loadSettings);
  const theme = useMemo(() => {
    const base = findTheme(settings.themeId);
    if (normalizeFontId(settings.fontId) === 'theme') return base;
    return { ...base, fontFamily: resolveFontFamily(settings.fontId, base.fontFamily), fontScale: undefined, tabLetterSpacing: undefined };
  }, [settings.themeId, settings.fontId]);
  const primaryColor = theme.primaryColor;
  const showScanlines = theme.scanlinesEnabled;
  const glowEnabled = theme.glowEnabled;
  // Monospace themes (Courier New) render wider/larger than the default Segoe UI
  // theme at the same px, so scale their font down a touch and tighten the tab
  // letter-spacing (per-theme override wins; else auto from fontFamily). CRITICAL:
  // the message line-height + the inter-element gaps must scale by the SAME factor
  // — otherwise the (fixed-px) gaps stay large while the font shrinks and the
  // whole overlay looks sparse. `lineH` and `scaleGap()` below carry that factor
  // through to every spot that was previously a hardcoded px value.
  const isMonoTheme = /courier|monospace/i.test(theme.fontFamily);
  const fontScale = theme.fontScale ?? (isMonoTheme ? 0.9 : 1);
  const fontSize = Math.round(settings.fontSize * fontScale);
  const lineH = Math.round(18 * fontScale);           // message line-height (px), tracks the scaled font
  const scaleGap = useCallback((px: number) => Math.round(px * fontScale), [fontScale]); // shrink fixed gaps with the font
  const tabLetterSpacing = theme.tabLetterSpacing ?? (isMonoTheme ? '0.01em' : '0.04em');

  // ── Chrome-background alpha multiplier (Fix: opacity slider dims background only) ──
  // The Electron shell sets --fcm-chrome-bg-alpha on document.documentElement
  // (0..1) to represent the desired chrome/background opacity. We read it once
  // via MutationObserver so updates (e.g. user dragging the opacity slider in the
  // shell settings panel) are reflected without a page reload. On the website
  // where the var is never set, this stays 1.0 and behaviour is unchanged.
  const [chromeBgAlpha, setChromeBgAlpha] = useState<number>(() => {
    try {
      const val = getComputedStyle(document.documentElement).getPropertyValue('--fcm-chrome-bg-alpha').trim();
      const n = parseFloat(val);
      return isNaN(n) ? 1.0 : Math.max(0, Math.min(1, n));
    } catch { return 1.0; }
  });
  // Live text-opacity override from the Electron shell's --fcm-text-opacity CSS var.
  // null means "unset" → fall back to settings.textOpacity. On the website this var
  // is never written, so textOpacityOverride stays null and behaviour is unchanged.
  const [textOpacityOverride, setTextOpacityOverride] = useState<number | null>(() => {
    try {
      const val = getComputedStyle(document.documentElement).getPropertyValue('--fcm-text-opacity').trim();
      const n = parseFloat(val);
      return isNaN(n) ? null : Math.max(0.1, Math.min(1, n));
    } catch { return null; }
  });
  useEffect(() => {
    return observeShellOpacity(document.documentElement, (alpha, text) => {
      setChromeBgAlpha(alpha);
      setTextOpacityOverride(text);
    });
  }, []);
  // Electron desktop-shell parity (null on the website → no visual change).
  const overlayShell = getOverlayShell();

  useEffect(() => {
    if (!overlayShell) return;
    const update = () => setSettingsRaw(loadSettings());
    window.addEventListener(OVERLAY_SETTINGS_EVENT, update);
    return () => window.removeEventListener(OVERLAY_SETTINGS_EVENT, update);
  }, [overlayShell]);

  function patchSettings(patch: Partial<WebOverlaySettings>) {
    setSettingsRaw(prev => {
      const next = { ...prev, ...patch };
      saveSettings(next);
      // Electron's native shell keeps a superset copy of these settings. The
      // event is ignored by the website and prevents a later shell slider
      // change from restoring a stale guild-mute list.
      try { window.dispatchEvent(new CustomEvent('fcm-web-settings-changed', { detail: next })); } catch { /* non-browser test/runtime */ }
      return next;
    });
  }

  // Derived color helpers for current theme.
  // chromeBgAlpha (from --fcm-chrome-bg-alpha, set by Electron shell) multiplies
  // background/chrome/input alpha only — text stays fully opaque.
  // Overlay: full 0→1 range so 100% = solid, 0% = transparent.
  // Website (var unset, chromeBgAlpha === 1): keeps the theme's designed semi-transparent look.
  const bgRgba       = hexToRgba(theme.backgroundColor, overlayShell ? chromeBgAlpha : theme.bgAlpha * settings.windowOpacity * chromeBgAlpha);
  const chromeRgba   = hexToRgba(theme.chromeColor,     overlayShell ? chromeBgAlpha : theme.chromeAlpha * settings.windowOpacity * chromeBgAlpha);
  const inputBgRgba  = hexToRgba(theme.inputBgColor,    overlayShell ? chromeBgAlpha : theme.inputAlpha * settings.windowOpacity * chromeBgAlpha);
  const borderRgba   = hexAlpha(primaryColor, 0.25);
  const borderBright = hexAlpha(primaryColor, 0.35);
  const dimText      = hexAlpha(theme.secondaryColor, 0.85);
  const inactiveTab  = hexAlpha(theme.secondaryColor, 0.5);
  // Live override (--fcm-text-opacity) when present, else the persisted setting.
  // Applied to ALL text so the Text Opacity slider dims every glyph uniformly.
  const textAlpha    = textOpacityOverride ?? settings.textOpacity;
  const textRgba     = hexAlpha(theme.textColor, textAlpha);
  // Colored text at the current text alpha — for glyphs only, not borders/dots/accents.
  const primaryText  = hexAlpha(primaryColor, textAlpha);
  const secondaryText = hexAlpha(theme.secondaryColor, textAlpha);
  // Selected tab: full-bright primary + glow. Inactive tabs: dimmed, no glow.
  // Both scale with textAlpha (uniform fade).
  const inactiveTabText = hexAlpha(primaryColor, 0.72 * textAlpha);
  // Dark text outline — keeps text readable over a transparent background (game
  // shows through). Mirrors the near-black halo Fallout 76 renders behind its HUD
  // glyphs: a tight near-opaque ring (contrast) plus progressively softer wide
  // rings (soft edge). All layers scale with textAlpha so they fade uniformly.
  const textOutlineA = (0.98 * textAlpha).toFixed(3);
  const to = (px: number, mul: number) => `0 0 ${px}px rgba(0,0,0,${(mul * textAlpha).toFixed(3)})`;
  const textOutline  = [
    to(1, 0.98), to(2, 0.95), to(3, 0.85),
    to(5, 0.65), to(8, 0.45), to(12, 0.28), to(16, 0.15),
    `0 1px 2px rgba(0,0,0,${textOutlineA})`,
  ].join(', ');
  const textOutlineB = (0.85 * textAlpha).toFixed(3); // referenced by the header-icon drop-shadow filter

  // ── Chat state ────────────────────────────────────────────────────────────
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [moderatorRows, setModeratorRows] = useState<ChatMessage[]>([]);
  const [moderatorHistoryPage, setModeratorHistoryPage] = useState<ChatMessage[]>([]);
  const [moderatorCursor, setModeratorCursor] = useState<string | null>(null);
  const moderatorRequestedCursor = useRef<string | null>(null);
  const [moderatorUnavailable, setModeratorUnavailable] = useState(false);
  const [unreadChannels, setUnreadChannels] = useState<Record<string, boolean>>({});
  const [serverMuteMenu, setServerMuteMenu] = useState<{ channelId: string; label: string; x: number; y: number } | null>(null);
  const moderatorAccessRef = useRef(false);
  const unreadSeenRef = useRef(new Set<string>());
  const [inputText, setInputText] = useState('');
  const [connected, setConnected] = useState(false);
  // Mirror of `connected` for callbacks with empty deps (e.g. the onVisibility
  // subscriber) that must read the live connection state without re-subscribing.
  const connectedRef = useRef(false);
  const connectionInFlightRef = useRef(false);
  useEffect(() => { connectedRef.current = connected; }, [connected]);
  // Set to true when ≥3 consecutive 401/403 ticket-fetch failures are seen.
  // Stops the auto-retry loop and surfaces an "authentication expired" notice.
  // Reset on manual reconnect trigger (wsGate change or wsReconnectTick bump).
  const [authTerminalState, setAuthTerminalState] = useState(false);
  // Transient "you may have missed messages" banner shown after a silent reconnect.
  const [showMissedMsgNotice, setShowMissedMsgNotice] = useState(false);
  // Electron-only WS lifecycle: true = overlay window is visible, false = hidden
  // to tray. Defaults to true so the web path (overlayShell === null) is never
  // affected. Driven by the overlay:visibility IPC signal from main.js.
  // Electron overlay WS gate (HYBRID): connect when the overlay is VISIBLE on
  // screen OR FO76 is running; disconnect only when hidden-to-tray AND the game
  // is closed. So you can read chat with the overlay open even without the game,
  // hidden-but-in-game stays connected, and truly-idle (hidden + no game)
  // disconnects. Both default appropriately on web (overlayShell null → connects).
  const [wsGameActive, setWsGameActive] = useState(false);
  const [overlayVisible, setOverlayVisible] = useState(true);
  const [wsReconnectTick, setWsReconnectTick] = useState(0);
  // Initialize from the module-level last-selected (survives remounts) so a
  // remount doesn't snap back to General. Empty on a genuine first mount → the
  // default-selection effect picks General.
  const [activeMainId, setActiveMainId] = useState(lastSelectedMainId);
  const [activeSubId, setActiveSubId] = useState(lastSelectedSubId);
  const [feedMessages, setFeedMessages] = useState<ServerFeedMessage[]>([]);
  const [reportAlerts, setReportAlerts] = useState<{ id: string; reason: string; createdAt: string }[]>([]);
  const [modModal, setModModal] = useState<ModModalState | null>(null);
  const [modLoading, setModLoading] = useState(false);
  const [modError, setModError] = useState<string | null>(null);
  const [hoveredMsg, setHoveredMsg] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; msg: ChatMessage } | null>(null);
  const [editingMessage, setEditingMessage] = useState<ChatMessage | null>(null);
  const [editPending, setEditPending] = useState(false);
  const [subtabMenu, setSubtabMenu] = useState<{ id: string; scope: string; x: number; y: number } | null>(null);
  const [subtabSettings, setSubtabSettings] = useState(false);
  const [tabDrag, setTabDrag] = useState<{ source: string; target: string; parent: string; scope: string } | null>(null);
  const suppressTabClick = useRef(false);
  const pointerTabDrag = useRef<{ source: string; target: string; parent: string; scope: string; x: number; y: number; active: boolean } | null>(null);
  // Block list: set of userIds the caller has blocked (client-side filter
  // backstop; server enforcement is primary). Refreshed on block/unblock.
  const [blockedIds, setBlockedIds] = useState<Set<string>>(new Set());
  // Standalone Blocked-Users modal — opened from the overlay shell settings panel
  // (via the `fcm-open-block-manager` window event) so the block section is
  // reachable in the overlay, where the gear opens the shell panel (not the
  // React SettingsModal).
  const [blockManagerOpen, setBlockManagerOpen] = useState(false);
  // Desktop-shell parity: measured geometry of the active main tab, used to draw
  // the "cutout" divider (full width except under the active tab). Updated on a
  // RAF while the shell is active so it tracks resize/relayout. (overlayShell only.)
  const activeMainTabRef = useRef<HTMLDivElement>(null);
  const tabRowRef = useRef<HTMLDivElement>(null);
  const [tabCutout, setTabCutout] = useState<{ left: number; right: number } | null>(null);
  const [muteState, setMuteState] = useState<{ until: string | null; reason: string | null; category: string | null } | null>(null);
  const [muteModalFor, setMuteModalFor] = useState<{ userId: string; username: string } | null>(null);
  const [kickModalFor, setKickModalFor] = useState<{ userId: string; username: string } | null>(null);
  const [profileModalFor, setProfileModalFor] = useState<{ userId: string; username: string } | null>(null);
  // Sticky toast shown when the user themselves was kicked or banned —
  // populated from incoming user:kicked / user:banned frames just before the
  // WS closes, so they see why before the connection drops.
  const [lastNotice, setLastNotice] = useState<{ kind: 'kicked' | 'banned'; reason: string | null; category?: string | null; until: string | null; permanent?: boolean; durationSeconds?: number } | null>(null);
  // ── Typing indicator ────────────────────────────────────────────────────────
  // Peers currently typing in the active scope. Keyed by userId; entries auto-clear
  // after 4s. Rendered IN-FLOW above the input (not overlaid) so the bottom-most
  // message stays visible above it.
  const [typingUsers, setTypingUsers] = useState<Record<string, { username: string; scopeKey: string; clearAt: number }>>({});
  const typingLastSentRef = useRef<Record<string, number>>({});
  // ── @mention: unread badges + jump-to-mention ──
  const [unreadMentions, setUnreadMentions] = useState<Record<string, number>>({});
  const myNamesRef  = useRef<string[]>([]);
  const myDiscordIdRef = useRef<string>('');
  // Notification keywords (#422), read by msgMentionsMe through a ref so the
  // callback identity stays stable while the list stays live.
  const notifyKeywordsRef = useRef<string[]>([]);
  // Notification ping (#437). Settings read through refs so the WS handler does
  // not need rebuilding when they change. lastNotifySoundAtRef enforces the
  // rate limit across messages.
  const notifySoundRef = useRef<{ enabled: boolean; volume: number }>({ enabled: false, volume: 0.5 });
  const lastNotifySoundAtRef = useRef<number | null>(null);
  const notifyAudioRef = useRef<HTMLAudioElement | null>(null);

  // Play the ping, subject to the enabled flag and the rate limit. Never throws:
  // browsers reject play() without a prior user gesture, and on the website that
  // rejection is expected until the user has clicked something.
  const playNotifySound = useCallback(() => {
    const { enabled, volume } = notifySoundRef.current;
    if (!enabled) return;
    const now = Date.now();
    if (!shouldPlayNotifySound(now, lastNotifySoundAtRef.current)) return;
    lastNotifySoundAtRef.current = now;
    try {
      let el = notifyAudioRef.current;
      if (!el) { el = new Audio(notifySoundUrl); notifyAudioRef.current = el; }
      el.volume = volume;
      el.currentTime = 0;
      void el.play().catch(() => { /* autoplay blocked — not fatal */ });
    } catch { /* no audio device / jsdom — not fatal */ }
  }, []);

  useEffect(() => { notifyKeywordsRef.current = settings.notifyKeywords ?? []; },
    [settings.notifyKeywords]);
  useEffect(() => {
    notifySoundRef.current = {
      enabled: !!settings.notifySoundEnabled,
      volume: Math.max(0, Math.min(1, settings.notifySoundVolume ?? 0.5)),
    };
  }, [settings.notifySoundEnabled, settings.notifySoundVolume]);
  const myUserIdRef = useRef<string>('');
  const mutedGuildIdsRef = useRef<Set<string>>(new Set());
  const viewCtxRef  = useRef<{ activeSubId: string; feedId: string | null; feedChildIds: string[]; activeGuildId: string | null }>({ activeSubId: '', feedId: null, feedChildIds: [], activeGuildId: null });
  const jumpIdxRef  = useRef(0);
  // When a mention badge is clicked we switch channel first, then need to run
  // the scroll AFTER the new channel's messages have rendered. This flag tells
  // the post-render effect to fire jumpToMention once.
  const pendingJumpRef = useRef(false);
  // Track dismissed mentions by message id so each mention's button shows at
  // most once, and tab-in / visibility / channel changes don't resurrect
  // already-seen ones. Persisted in localStorage so it survives reloads.
  const dismissedMentionIdsRef = useRef<Set<string>>(new Set());
  // Bump this to force hasMentionsInView to recompute after dismissals.
  const [dismissedMentionEpoch, setDismissedMentionEpoch] = useState(0);
  // On first mount, hydrate the dismissed set from localStorage.
  useEffect(() => {
    try {
      const raw = localStorage.getItem('fcm-dismissed-mentions');
      if (raw) dismissedMentionIdsRef.current = new Set<string>(JSON.parse(raw) as string[]);
    } catch { /* ignore */ }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const ns = [user?.fo76Name, user?.username, user?.discordDisplayName]
      .filter((n): n is string => !!n && n.trim().length > 1 && n !== 'Wanderer')
      .map(n => n.trim());
    myNamesRef.current  = [...new Set(ns)];
    myUserIdRef.current = user?.id || '';
    myDiscordIdRef.current = user?.discordId || '';
  }, [user]);
  useEffect(() => {
    mutedGuildIdsRef.current = new Set(
      isMod && !isPublicMode ? (settings.mutedGuildIds ?? []) : [],
    );
  }, [settings.mutedGuildIds, isMod, isPublicMode]);
  useEffect(() => {
    if (!isMod || isPublicMode || !settings.mutedGuildIds?.length) return;
    const muted = new Set(settings.mutedGuildIds);
    setUnreadMentions(prev => {
      let changed = false;
      const next = { ...prev };
      for (const id of muted) {
        if (id in next) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [settings.mutedGuildIds, isMod, isPublicMode]);
  // ── Guild state ──────────────────────────────────────────────────────────────
  // Which Guild sub-tab is showing. Resolved against membership below
  // (effectiveGuildView) so a stale 'roster' never renders for a non-member.
  const [guildView, setGuildView] = useState<GuildTabView>('chat');
  const [guildSearch, setGuildSearch] = useState('');
  const [guildRecruitmentFilter, setGuildRecruitmentFilter] = useState<GuildRecruitment | 'all'>('all');
  const [guildInviteToasts, setGuildInviteToasts] = useState<GuildInvite[]>([]);
  // True while a GuildPanel dialog (create / confirm) is open — holds idle collapse.
  const [guildModalOpen, setGuildModalOpen] = useState(false);
  // Transient bottom-right toast for one-off action feedback (success/error) —
  // replaces the native alert() so no OS dialog ever steals focus from the game.
  const [actionToast, setActionToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const actionToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showActionToast = useCallback((kind: 'ok' | 'err', text: string) => {
    if (actionToastTimer.current) clearTimeout(actionToastTimer.current);
    setActionToast({ kind, text });
    actionToastTimer.current = setTimeout(() => setActionToast(null), 3500);
  }, []);
  const hudMuteTarget = ctxMenu?.msg;
  const hudMuteTargetId = hudMuteTarget?.userId;
  const hudMuteTargetPath = !isPublicMode && isMod && hudMuteTargetId && hudMuteTargetId !== user?.id
    && hudMuteTarget?.source !== 'system' && hudMuteTarget?.source !== 'bot'
    && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(hudMuteTargetId)
    ? accountHudMutePath(hudMuteTargetId) : '';
  const canChangeGlobalHudMute = !!ctxMenu && !isPublicMode && isAdmin;
  const accountHudMute = useQuery({
    queryKey: [hudMuteTargetPath],
    enabled: !!hudMuteTargetPath,
    queryFn: async () => (await api.get<{ hudAutoEventsMuted: boolean }>(hudMuteTargetPath)).hudAutoEventsMuted,
    retry: false,
  });
  const globalHudMute = useQuery({
    queryKey: [GLOBAL_HUD_MUTE_PATH],
    enabled: canChangeGlobalHudMute,
    queryFn: () => api.get<{ muted: boolean }>(GLOBAL_HUD_MUTE_PATH),
    select: data => data.muted,
    retry: false,
  });
  const updateHudMute = useMutation({
    mutationFn: ({ path, muted }: { path: string; muted: boolean; scope: string }) => api.put(path, { muted }),
    onSuccess: (_, { muted, scope }) => showActionToast('ok', `HUD auto-events ${muted ? 'muted' : 'unmuted'} for ${scope}.`),
    onError: error => showActionToast('err', error.message),
    onSettled: (_, __, { path }) => {
      if (path !== GLOBAL_HUD_MUTE_PATH) void queryClient.invalidateQueries({ queryKey: ['users'] });
      return queryClient.invalidateQueries({ queryKey: [path] });
    },
  });

  function hudMuteMenuItem(path: string, state: typeof accountHudMute, scope: string) {
    return {
      label: state.isError ? `HUD auto-events for ${scope} unavailable`
        : `${state.data ? 'Unmute' : 'Mute'} HUD auto-events for ${scope}`,
      disabled: typeof state.data !== 'boolean' || state.isFetching || state.isError || updateHudMute.isPending,
      action: () => updateHudMute.mutate({ path, muted: !state.data, scope }),
    };
  }
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [pmView, setPmView] = useState<'inbox' | string>('inbox');
  const [privateConversations, setPrivateConversations] = useState<PrivateConversationSummary[]>([]);
  const [privateMessages, setPrivateMessages] = useState<Record<string, ChatMessage[]>>({});
  const [pmSearch, setPmSearch] = useState('');
  const [pmSearchResults, setPmSearchResults] = useState<PrivateUserSearchResult[]>([]);
  const [pmSearchLoading, setPmSearchLoading] = useState(false);
  const [privateMessagingError, setPrivateMessagingError] = useState<string | null>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [hoveredBtn, setHoveredBtn] = useState<string | null>(null);

  useEffect(() => { pmViewRef.current = pmView; }, [pmView]);

  useEffect(() => {
    if (isPublicMode || activeMainId !== PM_MAIN_ID || pmView !== 'inbox') {
      setPmSearchLoading(false);
      setPmSearchResults([]);
      return;
    }
    const term = pmSearch.trim();
    if (term.length < 2) {
      setPmSearchLoading(false);
      setPmSearchResults([]);
      return;
    }
    setPmSearchLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.get<{ results: PrivateUserSearchResult[] }>(`/api/block/search?q=${encodeURIComponent(term)}`);
        setPmSearchResults((res?.results ?? []).filter(result => result.userId !== (user?.id ?? '')));
      } catch {
        setPmSearchResults([]);
      } finally {
        setPmSearchLoading(false);
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [pmSearch, activeMainId, pmView, isPublicMode, user?.id]);

  // Close the floating member panel when the overlay idle-collapses (the shell
  // fires `fcm-overlay-collapsed`). The panel is absolutely positioned, so left
  // open it would hang over the collapsed header strip during auto-hide. It can
  // be reopened after the user expands again. Also close ALL context menus +
  // popovers so none float over the collapsed strip (item 4b).
  // Live collapsed state (#420). The shell emits this on BOTH transitions, unlike
  // 'fcm-overlay-collapsed' below which is a one-way "close floating panels" signal.
  const [shellCollapsed, setShellCollapsed] = useState(false);
  useEffect(() => {
    const onState = (e: Event) => {
      const detail = (e as CustomEvent<{ collapsed?: boolean }>).detail;
      setShellCollapsed(!!detail?.collapsed);
    };
    window.addEventListener('fcm-overlay-collapse-state', onState);
    return () => window.removeEventListener('fcm-overlay-collapse-state', onState);
  }, []);

  useEffect(() => {
    const onCollapsed = () => {
      setCtxMenu(null);
    };
    window.addEventListener('fcm-overlay-collapsed', onCollapsed);
    return () => window.removeEventListener('fcm-overlay-collapsed', onCollapsed);
  }, []);

  // The overlay shell settings panel dispatches `fcm-open-block-manager` when the
  // user clicks its "Blocked Users" row — open the standalone React block modal.
  useEffect(() => {
    const onOpen = () => setBlockManagerOpen(true);
    window.addEventListener('fcm-open-block-manager', onOpen);
    return () => window.removeEventListener('fcm-open-block-manager', onOpen);
  }, []);

  // Expose the computed chrome background as --fcm-chrome-bg so the collapsed-state
  // CSS in index.html can give the main tab row the same background as the sub-tab
  // row, creating a unified dark header strip instead of an inconsistent split.
  useEffect(() => {
    if (!overlayShell) return;
    document.documentElement.style.setProperty('--fcm-chrome-bg', chromeRgba);
  }, [chromeRgba, overlayShell]);

  // ── Block list (client-side filter backstop + Settings management) ──────────
  const refreshBlocked = useCallback(async () => {
    try {
      const res = await api.get<{ blocked: { userId: string }[] }>('/api/block');
      setBlockedIds(new Set((res?.blocked ?? []).map(b => b.userId)));
    } catch { /* leave existing set on failure */ }
  }, []);
  useEffect(() => { refreshBlocked(); }, [refreshBlocked]);
  const blockUser = useCallback(async (userId: string) => {
    try { await api.post('/api/block', { userId }); } catch { /* ignore */ }
    refreshBlocked();
  }, [refreshBlocked]);

  // Desktop-shell parity: measure the active main tab vs its row so the divider
  // can be drawn full-width EXCEPT under the active tab (the "cutout" so the tab
  // sits ON the line). Re-measure on geometry changes. Runs on BOTH
  // the Electron shell and the website (parity) — the website now draws the same
  // bordered active main tab + cutout divider, so it needs the measurement too.
  useEffect(() => {
    const row = tabRowRef.current;
    if (!row) return;
    return observeTabLayout(row, () => {
      const tab = activeMainTabRef.current;
      const row = tabRowRef.current;
      if (tab && row) {
        // Measure in LAYOUT px via offsetLeft/offsetWidth, NOT getBoundingClientRect.
        // The shell scales #root with CSS `zoom`; on Electron 39 (Chromium 138)
        // getBoundingClientRect returns zoom-SCALED px, but the cutout divider's
        // left/width below are plain CSS (layout) px inside the same zoomed subtree.
        // Using rect deltas therefore over-scaled the cutout by the zoom factor —
        // the left segment bled into the active tab and the right segment left a gap
        // (visible after the 1.3.88 Electron 31->39 bump). offsetLeft/offsetWidth are
        // always layout px relative to the positioned row, matching the divider.
        const { left, right } = computeMainTabCutout(tab.offsetLeft, tab.offsetWidth);
        setTabCutout(prev =>
          prev && Math.abs(prev.left - left) < 0.5 && Math.abs(prev.right - right) < 0.5
            ? prev : { left, right });
      }
    });
  }, [activeMainId]);

  // ── Picker state ──────────────────────────────────────────────────────────
  const [openPicker, setOpenPicker] = useState<'emoji' | 'gif' | null>(null);

  // Hold the idle auto-collapse while ANY modal / popover / context menu is open
  // (item 4a). The shell's tickIdle() checks window.__fcmMenuOpen and resets its
  // idle timer when true, so the overlay never auto-hides while the user is
  // interacting with a modal. This is the SINGLE source of truth for the flag —
  // it enumerates every transient overlay UI surface, so the flag is true
  // whenever ANY of them is open and false only when none are. (Child modal
  // components must NOT also poke the flag, or they'd clobber this on unmount.)
  // Declared after all modal-state hooks so none hit the const TDZ.
  const anyOverlayUiOpen = !!(
    ctxMenu || subtabMenu || serverMuteMenu || subtabSettings || tabDrag ||
    muteModalFor || kickModalFor || profileModalFor ||
    modModal || guildModalOpen ||
    settingsOpen || blockManagerOpen ||
    openPicker || lastNotice
  );
  useEffect(() => {
    try { (window as unknown as { __fcmMenuOpen?: boolean }).__fcmMenuOpen = anyOverlayUiOpen; }
    catch { /* non-fatal */ }
    return () => {
      try { (window as unknown as { __fcmMenuOpen?: boolean }).__fcmMenuOpen = false; } catch { /* non-fatal */ }
    };
  }, [anyOverlayUiOpen]);
  const emojiTriggerRef = useRef<HTMLSpanElement>(null);
  const gifTriggerRef = useRef<HTMLSpanElement>(null);
  // Emoji/GIF pickers are a fixed 340×360. We anchor them by viewport-edge
  // distance (bottom/right) so they grow up-and-left from the trigger, plus a
  // maxHeight so a picker taller than the available space caps and scrolls
  // internally instead of being clipped off the top of the window.
  const [pickerAnchor, setPickerAnchor] = useState<{ bottom: number; right: number; maxHeight: number; maxWidth: number } | null>(null);

  // The picker uses position:fixed (to escape overflow:hidden) anchored to the
  // trigger. Re-measure every frame while open so the picker FOLLOWS the overlay
  // if it moves/resizes/scrolls — otherwise it stays at its open-time coords.
  useEffect(() => {
    if (!openPicker) return;
    const PICKER_W = 340, PICKER_H = 360, GAP = 8;
    let raf = 0;
    const tick = () => {
      // Use whichever trigger is active: emoji or gif.
      const triggerEl = openPicker === 'gif' ? gifTriggerRef.current : emojiTriggerRef.current;
      const rect = triggerEl?.getBoundingClientRect();
      if (rect) {
        const next = computePickerAnchor(rect, PICKER_W, PICKER_H, GAP);
        setPickerAnchor(prev =>
          prev && Math.abs(prev.bottom - next.bottom) < 0.5
            && Math.abs(prev.right - next.right) < 0.5
            && Math.abs(prev.maxHeight - next.maxHeight) < 0.5
            && Math.abs(prev.maxWidth - next.maxWidth) < 0.5
            ? prev : next);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [openPicker]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Picker placement (zoom-robust) ─────────────────────────────────────────
  // The fixed-position style applied to the emoji/GIF picker. `pickerAnchor` holds
  // viewport-edge distances measured from the trigger's getBoundingClientRect().
  const pickerStyle: React.CSSProperties | undefined = pickerAnchor ? {
    position: 'fixed',
    bottom: pickerAnchor.bottom,
    right: pickerAnchor.right,
    top: 'auto',
    left: 'auto',
    height: 'auto',
    maxHeight: pickerAnchor.maxHeight,
    // Width cap: shrink below the picker's natural 340 when the window is narrower
    // so it never runs off-screen; contents reflow + scroll internally.
    width: pickerAnchor.maxWidth,
    maxWidth: pickerAnchor.maxWidth,
  } : undefined;

  // In the Electron overlay shell, the whole overlay (#root) is scaled with CSS
  // `zoom` when the user picks a non-default font size (shell.ts applyScale). CSS
  // `zoom` rescales `position: fixed` offsets of DESCENDANT elements in Chromium —
  // so a picker rendered inside the zoomed #root lands in the wrong place (the
  // user's "opens in the middle" report at fontSize 16). Rendering the picker
  // through a portal to <body> (OUTSIDE the zoomed subtree) makes its position:fixed
  // resolve against the true viewport, with NO zoom rescaling — correct at every
  // scale. On the website overlayShell is null, so the picker renders inline exactly
  // as before (no behavioural change).
  // Wrap the portaled picker in a marker element so the shell's auto-click-through
  // handler (shell.ts) recognises hovering it as "over interactive UI" — otherwise
  // the picker, now a child of <body> rather than #shell-overlay-host, would be
  // treated as empty space and clicks would pass through to the game behind.
  const renderPicker = (node: React.ReactNode): React.ReactNode =>
    overlayShell
      ? createPortal(<div id="fcm-picker-portal">{node}</div>, document.body)
      : node;

  // DEV-ONLY (overlayShell only): expose picker openers that drive the REAL React
  // state setters, because a synthetic dispatchEvent(MouseEvent('mousedown')) does
  // NOT reliably trigger React's onMouseDown in this renderer. Used by the
  // screenshot harness to open the picker for visual verification. Never present
  // on the website (overlayShell is null there).
  useEffect(() => {
    if (!overlayShell) return;
    const openWith = (kind: 'emoji' | 'gif') => {
      const triggerEl = kind === 'gif' ? gifTriggerRef.current : emojiTriggerRef.current;
      const rect = triggerEl?.getBoundingClientRect();
      if (rect) setPickerAnchor(computePickerAnchor(rect, 340, 360, 8));
      setOpenPicker(kind);
    };
    (window as unknown as { __ovChatTest?: unknown }).__ovChatTest = {
      openEmoji: () => openWith('emoji'),
      openGif: () => openWith('gif'),
      closePicker: () => setOpenPicker(null),
    };
  }, [overlayShell]);

  const [copyFlash, setCopyFlash] = useState<string | null>(null);
  const hoverTimerRef = useRef<number | null>(null);

  const copyToClipboard = useCallback((text: string, label: string) => {
    const attempt = navigator.clipboard?.writeText(text);
    if (attempt) {
      attempt.then(() => {
        setCopyFlash(label);
        setTimeout(() => setCopyFlash(null), 1200);
      }).catch(() => {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        setCopyFlash(label);
        setTimeout(() => setCopyFlash(null), 1200);
      });
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopyFlash(label);
      setTimeout(() => setCopyFlash(null), 1200);
    }
  }, []);
  const [serverMembers, setServerMembers] = useState<ServerMember[]>([]);
  const [totalChatMod, setTotalChatMod] = useState<number>(0);
  const [allPlayers, setAllPlayers] = useState<string[] | null>(null);

  // ── Slash-command autocomplete state ──────────────────────────────────────
  const [acOpen, setAcOpen] = useState(false);
  const [acIndex, setAcIndex] = useState(0);

  // ── CAMP item autocomplete state ──────────────────────────────────────────
  // Activates when inputText starts with '/camp ' + 2+ chars. Mutually exclusive
  // with wiki and slash-command autocompletes.
  const [campAcItems, setCampAcItems] = useState<{ name: string; category: string; subCategory: string; imageUrl: string | null }[]>([]);
  const [campAcOpen, setCampAcOpen] = useState(false);
  const [campAcLoading, setCampAcLoading] = useState(false);
  const [campAcIndex, setCampAcIndex] = useState(0);
  // campAcAbortRef / campAcDebounceRef removed — managed inside useDebouncedSearch

  // ── Chat lightbox (camp card image zoom) ─────────────────────────────────
  const [chatLightboxSrc, setChatLightboxSrc] = useState<string | null>(null);

  // ── Wiki panel + autocomplete state ──────────────────────────────────────
  // Separate from the slash-command autocomplete — mutually exclusive, never merged.
  const [wikiPanelOpen, setWikiPanelOpen] = useState(false);
  const [wikiPanelTerm, setWikiPanelTerm] = useState('');
  // true when the panel was opened via a wiki-share embed click (exact wikiTitle,
  // no fuzzy-search fallback). Reset to false for /wiki command-driven opens.
  const [wikiPanelExact, setWikiPanelExact] = useState(false);
  const [wikiAcItems, setWikiAcItems] = useState<WikiSearchResult[]>([]);
  const [wikiAcOpen, setWikiAcOpen] = useState(false);
  const [wikiAcLoading, setWikiAcLoading] = useState(false);
  const [wikiAcIndex, setWikiAcIndex] = useState(0);
  // wikiAcAbortRef / wikiAcDebounceRef removed — managed inside useDebouncedSearch

  // ── @ mention autocomplete state ──────────────────────────────────────────
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [mentionSuggestions, setMentionSuggestions] = useState<{ displayName: string; discordId: string | null }[]>([]);
  // {name, discordId} pairs the user picked from autocomplete; shipped with
  // chat:send so the Discord relay can map @name → <@discordId> precisely.
  const pendingMentionsRef = useRef<{ name: string; discordId: string }[]>([]);
  const [mentionMeta, setMentionMeta] = useState<{ query: string; atStart: number } | null>(null);
  const mentionDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Display-name override map: userId → resolved displayName.
  // Populated from user:identity_updated frames (same pattern as desktop
  // _knownDisplayNames dictionary). Used to correct history messages that
  // carried a stale or login-only username (e.g. "devotek" → "Devotek")
  // and to re-resolve names when the backend broadcasts a fresh identity.
  const knownDisplayNames = useRef<Map<string, string>>(new Map());
  // Parallel to knownDisplayNames: the latest cosmetics seen for a user, so a
  // colour/effect change back-applies to rendered history the same way a rename does.
  const knownCosmetics = useRef<Map<string, MessageCosmetics>>(new Map());

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContRef = useRef<HTMLDivElement>(null);
  // On the WEBSITE (not the Electron overlay) force a single scroll-to-bottom the
  // first time messages populate, so opening the page lands you at the latest
  // message. The in-game overlay (overlayShell) deliberately does NOT auto-jump.
  const didInitialScrollRef = useRef(false);
  // #313: Tracks whether the user is currently pinned to the bottom of the feed,
  // sampled from real scroll events (see isNearBottom). The auto-scroll effect
  // reads THIS — the user's actual intent — instead of re-measuring distance
  // after a (possibly tall) message has already been appended, which corrupts
  // the reading. Defaults true so a fresh feed pins to the latest message.
  const stickToBottomRef = useRef(true);
  // Timer used to debounce the initial cold-start scroll-to-bottom (Fix 2).
  // We reset the timer on each incoming messages batch during the initial-load
  // window and only fire scrollToBottom() once the feed has quieted for ~220ms.
  const initialScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // ── Lazy-load (top-scroll older history) state ───────────────────────────
  // We keep a generous global message cap so lazy-loaded older batches survive
  // a subsequent live append (the old -500 cap would trim them off the top).
  // Per-channel: how many rows we've loaded (drives the next fetch offset), and
  // which channels have reached the end of history (a batch < INITIAL_LIMIT).
  const lazyLoadedCountRef = useRef<Map<string, number>>(new Map());
  const lazyEndReachedRef = useRef<Set<string>>(new Set());
  // True while a top-scroll fetch is in flight — blocks overlapping fetches AND
  // tells the chat:history handler to PREPEND + preserve scroll instead of the
  // normal "merge + maybe pin to bottom" path.
  const lazyLoadingRef = useRef(false);
  const revealCachedHistoryRef = useRef<() => boolean>(() => false);
  const revealAllHistoryRef = useRef<() => void>(() => {});
  const resetRenderWindowRef = useRef<() => void>(() => {});
  const freezeRenderWindowRef = useRef<() => void>(() => {});
  // The channel a lazy fetch is currently in flight for (history frames for the
  // normal UUID path don't echo channelId, so we match on this + the rows).
  const pendingLazyChannelRef = useRef<string | null>(null);
  const pendingLazyBoundaryRef = useRef<string | null>(null);
  const lazyRequestGenerationRef = useRef(0);
  // scrollHeight captured immediately before a lazy prepend, so we can restore
  // scrollTop afterward and keep the viewport from jumping.
  const lazyScrollAnchorRef = useRef<number>(0);
  // Tracks which channelIds have already received a successful chat:history burst
  // this session. On WS reconnect (hide→show, network blip) we skip re-requesting
  // history for channels that already have data — preventing the visible "reload"
  // flash every time the overlay is toggled. Reset only on genuine identity changes
  // (mountKey bump / component remount) or explicit refresh (header refresh button).
  const historyLoadedChsRef = useRef<Set<string>>(new Set());
  const historyRequestedChsRef = useRef<Set<string>>(new Set());
  // Mirror of wsGameActive for the visibility handler (reads current value without
  // re-subscribing). Used to decide whether becoming-visible must force a reconnect.
  const wsGameActiveRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);
  // Offline outbox: queues chat:send frames while the WS is down, flushed on reconnect.
  // Inert in public mode (sendOrQueueChat gates on isPublicMode before enqueuing).
  const outboxRef = useRef<OutboxQueue>(new OutboxQueue());
  const [outboxCount, setOutboxCount] = useState(0);
  // In-game state from the Electron shell (Fallout 76 process running = true).
  // Undefined on the website (no relayBridge.onGameState) → treated as false.
  const inGameRef = useRef<boolean>(false);
  // Client-side message-ID dedup ring (~1000 entries). Backend may emit the same
  // chat:message more than once when the user has multiple WS sockets. Cap is 1000
  // so a burst on reconnect can't evict an id and allow a duplicate render.
  const seenMessageIdsRef = useRef<Set<string>>(new Set());
  const seenMessageIdQueueRef = useRef<string[]>([]);
  // Live giveaway state keyed by giveawayId — updated via giveaway:update WS events.
  // useRef avoids re-renders on every entry; card re-renders on setMessages trigger.
  const giveawayLiveStateRef = useRef<Map<string, { entryCount: number; status: string; winnerName?: string | null }>>(new Map());
  // Whether any giveaway is currently active — drives the ★ indicator on the Events tab.
  const [giveawayActive, setGiveawayActive] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Rich (contentEditable) input ref — used only when overlayShell is active.
  const richInputRef = useRef<HTMLDivElement>(null);
  const editingMessageRef = useRef<ChatMessage | null>(null);
  const editPendingRef = useRef(false);
  useEffect(() => { editingMessageRef.current = editingMessage; }, [editingMessage]);
  const richSelectionRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  // One-shot flag: when an external setInputText should land the caret at the END
  // (slash-command autocomplete) rather than restoring the saved offset. Consumed
  // and cleared by the rich-input sync effect on the next run.
  const caretToEndRef = useRef<boolean>(false);
  // Tracks whether the chat input had focus immediately before a state update
  // (e.g. chat:history repopulation) so we can restore it afterward.
  const inputWasFocusedRef = useRef<boolean>(false);
  const insertAtCaret = usePickerInsert(inputRef, inputText, setInputText);

  // ── Rich-input helpers (overlay-only contentEditable input) ──────────────
  // Serialize a contentEditable div's DOM back to a plain-text string where
  // custom emoji <img data-token="<:name:id>"> nodes become their token and
  // everything else is plain text. Preserves newlines from <br>/<div>.
  const serializeRichInput = useCallback((el: HTMLDivElement): string => {
    return serializeRichContent(el);
  }, []);

  const syncRichSelectionRef = useCallback((el: HTMLDivElement) => {
    const offsets = getRichSelectionOffsets(el);
    if (offsets) {
      richSelectionRef.current = offsets;
      return offsets;
    }
    const end = serializeRichInput(el).length;
    const fallback = { start: end, end };
    richSelectionRef.current = fallback;
    return fallback;
  }, [serializeRichInput]);

  // Stable callback wrapper over the top-level, unit-tested buildRichHtmlImpl
  // (which owns all HTML escaping/sanitization for the rich input). Kept as a
  // useCallback so the effect/handler dependency arrays below stay stable.
  const buildRichHtml = useCallback((text: string): string => buildRichHtmlImpl(text), []);

  // Insert a token (unicode char or <:name:id>) at the current caret position
  // in the contentEditable div, then update inputText state.
  const richInsertAtCaret = useCallback((token: string) => {
    const el = richInputRef.current;
    if (!el) { insertAtCaret(token); return; } // fallback to textarea
    const current = serializeRichInput(el);
    const liveSelection = getRichSelectionOffsets(el);
    const fallbackSelection = richSelectionRef.current;
    const next = insertTokenIntoText(
      current,
      liveSelection?.start ?? fallbackSelection.start,
      liveSelection?.end ?? fallbackSelection.end,
      token,
      255,
    );

    // Rebuild from the canonical plain-text model immediately so rapid picker
    // clicks reuse the advanced caret and the composer keeps emoji inline.
    el.innerHTML = buildRichHtml(next.text);
    el.focus();
    placeRichCaretAtOffset(el, next.caretOffset);
    richSelectionRef.current = { start: next.caretOffset, end: next.caretOffset };
    setInputText(next.text);
  }, [setInputText, buildRichHtml, serializeRichInput, insertAtCaret]);

  // Sync the rich input's HTML to the current inputText whenever it changes
  // from OUTSIDE (e.g. slash-command autocomplete sets inputText directly,
  // emoji insert, clear-on-send). We only overwrite if the serialized content
  // differs to avoid caret jumps.
  //
  // [inputText] dep array is intentional: running on every render caused caret
  // resets mid-keystroke (chars prepended/reordered). The guard (serialize !==
  // inputText) means normal typing — where onInput already called setInputText —
  // produces no DOM rewrite. Only genuine external sets (autocomplete, emoji,
  // clear-on-send) trigger a rewrite. On rewrite, the caret offset is saved and
  // restored (clamped) rather than unconditionally collapsing to end.
  useEffect(() => {
    const el = richInputRef.current;
    if (!el || !overlayShell) return;
    const current = serializeRichInput(el);
    if (current === inputText) return; // DOM already matches — nothing to do

    const savedOffset = getRichSelectionOffsets(el)?.start ?? richSelectionRef.current.start;
    // Consume the one-shot "caret to end" flag (set by slash-command autocomplete).
    const forceToEnd = caretToEndRef.current;
    caretToEndRef.current = false;

    el.innerHTML = buildRichHtml(inputText);

    // Restore caret (or, for command completions, collapse to end) after the
    // programmatic set.
    requestAnimationFrame(() => {
      const target = richInputRef.current;
      if (!target) return;
      const caretOffset = resolveExternalSetCaret(inputText.length, savedOffset, forceToEnd);
      placeRichCaretAtOffset(target, caretOffset);
      richSelectionRef.current = { start: caretOffset, end: caretOffset };
    });
  }, [inputText]); // eslint-disable-line react-hooks/exhaustive-deps
  // ^^ Intentionally omitting buildRichHtml/serializeRichInput/overlayShell —
  // they are stable (useCallback/useMemo or module-level), and including them
  // would widen the dep array without benefit. If they ever become unstable,
  // wrap them with useCallback/useMemo before adding here.

  const activeSubIdRef = useRef(activeSubId);
  const pmViewRef = useRef<'inbox' | string>('inbox');
  // The caller's guild id (ref mirror for the once-registered WS/IPC handlers).
  const myGuildIdRef = useRef<string | null>(null);
  // Guild id whose history was requested this WS session (dedups guild:history).
  const requestedGuildHistoryRef = useRef<string | null>(null);
  // Whether guild chat is the visible view, and which Guild view is showing
  // (ref mirrors for keybind cycling).
  const guildChatOpenRef = useRef(false);
  const guildViewRef = useRef<GuildTabView>('chat');
  const allChannelsRef = useRef<Channel[]>([]);
  const refetchChannelsRef = useRef<(() => void) | null>(null);
  const presenceRefetchRef = useRef<(() => void) | null>(null);
  const prevServerTabIdRef = useRef<string | null>(null);
  const channelsHaveLoadedRef = useRef(false);

  // Auto-grow textarea
  useEffect(() => {
    const ta = inputRef.current;
    if (!ta) return;
    ta.style.height = '18px';
    ta.style.height = Math.min(ta.scrollHeight, 90) + 'px';
  }, [inputText]);

  // Fetch hierarchical channels
  const { data: staticChannels, refetch: refetchChannels } = useQuery({
    queryKey: ['channels'],
    queryFn: () => api.get<Channel[]>('/api/channels').then(d => d ?? []),
  });
  const [bridgeState, setBridgeState] = useState<BridgeState>(INACTIVE_BRIDGE);
  // Display continuity only; never use this remembered room to authorize sends.
  const [lastBridgeChannelId, setLastBridgeChannelId] = useState<string | null>(null);
  const bridgeStateRef = useRef<BridgeState>(INACTIVE_BRIDGE);
  // IDs restored by bridge:history remain in the canonical collection so the
  // Server subtab can show its full room history. General uses this marker only
  // to clip replay rows to the static feed's currently loaded time horizon.
  const bridgeReplayIdsRef = useRef<Set<string>>(new Set());
  const channelsRaw = useMemo(() => {
    const channelId = bridgeState.status === 'ready' ? bridgeState.channelId : lastBridgeChannelId;
    if (!staticChannels || !overlayShell || isPublicMode || !channelId) return staticChannels;
    const parent = staticChannels.find(c => c.name.toLowerCase() === 'fallout 76') ?? staticChannels[0];
    return staticChannels.map(c => c !== parent ? c : { ...c, children: [...(c.children ?? []), {
      id: channelId, name: 'Server', color: c.color, parentId: c.id,
      allowGifs: false, allowEmojis: true,
    }] });
  }, [staticChannels, bridgeState, lastBridgeChannelId, overlayShell, isPublicMode]);
  useEffect(() => { refetchChannelsRef.current = () => refetchChannels(); }, [refetchChannels]);

  // Live app version — the LATEST published release from GET /api/version, NOT the
  // build-time __APP_VERSION__ define (which freezes at dev-server start). On the
  // website overlayShell is null → relative '/api/version'; in the Electron overlay
  // a relative fetch won't resolve, so prefix the relay HTTP base (same base used
  // for avatars). Falls back to the build-time constant if the fetch fails.
  const { data: liveVersion } = useQuery({
    queryKey: ['app-version'],
    queryFn: async () => {
      const relayBase = getOverlayShell()?.relayBase;
      const base = relayBase ? relayBase.replace(/\/$/, '') : '';
      const res = await fetch(`${base}/api/version`);
      if (!res.ok) throw new Error(`version ${res.status}`);
      const json = await res.json();
      const v = json?.data?.version;
      // Reject the backend's "no release yet" placeholder (e.g. "—") — anything
      // without a digit isn't a real version, so fall back to the build version.
      if (typeof v !== 'string' || !/\d/.test(v)) throw new Error('no version');
      return v;
    },
    staleTime: 60_000,
  });
  // Electron overlay only: the REAL running app version + relay host, from the
  // shell bridge (getInfo). We prefer the actual running version over the
  // latest-PUBLISHED liveVersion so the footer reflects what the user is running
  // — a dev/QA build shows e.g. "1.3.91-dev", not the newest release on the
  // relay. The website (no shell) keeps liveVersion (the latest available).
  const [shellInfo, setShellInfo] = useState<{ appVersion?: string; relayHost?: string } | null>(null);
  const displayVersion = (overlayShell && shellInfo?.appVersion) || liveVersion || __APP_VERSION__;
  // Mirror displayVersion into a ref so the long-lived WS message handler (whose
  // effect deps are [wsGate, wsReconnectTick]) always compares against the CURRENT
  // installed/displayed version — not the value captured when the socket connected
  // (displayVersion arrives async from the shell bridge / GET /api/version).
  const displayVersionRef = useRef(displayVersion);
  useEffect(() => { displayVersionRef.current = displayVersion; }, [displayVersion]);
  const [updateAvailableVersion, setUpdateAvailableVersion] = useState<string | null>(null);
  // DEV indicator: website dev-server (localhost) OR overlay on a non-prod relay.
  const isDevEnv = (typeof window !== 'undefined' && window.location.hostname === 'localhost')
    || (!!overlayShell && !!shellInfo?.relayHost && !isProdRelayHost(shellInfo.relayHost));

  // ── Live keybinds (Electron overlay only) ─────────────────────────────────
  // The shell registers global hotkeys and pushes the live map here so the footer
  // help text shows the user's ACTUAL bound keys (and updates when they rebind).
  const [shellKeybinds, setShellKeybinds] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    if (!overlayShell) return;
    const bridge = (window as any).relayBridge;
    bridge?.getInfo?.().then((info: any) => {
      if (info?.keybinds) setShellKeybinds(info.keybinds);
      setShellInfo({ appVersion: info?.appVersion, relayHost: info?.relayHost });
    }).catch(() => {});
    return bridge?.onKeybinds?.((kb: Record<string, string>) => setShellKeybinds(kb));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Open guild chat (Guild main tab, chat sub-tab). Used by the "Guild chat"
  // keybind, channel tags and after create/join/accept.
  const openGuildChat = useCallback(() => {
    setActiveMainId(GUILD_MAIN_ID);
    setGuildView('chat');
  }, []);

  // Ref mirrors for values that the once-registered onCommand handler needs to read fresh.
  // fo76Subs change as channels load; storing in refs avoids re-registering the
  // IPC listener on every render.
  const fo76SubsRef     = useRef<SubChannel[]>([]);
  const fo76MainIdRef   = useRef<string | null>(null);
  const activeMainIdRef = useRef<string>('');
  const channelFiltersRef = useRef(settings.channelFilters);
  channelFiltersRef.current = settings.channelFilters;

  // ── Overlay command handler (Electron shell only) ────────────────────────────
  // Registered once on mount; reads fresh state via refs. Handles:
  //   channel:next / channel:prev  — unified cycle, same order as the HUD: FO76 subs
  //                                   (General…Raids), each Guild view (chat, roster,
  //                                   settings, directory), then PM, wrapping both ways.
  //   tab:fo76                     — switch to the FO76 main tab (General sub) + focus input.
  //   guild:open                   — "Guild chat" keybind: open guild chat (directory
  //                                   when the caller has no guild).
  //   settings:open                — delegated to existing shell.ts handlers via DOM events.
  useEffect(() => {
    if (!overlayShell) return;
    const bridge = (window as any).relayBridge;
    if (!bridge?.onCommand) return;

    return bridge.onCommand((cmd: string) => {
      // tab:fo76 — jump to FO76 main tab, land on General sub. Does NOT focus the
      // input: the `/` keybind only switches tabs and leaves keyboard focus with
      // the game. The user presses Insert (focus-to-chat) when they want to type.
      if (cmd === 'tab:fo76') {
        const fo76 = fo76SubsRef.current;
        const general = tabLayoutRef.current.ready ? fallbackTab(fo76, tabLayoutRef.current.prefs.hidden) : fo76.find(s => s.name?.toLowerCase() === 'general') ?? fo76[0];
        const mainId = general?.parentId ?? fo76MainIdRef.current;
        if (mainId) setActiveMainId(mainId);
        if (general) setActiveSubId(general.id);
        return;
      }

      // guild:open — the single "Guild chat" keybind.
      if (cmd === 'guild:open') {
        activeMainIdRef.current = GUILD_MAIN_ID;
        setActiveMainId(GUILD_MAIN_ID);
        setGuildView(myGuildIdRef.current ? 'chat' : 'directory');
        return;
      }

      // channel:next / channel:prev — unified cycle across FO76 subs, Guild views and PM.
      if (cmd === 'channel:next' || cmd === 'channel:prev') {
        const dir = cmd === 'channel:next' ? 1 : -1;
        const fo76Subs    = fo76SubsRef.current;
        const curMainId   = activeMainIdRef.current;
        const curSubId    = activeSubIdRef.current;

        const hidden = tabLayoutRef.current.ready
          ? new Set(fo76Subs.filter(sub => tabLayoutRef.current.prefs.hidden.includes(tabKey(sub.id))).map(sub => sub.id))
          : hiddenChannelIdSet(channelFiltersRef.current, fo76Subs);
        const slots = navigationSlots(fo76Subs.filter(sub => !hidden.has(sub.id)),
          { hasGuild: !!myGuildIdRef.current, isPublicMode });
        const next = nextConversation(slots, { mainId: curMainId, subId: curSubId, guildView: guildViewRef.current },
          { guildMainId: GUILD_MAIN_ID, pmMainId: PM_MAIN_ID }, dir);
        if (!next) return;
        const from = curMainId === GUILD_MAIN_ID ? `guild:${guildViewRef.current}` : curMainId === PM_MAIN_ID ? 'pm' : curSubId;
        const to = next.kind === 'guild' ? `guild:${next.view}` : next.kind === 'pm' ? 'pm' : next.id;
        bridge.logDiag?.(`[navigation] source=${cmd} from=${from} to=${to}`);
        // Update refs synchronously too: two commands in one render turn must
        // advance twice, not both read the previous committed selection.
        if (next.kind === 'guild') {
          activeMainIdRef.current = GUILD_MAIN_ID;
          guildViewRef.current = next.view;
          guildChatOpenRef.current = next.view === 'chat';
          setActiveMainId(GUILD_MAIN_ID);
          setGuildView(next.view);
        } else if (next.kind === 'pm') {
          activeMainIdRef.current = PM_MAIN_ID;
          guildChatOpenRef.current = false;
          setActiveMainId(PM_MAIN_ID);
        } else {
          guildChatOpenRef.current = false;
          activeMainIdRef.current = next.parentId;
          activeSubIdRef.current = next.id;
          setActiveMainId(next.parentId);
          setActiveSubId(next.id);
        }
        return;
      }
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps — registered once on mount; reads via refs

  // Auto-switch on server-tab appear/disappear
  useEffect(() => {
    if (!channelsRaw) return;
    const allSubs = channelsRaw.flatMap(c => c.children || []);
    const serverTab = allSubs.find(c => c.id.startsWith('server:')) ?? null;
    const prevId = prevServerTabIdRef.current;
    prevServerTabIdRef.current = serverTab?.id ?? null;
    channelsHaveLoadedRef.current = true;

    if (!serverTab && activeSubIdRef.current.startsWith('server:')) {
      // Server tab gone — switch to General sub or first available sub
      const generalSub = allSubs.find(c => c.name?.toLowerCase() === 'general') ?? allSubs[0];
      if (generalSub) {
        setActiveSubId(generalSub.id);
      } else if (channelsRaw[0]) {
        const subs = channelsRaw[0].children || [];
        setActiveSubId(subs[0]?.id ?? channelsRaw[0].id);
      }
    } else if (serverTab && prevId && prevId !== serverTab.id && activeSubIdRef.current === prevId) {
      // Follow a confirmed room change only when the user was viewing Server.
      const parent = channelsRaw.find(c => (c.children || []).some(s => s.id === serverTab.id));
      if (parent) setActiveMainId(parent.id);
      setActiveSubId(serverTab.id);
    }
  }, [channelsRaw]); // eslint-disable-line react-hooks/exhaustive-deps

  // PM and Guild retain the last channel selection for returning to chat.
  // That remembered sub-tab must not activate the public server feed here.
  const isOnServerChannel = activeMainId !== PM_MAIN_ID
    && activeMainId !== GUILD_MAIN_ID
    && activeSubId.startsWith('server:');
  const isBridgeChannel = isOnServerChannel && bridgeState.status === 'ready' && activeSubId === bridgeState.channelId;
  // Canonical rooms remain bridge views even between a fresh binding and the
  // selection effect following that room. Never activate the legacy roster then.
  const isBridgeServerView = isOnServerChannel
    && (activeSubId.startsWith('server:r:') || activeSubId === lastBridgeChannelId);
  const legacyServerRosterActive = isOnServerChannel && !isBridgeChannel && !isBridgeServerView;
  const adminFeedActive = isAdmin && legacyServerRosterActive;

  const { data: feedData } = useQuery({
    queryKey: ['server-feed'],
    queryFn: () => api.get<ServerFeedMessage[]>('/api/presence/server-messages?limit=100'),
    enabled: adminFeedActive,
  });
  useEffect(() => { if (feedData) setFeedMessages(feedData); }, [feedData]);

  const { data: membersData, refetch: refetchMembers } = useQuery({
    queryKey: ['same-server-members'],
    queryFn: () => api.get<{ serverEndpoint: string | null; users: ServerMember[]; totalChatMod: number; allPlayers: string[] | null }>('/api/presence/same-server'),
    enabled: legacyServerRosterActive,
    refetchInterval: legacyServerRosterActive ? 10_000 : false,
  });
  useEffect(() => {
    presenceRefetchRef.current = legacyServerRosterActive ? () => { void refetchMembers(); } : null;
  }, [refetchMembers, legacyServerRosterActive]);
  useEffect(() => {
    if (membersData) {
      setServerMembers(membersData.users || []);
      setTotalChatMod(membersData.totalChatMod ?? membersData.users?.length ?? 0);
      setAllPlayers(membersData.allPlayers ?? null);
    } else if (!isOnServerChannel) {
      setServerMembers([]);
      setTotalChatMod(0);
      setAllPlayers(null);
    }
  }, [membersData, isOnServerChannel]);

  // ── Guild queries ────────────────────────────────────────────────────────────
  const isOnGuildTab = activeMainId === GUILD_MAIN_ID;
  const [debouncedGuildSearch, setDebouncedGuildSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedGuildSearch(guildSearch), 300);
    return () => clearTimeout(t);
  }, [guildSearch]);

  // Caller membership + pending invites/applications. Auth only: public
  // visitors never have membership data (public-mode hard lockdown).
  const { data: guildMeData } = useQuery({
    queryKey: ['guild-me', user?.id],
    queryFn: () => loadGuildMe(() => api.get('/api/guilds/me')),
    enabled: !isPublicMode,
    staleTime: 10_000,
    retry: 1,
    refetchInterval: query => guildRecoveryInterval(query.state.status),
  });

  // Ranked directory (server order). Public visitors hit the read-only public
  // endpoint through a plain fetch (api.get would expect auth).
  const guildDirectoryKnownOff = isPublicMode ? false : guildMeData === null;
  const {
    data: guildDirectory, refetch: refetchGuildDirectory, isError: guildDirectoryError,
  } = useQuery({
    queryKey: ['guilds', debouncedGuildSearch, guildRecruitmentFilter, isPublicMode, user?.id],
    queryFn: () => {
      const query = guildDirectoryQuery({ q: debouncedGuildSearch, recruitment: guildRecruitmentFilter });
      return loadGuildDirectory(() => (
        isPublicMode
          ? fetch(`/api/guilds/public${query}`).then(readPublicGuildDirectory)
          : api.get(`/api/guilds${query}`)
      ));
    },
    enabled: !guildDirectoryKnownOff && (isOnGuildTab || isPublicMode),
    staleTime: 10_000,
    retry: 1,
    refetchInterval: query => guildRecoveryInterval(query.state.status),
  });

  // The Guild tab hides only on an explicit 404 (feature disabled).
  const guildsAvailable: boolean | null = isPublicMode
    ? (guildDirectory === undefined ? null : guildDirectory !== null)
    : (guildMeData === undefined ? null : guildMeData !== null);
  const guildMe = isPublicMode ? null : (guildMeData ?? null);
  const myGuild = guildMe?.guild ?? null;
  const myGuildId = myGuild?.id ?? null;
  const guildPerms = guildPermissions(guildMe?.rank ?? null);
  const guildTabs = guildSubTabs({ hasGuild: !!myGuild, isPublicMode });
  const effectiveGuildView = resolveGuildView(guildView, { hasGuild: !!myGuild, isPublicMode });
  const inGuildChat = isOnGuildTab && effectiveGuildView === 'chat' && !!myGuild && !isPublicMode;
  const pendingGuildCount = isPublicMode ? 0 : (guildMe?.invites.length ?? 0);
  useEffect(() => { myGuildIdRef.current = myGuildId; }, [myGuildId]);
  useEffect(() => { guildChatOpenRef.current = inGuildChat; }, [inGuildChat]);
  useEffect(() => { guildViewRef.current = effectiveGuildView; }, [effectiveGuildView]);

  // id -> {name, color} for channel tags and the moderator guild-mute list.
  const knownGuilds = useMemo(() => {
    const map = new Map<string, { id: string; name: string; color: string; tag: string | null }>();
    for (const g of guildDirectory?.guilds ?? []) map.set(g.id, { id: g.id, name: g.name, color: g.color ?? primaryColor, tag: g.tag });
    if (myGuild) map.set(myGuild.id, { id: myGuild.id, name: myGuild.name, color: myGuild.color ?? primaryColor, tag: myGuild.tag });
    for (const id of settings.mutedGuildIds ?? []) {
      if (!map.has(id)) map.set(id, { id, name: `Guild ${id.slice(0, 6)}`, color: primaryColor, tag: null });
    }
    return map;
  }, [guildDirectory, myGuild, settings.mutedGuildIds, primaryColor]);
  const knownGuildList = useMemo(() => [...knownGuilds.values()], [knownGuilds]);

  const guildUi: GuildUi = useMemo(() => ({
    primaryColor, textColor: textRgba, dimText, fontFamily: theme.fontFamily, fontSize,
    borderColor: hexToRgba(primaryColor, 0.35),
    inputBg: 'rgba(0,0,0,0.45)',
    panelBg: 'rgba(8,10,8,0.97)',
  }), [primaryColor, textRgba, dimText, theme.fontFamily, fontSize]);

  const invalidateGuildQueries = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['guild-me'] });
    queryClient.invalidateQueries({ queryKey: ['guilds'] });
    queryClient.invalidateQueries({ queryKey: ['guild-members'] });
    queryClient.invalidateQueries({ queryKey: ['guild-applications'] });
  }, [queryClient]);

  const respondToGuildInvite = useCallback(async (inv: GuildInvite, action: 'accept' | 'decline') => {
    setGuildInviteToasts(prev => prev.filter(t => t.id !== inv.id));
    try {
      await api.post(`/api/guilds/invites/${encodeURIComponent(inv.id)}/${action}`);
      if (action === 'accept') openGuildChat();
    } catch (err) {
      showActionToast('err', guildErrorMessage(err, `Could not ${action} the invite.`));
    } finally {
      invalidateGuildQueries();
    }
  }, [invalidateGuildQueries, openGuildChat, showActionToast]);

  const inviteToGuild = useCallback(async (userId: string, username: string) => {
    if (!myGuildId) return;
    try {
      await api.post(`/api/guilds/${encodeURIComponent(myGuildId)}/invite`, { userId });
      showActionToast('ok', `Invited ${username} to ${myGuild?.name ?? 'your guild'}.`);
    } catch (err) {
      showActionToast('err', guildErrorMessage(err, `Could not invite ${username}.`));
    }
  }, [myGuildId, myGuild?.name, showActionToast]);

  const uploadGuildEmblem = useCallback(async (file: File): Promise<string> => {
    const form = new FormData();
    form.append('image', file);
    const res = await api.post<{ url?: string; data?: { url?: string } }>('/api/guilds/upload-emblem', form);
    const url = res?.url ?? res?.data?.url;
    if (typeof url !== 'string' || !url) throw new Error('Upload failed');
    return url;
  }, []);

  // Fetch slash commands once on mount
  const { data: commandsRaw } = useQuery({
    queryKey: ['commands'],
    queryFn: () => api.get<SlashCommand[]>('/api/commands').then(d => d ?? []),
  });

  const allCommands: SlashCommand[] = useMemo(() => {
    const fetched = (commandsRaw || []).filter(c => c.trigger && c.trigger.startsWith('/'));
    // Exclude any DB command whose trigger is already covered by a hardcoded entry,
    // including the stale seeded '/report' and '/apply' rows.
    const builtinTriggers = new Set([
      '/help',
      '/report', // stale seed — replaced by /report bug + /report player
      ...BUILTIN_RELAYS.map(b => b.cmd.trigger),
      ...BUILTIN_FORMS.map(c => c.trigger),
    ]);
    const dbOnly = fetched.filter(c => !builtinTriggers.has(c.trigger));
    const serverCommands: SlashCommand[] = overlayShell ? [{ trigger: '/s', description: 'Send to Server', requiresArgs: true, actionType: 'relay' }] : [];
    return [SYNTHETIC_HELP, ...BUILTIN_RELAYS.map(b => b.cmd), ...serverCommands, ...BUILTIN_FORMS, ...dbOnly.filter(c => !overlayShell || c.trigger !== '/s')];
  }, [commandsRaw, overlayShell]);

  // Input text color — tint to channel/guild badge color as soon as a relay trigger is recognised
  const inputRelayColor: string | null = useMemo(() => {
    const spaceIdx = inputText.indexOf(' ');
    const typedTrigger = (spaceIdx < 0 ? inputText : inputText.slice(0, spaceIdx)).toLowerCase();
    if (typedTrigger.length < 2) return null;
    // /c tints to the caller's guild color.
    if (typedTrigger === '/c') return myGuild?.color ?? primaryColor;
    const relay = BUILTIN_RELAYS.find(b => b.cmd.trigger === typedTrigger);
    if (!relay) return null;
    if (relay.channelId === null) return relay.fallbackColor || primaryColor;
    const allChs = (channelsRaw || []).flatMap(c => [c, ...(c.children || [])]);
    const ch = allChs.find(c => c.id === relay.channelId);
    // prefer DB color; fall back to hardcoded default so tint always works
    return (ch?.color && ch.color.length > 0) ? ch.color : (relay.fallbackColor || primaryColor);
  }, [inputText, channelsRaw, primaryColor, myGuild?.color]);

  const acSuggestions: SlashCommand[] = useMemo(() => {
    if (!inputText.startsWith('/')) return [];
    const lower = inputText.toLowerCase();
    return allCommands.filter(c => c.trigger.toLowerCase().startsWith(lower));
  }, [inputText, allCommands]);

  const preferenceScope = overlayShell ? tabPreferenceScope(overlayShell.relayBase, user?.id) : null;
  const [roomMutes, setRoomMutes] = useState<{ scope: string | null; ids: string[]; labels: Record<string, string> }>({ scope: null, ids: [], labels: {} });
  const mutedServerRooms = roomMutes.scope === preferenceScope ? roomMutes.ids : [];
  const moderationEnabled = !!overlayShell && !isPublicMode && isMod;
  const liveViewRef = useRef({ visible: true, muted: [] as string[], enabled: false, unreadEnabled: true, selectedChannelId: '' });
  liveViewRef.current = { visible: overlayVisible && !shellCollapsed, muted: mutedServerRooms, enabled: moderationEnabled, unreadEnabled: settings.showUnreadDots !== false,
    selectedChannelId: activeMainId === GUILD_MAIN_ID || activeMainId === PM_MAIN_ID ? '' : activeSubId };
  useEffect(() => {
    if (settings.showUnreadDots === false) setUnreadChannels({});
  }, [settings.showUnreadDots]);
  useEffect(() => {
    let prefs = readMutedRoomPreferences(null);
    try { if (preferenceScope) prefs = readMutedRoomPreferences(JSON.parse(localStorage.getItem(`fcm-server-mutes:${preferenceScope}`) ?? '[]')); } catch { /* malformed local preference */ }
    setRoomMutes({ scope: preferenceScope, ...prefs });
    setModeratorRows([]); setModeratorHistoryPage([]); setUnreadChannels({}); unreadSeenRef.current.clear(); setServerMuteMenu(null);
  }, [preferenceScope]);
  useEffect(() => {
    if (!roomMutes.scope || roomMutes.scope !== preferenceScope) return;
    try { localStorage.setItem(`fcm-server-mutes:${roomMutes.scope}`, JSON.stringify({ version: 1, ids: roomMutes.ids, labels: roomMutes.labels })); } catch { /* storage unavailable */ }
  }, [roomMutes, preferenceScope]);
  const toggleServerMute = (channelId: string) => {
    if (!moderationEnabled || !preferenceScope) return;
    const ids = normalizeMutedRooms(mutedServerRooms.includes(channelId) ? mutedServerRooms.filter(id => id !== channelId) : [...mutedServerRooms, channelId]);
    const displayId = [...moderatorRows, ...moderatorHistoryPage].find(row => row.channelId === channelId)?.serverDisplayId;
    const prefs = readMutedRoomPreferences({ ids, labels: { ...roomMutes.labels, ...(displayId ? { [channelId]: displayId } : {}) } });
    setRoomMutes({ scope: preferenceScope, ...prefs });
    setUnreadChannels(prev => { const next = { ...prev }; delete next[channelId]; return next; });
    setServerMuteMenu(null);
  };
  useEffect(() => {
    if (!moderationEnabled || !connected || !mutedServerRooms.length) return;
    // Deliberately wait for subscription authorization, and never infer expiry
    // from missing history rows or a temporary transport failure.
    const timer = setInterval(() => {
      if (moderatorAccessRef.current && wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'server:moderation:prune-mutes', payload: { channelIds: mutedServerRooms } }));
      }
    }, 30_000);
    return () => clearInterval(timer);
  }, [moderationEnabled, connected, roomMutes]);
  useEffect(() => {
    if (!moderationEnabled) { moderatorAccessRef.current = false; setModeratorRows([]); setModeratorHistoryPage([]); setServerMuteMenu(null); }
    if (connected && wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(JSON.stringify({ type: 'server:moderation:subscribe', payload: { enabled: moderationEnabled } }));
  }, [moderationEnabled, connected]);
  // Walk authorized history pages automatically, one response at a time. Delay
  // each request to avoid a burst; cancel on disconnect, revocation or unmount.
  useEffect(() => {
    if (!moderationEnabled || !connected || !moderatorCursor || moderatorUnavailable
      || moderatorCursor.length > 128
      || (moderatorRequestedCursor.current !== null && moderatorCursor <= moderatorRequestedCursor.current)) return;
    const socket = wsRef.current;
    const timer = setTimeout(() => {
      if (!moderatorAccessRef.current || socket !== wsRef.current || socket?.readyState !== WebSocket.OPEN) return;
      moderatorRequestedCursor.current = moderatorCursor;
      socket.send(JSON.stringify({ type: 'server:moderation:history', payload: { cursor: moderatorCursor } }));
    }, 5500); // Stay below the existing six history requests per 30s limit.
    return () => clearTimeout(timer);
  }, [moderationEnabled, connected, moderatorCursor, moderatorUnavailable]);
  const markLiveUnread = (row: { id: string; channelId: string; userId?: string }, replay = false) => {
    if (!overlayShell || isPublicMode || !row.id || !row.channelId) return;
    const duplicate = unreadSeenRef.current.has(row.id);
    unreadSeenRef.current.add(row.id);
    if (unreadSeenRef.current.size > 1500) unreadSeenRef.current.delete(unreadSeenRef.current.values().next().value!);
    const inView = row.channelId === liveViewRef.current.selectedChannelId;
    if (liveViewRef.current.unreadEnabled && shouldMarkChannelUnread({ self: row.userId === myUserIdRef.current, replay, duplicate,
      muted: liveViewRef.current.muted.includes(row.channelId), visible: liveViewRef.current.visible, inView })) {
      setUnreadChannels(prev => ({ ...prev, [row.channelId]: true }));
    }
  };
  const preferenceTabs = useMemo(() => (channelsRaw ?? []).flatMap(c => c.children ?? []), [channelsRaw]);
  const tabLayout = useSubtabPreferences(preferenceScope, preferenceTabs, settings.channelFilters);
  const tabLayoutRef = useRef(tabLayout);
  tabLayoutRef.current = tabLayout;
  const defaultSelection = useRef<{ scope: string | null; started: boolean; serverAvailable: boolean }>({ scope: null, started: false, serverAvailable: false });
  useEffect(() => {
    pointerTabDrag.current = null;
    setSubtabMenu(null); setTabDrag(null); setSubtabSettings(false);
  }, [preferenceScope]);
  useEffect(() => {
    if (!overlayShell) return;
    const open = () => { if (preferenceScope) setSubtabSettings(true); };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { pointerTabDrag.current = null; setTabDrag(null); setSubtabMenu(null); setSubtabSettings(false); }
    };
    window.addEventListener('fcm-subtab-settings', open);
    window.addEventListener('keydown', escape);
    return () => { window.removeEventListener('fcm-subtab-settings', open); window.removeEventListener('keydown', escape); };
  }, [preferenceScope, overlayShell]);

  const mainChannels = useMemo(() => (channelsRaw || [])
    .filter(c => c.parentId === null)
    .map(c => isPublicMode
      // In public mode strip server: virtual sub-channels from each main channel.
      ? { ...c, children: (c.children || []).filter((s: SubChannel) => !s.id.startsWith('server:')) }
      : overlayShell ? { ...c, children: orderedTabs(c.children ?? [], c.id, tabLayout.prefs) } : c
    ), [channelsRaw, isPublicMode, overlayShell, tabLayout.prefs]);

  useEffect(() => {
    if (!preferenceScope || !tabLayout.ready || mainChannels.length === 0) return;
    if (defaultSelection.current.scope !== preferenceScope) defaultSelection.current = { scope: preferenceScope, started: false, serverAvailable: false };
    const state = defaultSelection.current;
    const available = mainChannels.flatMap(c => c.children ?? []);
    const transition = defaultTabTransition(available, tabLayout.prefs, state.started, state.serverAvailable);
    if (transition.select) {
      const next = transition.target;
      const parent = mainChannels.find(c => c.children?.some(s => s.id === next?.id)) ?? mainChannels[0];
      setActiveMainId(parent.id); setActiveSubId(next?.id ?? parent.id);
      state.started = true;
    }
    state.serverAvailable = transition.serverAvailable;
  }, [preferenceScope, tabLayout.ready, tabLayout.prefs, channelsRaw]); // mainChannels is derived from these inputs

  // ── Document title sync (Electron overlay window ONLY) ──────────────────────
  // On the website (overlayShell === null) the page/route owns document.title via
  // AdminLayout — do nothing here so we don't fight it or reintroduce the product
  // name into a browser tab. In Electron this sets the native window title.
  useEffect(() => {
    if (!overlayShell) return;
    if (!channelsRaw) return;
    const allChs = (channelsRaw || []).flatMap(c => [c, ...(c.children || [])]);
    const subCh = allChs.find(c => c.id === activeSubId);
    const mainCh = allChs.find(c => c.id === activeMainId);
    // The Guild and PM main tabs are not channels; the last sub-channel stays selected
    // underneath them, so name the tab itself.
    const channelName = activeMainId === GUILD_MAIN_ID ? 'Guild' : activeMainId === PM_MAIN_ID ? 'PM'
      : subCh?.name || mainCh?.name || '';
    document.title = channelName ? `${channelName} · Fallout Chat Mod` : 'Fallout Chat Mod';
  }, [activeMainId, activeSubId, channelsRaw, overlayShell]);

  // Keep allChannelsRef in sync and request history for every sub-channel whenever
  // channels arrive or update (handles WS-already-open case)
  useEffect(() => {
    const all = (channelsRaw || []).flatMap(c => [c, ...(c.children || [])]);
    allChannelsRef.current = all;
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN && all.length > 0) {
      for (const ch of all) {
        if (!ch.id.startsWith('server:') && !historyRequestedChsRef.current.has(ch.id)) {
          historyRequestedChsRef.current.add(ch.id);
          ws.send(JSON.stringify({ type: 'chat:history', payload: { channelId: ch.id, limit: 300 } }));
        }
      }
    }
  }, [channelsRaw]);

  // Auto-select first main channel; default sub is "General" if it exists,
  // otherwise stay on the main channel ID so feed view shows all sub-channel messages.
  useEffect(() => {
    if (mainChannels.length > 0 && !activeMainId) {
      const first = mainChannels[0];
      setActiveMainId(first.id);
      const subs = first.children || [];
      // Default to General (never the main channel itself — no chat there).
      const general = subs.find(s => s.name?.toLowerCase() === 'general') ?? subs[0];
      setActiveSubId(general ? general.id : first.id);
    }
  }, [mainChannels, activeMainId]);

  // Electron-only: subscribe to game-running state changes pushed by main.js.
  // Whenever the FO76 process appears or disappears, update inGameRef and
  // immediately send client:status { inGame } over the WS (if connected).
  useEffect(() => {
    const bridge = (window as any).relayBridge;
    if (!bridge?.onGameState) return; // website — no-op
    return bridge.onGameState((inGame: boolean) => {
      inGameRef.current = inGame;
      if (!inGame) {
        setLastBridgeChannelId(null);
        bridgeStateRef.current = INACTIVE_BRIDGE;
        setBridgeState(INACTIVE_BRIDGE);
        bridgeReplayIdsRef.current.clear();
        setMessages(clearBridgeSessionRows);
      }
      // Drive the WS gate: game running → connect; game closed → disconnect.
      wsGameActiveRef.current = inGame;
      setWsGameActive(inGame);
      try { bridge.logDiag?.(`[ws-gate] game-state inGame=${inGame}`); } catch { /* noop */ }
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'client:status', payload: { inGame } }));
      }
    });
  }, []);

  // Electron-only: overlay window visibility (hybrid WS gate). main.js pushes
  // visible=true on show (immediate) and visible=false on hide (after a 20s grace).
  useEffect(() => {
    const bridge = (window as any).relayBridge;
    if (!bridge?.onVisibility) return; // website — no-op, overlayVisible stays true
    return bridge.onVisibility((isVisible: boolean) => {
      setOverlayVisible(isVisible);
      try { bridge.logDiag?.(`[ws-gate] visibility visible=${isVisible}`); } catch { /* noop */ }
      // Becoming visible must reconnect promptly ONLY when the gate won't already
      // do it. onVisibility(true) fires on hidden->visible, so overlayVisible was
      // false. If the game was running (wsGameActive), the gate (overlayVisible ||
      // wsGameActive) was ALREADY true, so flipping overlayVisible true won't re-run
      // the WS effect — a socket that dropped mid-backoff needs the manual kick.
      // If the game was NOT running, the gate was false and is now flipping true,
      // which re-runs the WS effect on its own; kicking too would double-fire the
      // effect (the double-teardown seen in logs). So only kick in the game case.
      if (shouldForceReconnectOnVisible({
        isVisible,
        connected: connectedRef.current,
        wsGameActive: wsGameActiveRef.current,
        connectionInFlight: connectionInFlightRef.current,
      })) {
        try { bridge.logDiag?.('[ws-gate] visible — forcing reconnect (was disconnected)'); } catch { /* noop */ }
        connectionInFlightRef.current = true;
        setWsReconnectTick(n => n + 1);
      }
    });
  }, []);

  // Cosmetic visibility is independent of transport liveness. Hidden/offscreen
  // retained rows keep their messages and animation phase, but stop painting.
  useEffect(() => {
    const container = messagesContRef.current;
    if (!container) return;
    return observeNameMotion(container, overlayVisible);
  }, [activeMainId, activeSubId, effectiveGuildView, overlayVisible]);

  // Hybrid WS gate as ONE combined boolean. CRITICAL: the WS effect depends on
  // THIS, not on [overlayVisible, wsGameActive] separately — otherwise a flap in
  // either signal (esp. game-gate flapping) tears down + reconnects the WS even
  // when the connect decision is unchanged, and each reconnect re-fetches
  // chat:history = a visible "chat reload". Web (overlayShell null) is always true.
  // isPublicMode is included so that a session expiry (user -> null) immediately
  // feeds through the gate and triggers teardown rather than leaving the authed
  // WebSocket open until an unrelated wsGate change causes the effect to re-run.
  // See deriveWsShouldConnect (pure, unit-tested) for the gating policy.
  const wsShouldConnect = deriveWsShouldConnect({
    isPublicMode,
    overlayShell: !!overlayShell,
    overlayVisible,
    wsGameActive,
  });

  // Hysteresis gate: connect immediately, disconnect only after a 500 ms grace
  // (200 ms in dev). Prevents the double-teardown race — see useWsGate above.
  const wsGate = useWsGate(wsShouldConnect);

  // Watchdog: if the gate says we should be connected but we're not after 15 s
  // (e.g. a silent retry loop got stuck), bump reconnectTick to force the WS
  // effect to re-run and attempt a fresh connect.
  // wsReconnectTick is in deps so the watchdog restarts its timer after each
  // forced reconnect attempt — without it, the timer fires once and goes dead
  // (connected stays false, wsGate stays true → deps unchanged → no re-run).
  useEffect(() => {
    if (!wsGate || connected) return;
    const t = setTimeout(() => setWsReconnectTick(n => n + 1), import.meta.env.DEV ? 5_000 : 15_000);
    return () => clearTimeout(t);
  }, [wsGate, connected, wsReconnectTick]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keepalive: send client:status every 45 s while connected so Cloudflare's
  // 100 s idle-WS timeout never fires during quiet gameplay sessions.
  useEffect(() => {
    if (!connected) return;
    const t = setInterval(() => {
      const ws = wsRef.current;
      if (ws && ws.readyState === (ws as any).OPEN) {
        ws.send(JSON.stringify({ type: 'client:status', payload: { inGame: inGameRef.current } }));
      }
    }, 45_000);
    return () => clearInterval(t);
  }, [connected]);

  // WebSocket connection — skipped in public/logged-out mode (uses REST polling instead).
  // In the Electron overlay it connects when visible OR in-game, and only tears
  // down when the combined gate flips false (hidden AND game closed).
  useEffect(() => {
    if (isPublicMode) return;
    // Each time the effect re-runs (gate/tick change = manual retry trigger),
    // clear the terminal state so the user gets a fresh connect attempt.
    setAuthTerminalState(false);
    connectionInFlightRef.current = false;
    connectedRef.current = false;
    setConnected(false);
    if (!wsGate) {
      try { (window as any).relayBridge?.logDiag?.('[ws-gate] skip connect — hidden AND game not running'); } catch { /* noop */ }
      return;
    }
    let ws: WebSocket | undefined;
    let cancelled = false;
    let bridgeWatch: ReturnType<typeof setInterval> | undefined;
    const resetBridge = () => {
      moderatorAccessRef.current = false;
      setModeratorRows([]);
      setModeratorHistoryPage([]);
      moderatorRequestedCursor.current = null;
      setModeratorCursor(null); setModeratorUnavailable(false);
      clearInterval(bridgeWatch);
      bridgeStateRef.current = INACTIVE_BRIDGE;
      setBridgeState(INACTIVE_BRIDGE);
    };
    resetBridge();
    let retryTimeout: ReturnType<typeof setTimeout>;
    let fetchAbort: AbortController | undefined;
    // Tracks consecutive 401/403 responses from /auth/ws-ticket.
    // After 3 consecutive auth failures the retry loop stops and the component
    // surfaces a terminal "authentication expired" state. Non-auth failures
    // (network/5xx) reset this counter (they do not count toward the threshold).
    let consecutiveAuthFailures = 0;

    function connect(attempt = 0) {
      if (cancelled) return;
      connectionInFlightRef.current = true;
      clearTimeout(retryTimeout);
      fetchAbort?.abort();
      const ctrl = new AbortController();
      fetchAbort = ctrl;
      const abortTimer = setTimeout(() => ctrl.abort(), 10_000);
      fetch('/auth/ws-ticket', { credentials: 'include', signal: ctrl.signal })
        .then(r => {
          clearTimeout(abortTimer);
          if (r.status === 401 || r.status === 403) {
            // Auth failure — tag the error so the catch block can classify it.
            const err: Error & { isAuthFailure?: boolean } = new Error('Not authenticated');
            err.isAuthFailure = true;
            throw err;
          }
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.json();
        })
        .then(({ data }) => {
          if (cancelled || ctrl !== fetchAbort) return;
          // Successful ticket fetch — reset auth-failure counter and clear any
          // terminal state that was set by a previous run of this effect.
          consecutiveAuthFailures = 0;
          setAuthTerminalState(false);
          const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
          const socket = new WebSocket(`${protocol}://${window.location.host}/ws?ticket=${data.ticket}`);
          ws = socket;
          wsRef.current = socket;
          const isCurrent = () => !cancelled && wsRef.current === socket && ws === socket;

          socket.onopen = () => {
            if (!isCurrent()) { socket.close(); return; }
            connectionInFlightRef.current = false;
            connectedRef.current = true;
            historyRequestedChsRef.current = new Set(historyLoadedChsRef.current);
            setConnected(true);
            if (overlayShell) {
              const watch = () => { if (!cancelled && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'bridge:watch' })); };
              watch();
              bridgeWatch = setInterval(watch, 10_000);
            }
            // Flush any chat:send frames that were queued while offline.
            try {
              const r = outboxRef.current.flush((f) => ws!.send(f), Date.now());
              // size(), not 0 — flush retains entries if a send throws mid-drain.
              setOutboxCount(outboxRef.current.size());
              if (r.sent || r.dropped) {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                try { (window as any).relayBridge?.logDiag?.(`[outbox] flushed sent=${r.sent} dropped=${r.dropped}`); } catch { /* noop */ }
              }
            } catch {
              // flush threw unexpectedly — keep the remaining queue for the next reconnect
              setOutboxCount(outboxRef.current.size());
            }
            // Retain pagination baselines for cached channels; only the active
            // channel is rehydrated on recovery. Invalidate the old request.
            lazyRequestGenerationRef.current++;
            lazyLoadingRef.current = false;
            pendingLazyChannelRef.current = null;
            // Reset per-session guild-history dedup on every (re)connect.
            requestedGuildHistoryRef.current = null;
            // Request history for channels that haven't loaded yet this session.
            // Channels already in historyLoadedChsRef have existing messages — skip
            // them to avoid the visible "chat reload" flash on hide→show reconnects.
            // Missed live messages during disconnect will arrive as chat:message frames
            // going forward (the same stream continuity guarantee as any live session).
            const known = allChannelsRef.current;
            const alreadyLoaded = historyLoadedChsRef.current;
            const silentReconnect = alreadyLoaded.size > 0;
            if (silentReconnect) {
              try { (window as any).relayBridge?.logDiag?.(`[ws-gate] reconnect — silent (${alreadyLoaded.size} channels already loaded, state preserved)`); } catch { /* noop */ }
              // Show a transient notice so the user knows messages may have been
              // missed during the disconnect. Not shown in public mode (isPublicMode
              // guard is on the outer useEffect) or on first connect.
              setShowMissedMsgNotice(true);
              setTimeout(() => setShowMissedMsgNotice(false), 8_000);
            }
            // Channels to (re)hydrate: first-load channels PLUS the active channel
            // (always — the blank-after-show guard). See reconnectHistoryChannelIds.
            const historyChannelIds = reconnectHistoryChannelIds({
              activeChannelId: activeSubIdRef.current ?? null,
              alreadyLoaded,
              knownChannelIds: known.map(ch => ch.id),
            });
            for (const channelId of historyChannelIds) {
              if (!channelId.startsWith('server:')) {
                historyRequestedChsRef.current.add(channelId);
                socket.send(JSON.stringify({ type: 'chat:history', payload: { channelId, limit: 300 } }));
              }
            }
            // Re-hydrate guild chat on every (re)connect when the membership is
            // already known; otherwise the membership effect requests it later.
            const gid = myGuildIdRef.current;
            if (gid) {
              requestedGuildHistoryRef.current = gid;
              ws!.send(JSON.stringify(guildHistoryFrame()));
            }
            // Refetch channels on every (re)connect so the list is always current
            // even if channels:refresh events were missed during a disconnect.
            refetchChannelsRef.current?.();
            // Hydrate active-giveaway indicator on connect.
            fetch('/api/giveaways', { credentials: 'include' })
              .then(r => r.ok ? r.json() : null)
              .then(d => { if (d?.data?.length > 0) setGiveawayActive(true); })
              .catch(() => {});
            // Report in-game state immediately on connect. The Electron shell
            // populates inGameRef via onGameState; on the website it stays false
            // (web users are not game clients — correct to be OFFLINE for presence).
            ws!.send(JSON.stringify({ type: 'client:status', payload: { inGame: inGameRef.current } }));
          };
          socket.onclose = (ev?: { code?: number; reason?: string }) => {
            if (!isCurrent()) return;
            wsRef.current = null;
            connectionInFlightRef.current = false;
            connectedRef.current = false;
            lazyRequestGenerationRef.current++;
            lazyLoadingRef.current = false;
            pendingLazyChannelRef.current = null;
            resetBridge();
            setConnected(false);
            if (editPendingRef.current) {
              editPendingRef.current = false;
              setEditPending(false);
              showActionToast('err', 'Edit could not be saved. Please retry.');
            }
            // Log the close code + reason. Critical for diagnosing the in-game
            // reconnect storm: a 1006 (abnormal/no close frame) points at a
            // transport/proxy drop (Cloudflare idle, NIC sleep, AV), whereas a
            // 4001/4002/4008 is a backend decision (auth/ban/superseded). Without
            // this, the storm was undiagnosable from the logs.
            const code = ev?.code ?? 0;
            const reason = ev?.reason ? ` reason="${ev.reason}"` : '';
            if (!cancelled) {
              const delay = backoffDelay(attempt);
              try { (window as any).relayBridge?.logDiag?.(`[ws-gate] closed code=${code}${reason} — retry in ${Math.round(delay)}ms (attempt ${attempt + 1})`); } catch { /* noop */ }
              retryTimeout = setTimeout(() => connect(attempt + 1), delay);
            } else {
              try { (window as any).relayBridge?.logDiag?.(`[ws-gate] closed code=${code}${reason} — retry suppressed (cancelled)`); } catch { /* noop */ }
            }
          };

          socket.onmessage = (event) => {
            if (!isCurrent()) return;
            try {
              const frame = JSON.parse(event.data);
              if (frame.type === 'server:moderation:state') {
                moderatorAccessRef.current = liveViewRef.current.enabled && frame.payload?.status === 'ready';
                setModeratorUnavailable(liveViewRef.current.enabled && frame.payload?.status === 'unavailable');
                if (!moderatorAccessRef.current) { setModeratorRows([]); setModeratorHistoryPage([]); setModeratorCursor(null); moderatorRequestedCursor.current = null; setServerMuteMenu(null); }
                return;
              }
              if (frame.type === 'server:moderation:expired') {
                if (!liveViewRef.current.enabled || !moderatorAccessRef.current) return;
                const expired = normalizeMutedRooms(frame.payload?.channelIds);
                // Removing a mute must not resurrect its cached expired-room
                // rows in General. Ordinary membership/history is untouched.
                setModeratorRows(prev => prev.filter(row => !expired.includes(row.channelId)));
                setModeratorHistoryPage(prev => prev.filter(row => !expired.includes(row.channelId)));
                setServerMuteMenu(prev => prev && expired.includes(prev.channelId) ? null : prev);
                setRoomMutes(prev => {
                  if (!prev.scope || !prev.ids.some(id => expired.includes(id))) return prev;
                  const prefs = readMutedRoomPreferences({ ids: prev.ids.filter(id => !expired.includes(id)), labels: prev.labels });
                  return { scope: prev.scope, ...prefs };
                });
                return;
              }
              if (frame.type === 'server:moderation:messages') {
                if (!liveViewRef.current.enabled || !moderatorAccessRef.current) return;
                const rows = readModeratorRows(frame.payload?.messages);
                if (frame.payload?.historyReplay === true) setModeratorHistoryPage(prev => mergeModeratorRows(prev, rows));
                else setModeratorRows(prev => mergeModeratorRows(prev, rows));
                if (frame.payload?.historyReplay === true) setModeratorCursor(frame.payload.hasMore === true && typeof frame.payload.nextCursor === 'string' ? frame.payload.nextCursor : null);
                return;
              }
              if (frame.type === 'bridge:state') {
                const next = readBridgeState(frame.payload, !!overlayShell && !isPublicMode);
                bridgeStateRef.current = next;
                if (next.status === 'ready') setLastBridgeChannelId(next.channelId);
                setBridgeState(next);
                return;
              }
              if (frame.type === 'hud:open-url') {
                const hudUrl = hudOpenUrlFromFrame(frame, Boolean(overlayShell));
                if (hudUrl) openUrl(hudUrl);
                return;
              }
              if (frame.type === 'bridge:history' || frame.type === 'bridge:message') {
                const state = bridgeStateRef.current;
                const rows = Array.isArray(frame.payload?.messages) ? frame.payload.messages.filter((row: unknown) => {
                  if (!row || typeof row !== 'object') return false;
                  const r = row as Record<string, unknown>;
                  return typeof r.id === 'string' && typeof r.channelId === 'string' && typeof r.content === 'string' && typeof r.username === 'string';
                }) as ChatMessage[] : [];
                const belongsToCurrentBridge = state.status === 'ready'
                  && frame.payload?.bindingId === state.bindingId && frame.payload?.channelId === state.channelId;
                if (belongsToCurrentBridge && (frame.type === 'bridge:history' || frame.payload?.historyReplay === true)) {
                  for (const row of rows) bridgeReplayIdsRef.current.add(row.id);
                }
                setMessages(prev => bridgeStateRef.current === state ? mergeBridgeRows(prev, rows, state, frame.payload ?? {}, MESSAGE_CAP) : prev);
                if (belongsToCurrentBridge) {
                  const replay = frame.type === 'bridge:history' || frame.payload?.historyReplay === true;
                  // Use the same binding/ID validation as storage before any alert.
                  const accepted = mergeBridgeRows([], rows, state, frame.payload ?? {}, MESSAGE_CAP);
                  for (const row of accepted) {
                    const seen = seenMessageIdsRef.current.has(row.id) || bridgeReplayIdsRef.current.has(row.id);
                    if (!seenMessageIdsRef.current.has(row.id)) {
                      seenMessageIdsRef.current.add(row.id);
                      seenMessageIdQueueRef.current.push(row.id);
                    }
                    if (replay || seen) continue;
                    markLiveUnread(row, false);
                    const v = viewCtxRef.current;
                    const inView = v.feedId
                      ? (row.channelId === v.feedId || v.feedChildIds.includes(row.channelId))
                      : row.channelId === v.activeSubId;
                    if (inView) window.dispatchEvent(new Event('fcm-active-message'));
                    if (row.userId === myUserIdRef.current || !messageTriggersNotify(row.content,
                      myNamesRef.current, notifyKeywordsRef.current, chatEntities(row.metadata ?? null), myDiscordIdRef.current)) continue;
                    window.dispatchEvent(new CustomEvent('fcm-mention-appear', { detail: { chId: row.channelId } }));
                    playNotifySound();
                    if (!inView) setUnreadMentions(prev => ({ ...prev, [row.channelId]: (prev[row.channelId] || 0) + 1 }));
                    else dismissedMentionIdsRef.current.delete(row.id);
                  }
                  while (seenMessageIdQueueRef.current.length > 1000) {
                    const evicted = seenMessageIdQueueRef.current.shift();
                    if (evicted) seenMessageIdsRef.current.delete(evicted);
                  }
                }
                return;
              }
              if (frame.type === 'chat:message') {
                // Client-side dedup: backend may deliver the same frame more than
                // once (multi-tab / reconnect zombie). Skip if id already rendered.
                const incomingId = frame.payload.id;
                if (incomingId && seenMessageIdsRef.current.has(incomingId)) {
                  return;
                }
                if (incomingId) {
                  seenMessageIdsRef.current.add(incomingId);
                  seenMessageIdQueueRef.current.push(incomingId);
                  while (seenMessageIdQueueRef.current.length > 1000) {
                    const evicted = seenMessageIdQueueRef.current.shift();
                    if (evicted) seenMessageIdsRef.current.delete(evicted);
                  }
                }
                if (frame.payload.source === 'server' && frame.payload.serverEndpoint) {
                  setFeedMessages(prev => [{
                    id: frame.payload.id,
                    content: frame.payload.content,
                    username: frame.payload.username,
                    userId: frame.payload.userId || '',
                    serverEndpoint: frame.payload.serverEndpoint,
                    isDeleted: false,
                    createdAt: frame.payload.timestamp || new Date().toISOString(),
                  }, ...prev].slice(0, 500));
                }
                const liveMessage: ChatMessage = {
                  id: frame.payload.id,
                  content: frame.payload.content,
                  username: frame.payload.username,
                  userId: frame.payload.userId,
                  channelId: frame.payload.channelId,
                  source: frame.payload.source || 'game',
                  timestamp: frame.payload.createdAt || frame.payload.timestamp,
                  editedAt: frame.payload.editedAt ?? null,
                  responseColor: frame.payload.responseColor ?? null,
                  avatarUrl: frame.payload.avatarUrl ?? null,
                  metadata: frame.payload.metadata ?? null,
                  // Preserve the server-resolved appearance fields. Dropping these
                  // here made a freshly sent message look correct only until a
                  // tab/history refresh rebuilt the row from the plain message.
                  nameColor: frame.payload.nameColor ?? null,
                  effectId: frame.payload.effectId ?? null,
                  tag: frame.payload.tag ?? null,
                  badges: frame.payload.badges ?? [],
                  starColor: frame.payload.starColor ?? null,
                  ...guildIdentityFromPayload(frame.payload),
                };
                const liveCosmetics = cosmeticsFromMessage(frame.payload);
                markLiveUnread(liveMessage, frame.payload.historyReplay === true);
                if (liveMessage.userId && liveCosmetics) {
                  knownCosmetics.current.set(liveMessage.userId, liveCosmetics);
                }
                setMessages(prev => {
                  // A HUD send can be the first frame carrying a freshly resolved
                  // supporter projection. Repaint retained rows for that immutable
                  // user ID so the overlay does not leave old entries unstyled.
                  const corrected = liveMessage.userId && liveCosmetics
                    ? prev.map(message => message.userId === liveMessage.userId
                      && message.source !== 'bot' && message.username !== '[Vault-Tec]'
                      ? withMessageCosmetics(message, liveCosmetics)
                      : message)
                    : prev;
                  return [...corrected.slice(-(MESSAGE_CAP - 1)), liveMessage];
                });
                if (!isPublicMode && frame.payload.metadata?.type === 'scheduled_event' && typeof frame.payload.metadata.eventCode === 'string') {
                  wsRef.current?.send(JSON.stringify({
                    type: 'event:attendance-state',
                    payload: { eventCode: frame.payload.metadata.eventCode },
                  }));
                }

                // Track active giveaways from broadcast metadata.
                {
                  const metaType = frame.payload.metadata?.type;
                  if (metaType === 'giveaway') setGiveawayActive(true);
                  if (metaType === 'giveaway_winner') {
                    // Check if any other giveaways are still active.
                    const anyStillActive = [...giveawayLiveStateRef.current.values()].some(g => g.status === 'active');
                    if (!anyStillActive) setGiveawayActive(false);
                  }
                }

                // Auto-unhide: if this LIVE message landed in the view the user is
                // CURRENTLY looking at, keep the overlay open / reset its idle-
                // collapse timer — but ONLY for the user's OWN just-sent message.
                // Incoming messages from OTHERS must NOT un-auto-hide the overlay
                // (otherwise a busy channel means it never idle-collapses). Only
                // sent messages keep it open. Match the active view:
                //   • guild message (source 'guild') → guild chat open
                //   • channel message → active sub-tab, or active main-feed
                //     parent + its children. History/lazy-load never reach here.
                {
                  const v = viewCtxRef.current;
                  const chId: string = frame.payload.channelId;
                  let inActiveView = false;
                  if (frame.payload.source === 'guild') {
                    inActiveView = !!v.activeGuildId && chId === v.activeGuildId;
                  } else {
                    inActiveView = v.feedId
                      ? (chId === v.feedId || v.feedChildIds.includes(chId))
                      : chId === v.activeSubId;
                  }
                  // Pop the collapsed overlay open for ANY live message in the active
                  // view — not just your own. The old gate also required isOwn, so
                  // incoming messages from others (incl. bridged Discord messages)
                  // never expanded the overlay.
                  if (inActiveView && chId) {
                    window.dispatchEvent(new Event('fcm-active-message'));
                  }
                }

                // @mention: badge the channel if this LIVE message mentions me and
                // I'm not currently viewing it (history messages never badge).
                {
                  const content: string = frame.payload.content || '';
                  const chId: string = frame.payload.channelId;
                  const mutedGuild = isGuildMutedForModerator(
                    { channelId: chId, source: frame.payload.source },
                    { isMod, isPublicMode, mutedGuildIds: mutedGuildIdsRef.current },
                  );
                  const mentionsMe = frame.payload.userId !== myUserIdRef.current
                    && !mutedGuild
                    && messageTriggersNotify(content, myNamesRef.current, notifyKeywordsRef.current, chatEntities(frame.payload.metadata ?? null), myDiscordIdRef.current);
                  if (mentionsMe && chId) {
                    const v = viewCtxRef.current;
                    const inView = v.activeGuildId
                      ? chId === v.activeGuildId
                      : v.feedId
                        ? (chId === v.feedId || v.feedChildIds.includes(chId))
                        : chId === v.activeSubId;
                    // Auto-appear for ANY mention of me (active channel OR elsewhere):
                    // if the overlay is collapsed/hidden the user can't see even the
                    // active channel, so a mention there should still pop it out.
                    // shell.ts → markActivity() (un-collapse) + showForMention() (un-hide
                    // from tray). When already visible on the active channel this is a
                    // no-op (idle-timer reset only; no focus steal). The unread badge +
                    // jump button stay gated on !inView below.
                    window.dispatchEvent(new CustomEvent('fcm-mention-appear', { detail: { chId } }));
                    playNotifySound();
                    if (!inView) {
                      setUnreadMentions(prev => ({ ...prev, [chId]: (prev[chId] || 0) + 1 }));
                    }
                    // New in-view mention: remove its id from the dismissed set so
                    // the jump button re-appears for this genuinely new message.
                    else {
                      const msgId: string = frame.payload.id;
                      if (msgId) dismissedMentionIdsRef.current.delete(msgId);
                    }
                  }
                }
              } else if (frame.type === 'event:attendance-viewer') {
                const viewerUpdate = frame.payload ?? {};
                if (typeof viewerUpdate.eventCode === 'string') {
                  setMessages(prev => prev.map(message => {
                    const metadata = message.metadata;
                    if (!metadata || metadata.type !== 'scheduled_event' || metadata.eventCode !== viewerUpdate.eventCode) {
                      return message;
                    }
                    return {
                      ...message,
                      metadata: {
                        ...metadata,
                        isViewerInterested: typeof viewerUpdate.isViewerInterested === 'boolean'
                          ? viewerUpdate.isViewerInterested
                          : null,
                      },
                    } as ChatMessage;
                  }));
                }
              } else if (frame.type === 'event:attendance-updated') {
                const eventUpdate = frame.payload ?? {};
                if (typeof eventUpdate.eventCode === 'string') {
                  setMessages(prev => prev.map(message => {
                    const metadata = message.metadata;
                    if (!metadata || metadata.type !== 'scheduled_event' || metadata.eventCode !== eventUpdate.eventCode) {
                      return message;
                    }
                    return {
                      ...message,
                      metadata: {
                        ...metadata,
                        ...(typeof eventUpdate.interestedCount === 'number'
                          ? { interestedCount: Math.max(0, eventUpdate.interestedCount) }
                          : {}),
                        ...(typeof eventUpdate.status === 'string' ? { status: eventUpdate.status } : {}),
                      },
                    } as ChatMessage;
                  }));
                }
              } else if (frame.type === 'chat:history') {
                const incoming = (frame.payload.messages || []).map((m: any) => {
                  // History rows are snake_case; the backend adds camelCase `avatarUrl`.
                  const av = m.avatarUrl ?? null;
                  const uid = m.user_id ?? m.userId;
                  const message: ChatMessage = {
                    id: m.id, content: m.content, username: m.username,
                    userId: uid, channelId: historyRowChannelId(m),
                    source: historyRowSource(m), timestamp: m.created_at ?? m.createdAt,
                    editedAt: m.edited_at ?? m.editedAt ?? null,
                    avatarUrl: av,
                    metadata: m.metadata ?? null,
                    nameColor: m.nameColor ?? null,
                    effectId: m.effectId ?? null,
                    tag: m.tag ?? null,
                    badges: m.badges ?? [],
                    starColor: m.starColor ?? null,
                    ...guildIdentityFromPayload(m),
                  };
                  const known = uid ? knownCosmetics.current.get(uid) : null;
                  return known ? withMessageCosmetics(message, known) : message;
                });
                for (const message of incoming) markLiveUnread(message, true);
                if (!isPublicMode) {
                  const eventCodes = new Set(
                    incoming
                      .map((message: ChatMessage) => message.metadata)
                      .filter((metadata: ChatMessage['metadata']): metadata is ScheduledEventMetadata => metadata?.type === 'scheduled_event')
                      .map((metadata: ScheduledEventMetadata) => metadata.eventCode),
                  );
                  for (const eventCode of eventCodes) {
                    wsRef.current?.send(JSON.stringify({ type: 'event:attendance-state', payload: { eventCode } }));
                  }
                }
                // ── Lazy-load branch ─────────────────────────────────────────
                // A top-scroll fetch is in flight: PREPEND the older batch,
                // bump the loaded-count offset, detect end-of-history, and
                // preserve scroll position so the viewport doesn't jump.
                if (lazyLoadingRef.current && isOlderHistoryBatch(incoming, pendingLazyChannelRef.current, pendingLazyBoundaryRef.current)) {
                  const lazyCh = pendingLazyChannelRef.current;
                  const lazyGeneration = lazyRequestGenerationRef.current;
                  // Only rows that belong to the channel we asked for. (Normal
                  // UUID history frames don't echo channelId, so we match on the
                  // rows' own channelId.)
                  const batch = lazyCh
                    ? incoming.filter((m: { channelId: string }) => m.channelId === lazyCh)
                    : incoming;
                  // End of history when the backend returned fewer than a full page.
                  if (lazyCh && (frame.payload.messages || []).length < HISTORY_PAGE) {
                    lazyEndReachedRef.current.add(lazyCh);
                  }
                  if (lazyCh && batch.length > 0) {
                    const newCount = (lazyLoadedCountRef.current.get(lazyCh) || 0) + batch.length;
                    lazyLoadedCountRef.current.set(lazyCh, newCount);
                  }
                  const cont = messagesContRef.current;
                  const oldScrollHeight = cont ? cont.scrollHeight : 0;
                  revealAllHistoryRef.current();
                  setMessages(prev => {
                    const seen = new Set(prev.map(m => m.id));
                    const older = batch.filter((m: { id: string }) => !seen.has(m.id));
                    if (older.length === 0) return prev;
                    const merged = [...prev, ...older];
                    merged.sort((a, b) => (a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0));
                    // Do NOT slice here — trimming would drop the older rows we
                    // just fetched right off the top.
                    return merged;
                  });
                  // Restore scroll AFTER the prepended rows have laid out.
                  requestAnimationFrame(() => {
                    if (!isCurrent() || lazyRequestGenerationRef.current !== lazyGeneration) return;
                    const c = messagesContRef.current;
                    if (c) c.scrollTop += c.scrollHeight - oldScrollHeight;
                    lazyLoadingRef.current = false;
                    pendingLazyChannelRef.current = null;
                  });
                  lazyScrollAnchorRef.current = oldScrollHeight;
                } else {
                  // ── Normal (initial / channel-switch) history ──────────────
                  // Snapshot focus state before the state update triggers re-render.
                  inputWasFocusedRef.current =
                    document.activeElement === richInputRef.current ||
                    document.activeElement === inputRef.current;
                  setMessages(prev => mergeHistoryMessages(prev, incoming, MESSAGE_CAP));
                  // Establish the lazy baseline: record how many rows we hold per
                  // channel (drives the next top-scroll offset) and flag short
                  // batches as end-of-history.
                  const byCh = new Map<string, number>();
                  for (const m of incoming) {
                    if (!m.channelId) continue;
                    byCh.set(m.channelId, (byCh.get(m.channelId) || 0) + 1);
                  }
                  for (const [ch, n] of byCh) {
                    if (lazyLoadingRef.current && pendingLazyChannelRef.current === ch) continue;
                    const prevN = lazyLoadedCountRef.current.get(ch) || 0;
                    if (n > prevN) lazyLoadedCountRef.current.set(ch, n);
                    if (n < HISTORY_PAGE) lazyEndReachedRef.current.add(ch);
                    // Mark this channel as loaded so reconnects don't re-request
                    // its history — preventing the visible "chat reload" flash on
                    // hide→show cycles. Reset only on component remount (mountKey).
                    historyLoadedChsRef.current.add(ch);
                  }
                }
                // Re-focus the input after history repopulates if it was focused before.
                if (inputWasFocusedRef.current) {
                  requestAnimationFrame(() => {
                    if (richInputRef.current) richInputRef.current.focus();
                    else inputRef.current?.focus();
                  });
                }
              } else if (frame.type === 'chat:delete') {
                setMessages(prev => prev.filter(m => m.id !== frame.payload.messageId));
                setFeedMessages(prev => prev.filter(m => m.id !== frame.payload.messageId));
              } else if (frame.type === 'chat:edit') {
                const payload = frame.payload ?? {};
                const update = (message: ChatMessage): ChatMessage => {
                  if (message.id !== payload.messageId) return message;
                  const nextMetadata = payload.metadata !== undefined
                    ? (payload.metadata?.type === 'scheduled_event' && message.metadata?.type === 'scheduled_event'
                      ? { ...payload.metadata, isViewerInterested: message.metadata.isViewerInterested }
                      : payload.metadata)
                    : message.metadata;
                  return {
                    ...message,
                    content: payload.content,
                    editedAt: payload.editedAt ?? null,
                    // Event projections update metadata and content together.
                    // Ordinary user edits do not send metadata, so preserve the
                    // existing value for those frames.
                    metadata: nextMetadata,
                  };
                };
                setMessages(prev => prev.map(update));
                if (payload.source === 'pm' && typeof payload.conversationId === 'string') {
                  setPrivateMessages(prev => ({
                    ...prev,
                    [payload.conversationId]: (prev[payload.conversationId] ?? []).map(update),
                  }));
                  setPrivateConversations(prev => prev.map(conversation =>
                    conversation.conversationId === payload.conversationId
                      ? { ...conversation, lastMessagePreview: payload.content, lastMessageAt: payload.createdAt ?? conversation.lastMessageAt }
                      : conversation,
                  ));
                }
              } else if (frame.type === 'message:edit:ack') {
                const payload = frame.payload ?? {};
                if (payload.messageId === editingMessageRef.current?.id) {
                  editingMessageRef.current = null;
                  editPendingRef.current = false;
                  setEditingMessage(null);
                  setEditPending(false);
                  setInputText('');
                  if (richInputRef.current) richInputRef.current.innerHTML = '';
                  showActionToast('ok', 'Message edited');
                  requestAnimationFrame(() => {
                    if (richInputRef.current) richInputRef.current.focus();
                    else inputRef.current?.focus();
                  });
                }
              } else if (frame.type === 'error') {
                if (editPendingRef.current) {
                  editPendingRef.current = false;
                  setEditPending(false);
                }
                if (frame.payload?.message === 'Could not load private messages.'
                  && activeMainIdRef.current === PM_MAIN_ID) {
                  setPrivateMessagingError('Private messages are temporarily unavailable.');
                } else if (frame.payload?.message) {
                  // A PM-list failure is intentionally silent outside the PM tab;
                  // PM hydration is lazy and must not turn overlay activation or a
                  // focus recovery into an unrelated warning.
                  if (frame.payload?.message !== 'Could not load private messages.') {
                    showActionToast('err', frame.payload.message);
                  }
                }
              } else if (frame.type === 'mod:report') {
                setReportAlerts(prev => [frame.payload, ...prev].slice(0, 5));
              } else if (frame.type === 'channels:refresh') {
                refetchChannelsRef.current?.();
              } else if (frame.type === 'presence:update') {
                if (activeSubIdRef.current.startsWith('server:') && bridgeStateRef.current.status !== 'ready') {
                  presenceRefetchRef.current?.();
                }
              } else if (frame.type === 'commands:updated') {
                // Server pushed a fresh command list — update the autocomplete cache immediately
                if (Array.isArray(frame.payload?.commands)) {
                  queryClient.setQueryData(['commands'], frame.payload.commands);
                }
              } else if (frame.type === 'emojis:updated') {
                // Guild emoji set changed — refetch the picker's custom-emoji list now.
                queryClient.invalidateQueries({ queryKey: ['discord-emojis'] });
              } else if (frame.type === 'user:muted') {
                setMuteState({
                  until: frame.payload?.until ?? null,
                  reason: frame.payload?.reason ?? null,
                  category: frame.payload?.category ?? null,
                });
              } else if (frame.type === 'user:unmuted') {
                setMuteState(null);
              } else if (frame.type === 'user:kicked') {
                setLastNotice({
                  kind: 'kicked',
                  reason: frame.payload?.reason ?? null,
                  until: frame.payload?.until ?? null,
                  durationSeconds: frame.payload?.durationSeconds ?? null,
                });
              } else if (frame.type === 'user:banned') {
                setLastNotice({
                  kind: 'banned',
                  reason: frame.payload?.reason ?? null,
                  category: frame.payload?.category ?? null,
                  until: frame.payload?.until ?? null,
                  permanent: !!frame.payload?.permanent,
                });
              } else if (frame.type === 'guild:invite') {
                // Non-focus-stealing invite toast + refresh pending invites.
                // Live frames carry `inviteId` (the /me list uses `id`); the normalizer reads both.
                const inv = normalizeGuildInvite(frame.payload);
                if (inv) setGuildInviteToasts(prev => [...prev.filter(t => t.id !== inv.id).slice(-4), inv]);
                queryClient.invalidateQueries({ queryKey: ['guild-me'] });
              } else if (frame.type === 'guild:application') {
                // To Officers and the Guild Master: a new or withdrawn application.
                const gid = typeof frame.payload?.guildId === 'string' ? frame.payload.guildId : myGuildIdRef.current;
                if (gid) queryClient.invalidateQueries({ queryKey: ['guild-applications', gid] });
                queryClient.invalidateQueries({ queryKey: ['guild-me'] });
              } else if (frame.type === 'guild:member-update') {
                // { guildId, action, userId, rank?, previousMasterId?, inviteId? }: a delta,
                // never the roster itself, so refetch the roster.
                const gid = typeof frame.payload?.guildId === 'string' ? frame.payload.guildId : null;
                if (gid) queryClient.invalidateQueries({ queryKey: ['guild-members', gid] });
                // Rank or membership changes (including our own kick) live on /me.
                queryClient.invalidateQueries({ queryKey: ['guild-me'] });
                queryClient.invalidateQueries({ queryKey: ['guilds'] });
              } else if (frame.type === 'guild:updated') {
                queryClient.invalidateQueries({ queryKey: ['guild-me'] });
                queryClient.invalidateQueries({ queryKey: ['guilds'] });
              } else if (frame.type === 'guild:disbanded') {
                const gid = typeof frame.payload?.guildId === 'string' ? frame.payload.guildId : null;
                if (gid) {
                  queryClient.removeQueries({ queryKey: ['guild-members', gid] });
                  queryClient.removeQueries({ queryKey: ['guild-applications', gid] });
                  if (gid === myGuildIdRef.current) {
                    requestedGuildHistoryRef.current = null;
                    setMessages(prev => prev.filter(m => !(m.source === 'guild' && m.channelId === gid)));
                    showActionToast('ok', 'Your guild was disbanded.');
                  }
                }
                queryClient.invalidateQueries({ queryKey: ['guild-me'] });
                queryClient.invalidateQueries({ queryKey: ['guilds'] });
              } else if (frame.type === 'pm:list') {
                const nextConversations = Array.isArray(frame.payload?.conversations)
                  ? frame.payload.conversations as PrivateConversationSummary[]
                  : [];
                setPrivateMessagingError(null);
                setPrivateConversations(nextConversations);
                if (typeof frame.payload?.openedConversationId === 'string') {
                  setActiveMainId(PM_MAIN_ID);
                  setPmView(frame.payload.openedConversationId);
                } else if (pmViewRef.current !== 'inbox' && !nextConversations.some(c => c.conversationId === pmViewRef.current)) {
                  setPmView('inbox');
                }
              } else if (frame.type === 'pm:history') {
                const conversationId = typeof frame.payload?.conversationId === 'string' ? frame.payload.conversationId : '';
                const incoming = Array.isArray(frame.payload?.messages)
                  ? (frame.payload.messages as PrivateMessagePayload[]).map(toPrivateChatMessage)
                  : [];
                if (conversationId) {
                  const latestMessage = incoming.length > 0 ? incoming[incoming.length - 1] : null;
                  setPrivateMessages(prev => ({ ...prev, [conversationId]: incoming }));
                  setPrivateConversations(prev => prev.map(conversation =>
                    conversation.conversationId === conversationId
                      ? {
                        ...conversation,
                        unreadCount: 0,
                        lastMessagePreview: latestMessage?.content ?? conversation.lastMessagePreview,
                        lastMessageSenderId: latestMessage?.userId ?? conversation.lastMessageSenderId,
                        lastMessageAt: latestMessage?.timestamp ?? conversation.lastMessageAt,
                      }
                      : conversation,
                  ));
                }
              } else if (frame.type === 'pm:message') {
                const payload = frame.payload as PrivateMessagePayload;
                if (!payload?.conversationId || !payload?.id) return;
                const mapped = toPrivateChatMessage(payload);
                const senderIsMe = payload.senderId === (user?.id ?? '');
                const conversationActive = activeMainIdRef.current === PM_MAIN_ID && pmViewRef.current === payload.conversationId;
                setPrivateMessages(prev => {
                  const existing = prev[payload.conversationId] ?? [];
                  if (existing.some(message => message.id === payload.id)) return prev;
                  return {
                    ...prev,
                    [payload.conversationId]: [...existing, mapped],
                  };
                });
                setPrivateConversations(prev => {
                  const existing = prev.find(conversation => conversation.conversationId === payload.conversationId);
                  const unreadCount = senderIsMe || conversationActive
                    ? 0
                    : (existing?.unreadCount ?? 0) + 1;
                  const nextConversation: PrivateConversationSummary = {
                    conversationId: payload.conversationId,
                    otherUserId: senderIsMe ? payload.recipientId : payload.senderId,
                    otherDisplayName: senderIsMe
                      ? (existing?.otherDisplayName ?? 'Wanderer')
                      : payload.senderName,
                    // pm:message carries no guild identity; keep what pm:list resolved.
                    otherGuildTag: existing?.otherGuildTag ?? null,
                    otherGuildColor: existing?.otherGuildColor ?? null,
                    lastMessagePreview: payload.content,
                    lastMessageSenderId: payload.senderId,
                    lastMessageAt: payload.createdAt,
                    unreadCount,
                  };
                  const others = prev.filter(conversation => conversation.conversationId !== payload.conversationId);
                  return [nextConversation, ...others];
                });
                if (!senderIsMe && conversationActive && wsRef.current?.readyState === WebSocket.OPEN) {
                  wsRef.current.send(JSON.stringify({
                    type: 'pm:read',
                    payload: { conversationId: payload.conversationId },
                  }));
                }
              } else if (frame.type === 'pm:read') {
                const conversationId = typeof frame.payload?.conversationId === 'string' ? frame.payload.conversationId : '';
                if (conversationId) {
                  setPrivateConversations(prev => prev.map(conversation =>
                    conversation.conversationId === conversationId
                      ? { ...conversation, unreadCount: frame.payload?.unreadCount ?? 0 }
                      : conversation,
                  ));
                }
              } else if (frame.type === 'user:identity_updated') {
                // Backend broadcasts the resolved displayName whenever a user's
                // FO76 name or Discord name is updated. Store it so we can
                // back-apply it to any already-rendered messages and correct
                // history messages that may have carried a stale login-only name
                // (e.g. "devotek" instead of "Devotek"). Parity with the desktop
                // _knownDisplayNames + history correction in ChatOverlayWindow.cs.
                // The same frame also carries supporter cosmetics (colour, effect,
                // tag, badges) so a cosmetics change re-styles already-rendered
                // history without a reconnect — one handler covers both cases.
                // `displayName` is absent when only cosmetics changed, so the two
                // are applied independently rather than gated on each other.
                // Guild tag/colour changes (join, leave, kick, disband, edits) arrive
                // on this same frame as `guildTag` / `guildColor`; the server omits
                // both when the user no longer has a tagged guild.
                const { userId, displayName, nameColor, effectId, tag, badges, starColor } = frame.payload ?? {};
                const guildIdentity = guildIdentityFromPayload(frame.payload);
                const hasCosmetics = ['nameColor', 'effectId', 'tag', 'badges', 'starColor', 'guildTag', 'guildColor']
                  .some(key => key in (frame.payload ?? {}));
                if (userId && userId === myUserIdRef.current && hasCosmetics) {
                  // Our own guild changed somewhere (another tab, a kick, a disband).
                  queryClient.invalidateQueries({ queryKey: ['guild-me'] });
                }
                if (userId && typeof displayName === 'string' && displayName) {
                  knownDisplayNames.current.set(userId, displayName);
                }
                if (userId && (displayName || hasCosmetics)) {
                  knownCosmetics.current.set(userId, { nameColor, effectId, tag, badges, starColor, ...(hasCosmetics ? guildIdentity : {}) });
                  // Back-apply to already-stored messages so they show the
                  // correct name immediately without requiring a reconnect.
                  setMessages(prev => prev.map(m => {
                    if (m.userId !== userId || m.source === 'bot' || m.username === '[Vault-Tec]') return m;
                    const next = { ...m };
                    if (typeof displayName === 'string' && displayName) next.username = displayName;
                    if (hasCosmetics) {
                      next.nameColor = nameColor ?? null;
                      next.effectId = effectId ?? null;
                      next.tag = tag ?? null;
                      next.badges = badges ?? [];
                      next.starColor = starColor ?? null;
                      next.guildTag = guildIdentity.guildTag;
                      next.guildColor = guildIdentity.guildColor;
                    }
                    return next;
                  }));
                }
              } else if (frame.type === 'giveaway:update') {
                const { giveawayId, shortId, entryCount, status, winnerName } = frame.payload ?? {};
                if (giveawayId) {
                  if (status === 'completed' || status === 'cancelled') {
                    // Remove stale entries to prevent unbounded Map growth.
                    giveawayLiveStateRef.current.delete(giveawayId);
                  } else {
                    giveawayLiveStateRef.current.set(giveawayId, { entryCount: entryCount ?? 0, status: status ?? 'active', winnerName });
                  }
                  // Update active-giveaway indicator: true if ANY giveaway is now active
                  const anyActive = [...giveawayLiveStateRef.current.values()].some(g => g.status === 'active');
                  setGiveawayActive(anyActive);
                  // Trigger a re-render only if any visible message references this giveaway.
                  setMessages(prev => {
                    const hasCard = prev.some(m => {
                      const md = m.metadata as any;
                      return md && (md.giveawayId === giveawayId || md.shortId === shortId);
                    });
                    return hasCard ? [...prev] : prev;
                  });
                }
              } else if (frame.type === 'chat:typing') {
                // Ephemeral typing indicator — show for 4s then auto-clear.
                const { userId: tUserId, username: tUsername, channelId: tChannelId, guildId: tGuildId } = frame.payload ?? {};
                if (tUserId && tUsername && (tChannelId || tGuildId)) {
                  const scopeKey = tGuildId ? `guild:${tGuildId}` : `ch:${tChannelId}`;
                  setTypingUsers(prev => ({
                    ...prev,
                    [tUserId]: { username: tUsername, scopeKey, clearAt: Date.now() + 4000 },
                  }));
                  setTimeout(() => {
                    setTypingUsers(prev => {
                      const entry = prev[tUserId];
                      if (!entry || entry.clearAt > Date.now()) return prev;
                      const next = { ...prev };
                      delete next[tUserId];
                      return next;
                    });
                  }, 4100);
                }
              } else if (frame.type === 'app:update-available') {
                // The backend broadcasts this to EVERY client whenever it merely has
                // a latest version cached — it does not compare to the client's build.
                // Only light the dot when `v` is STRICTLY newer than what we're running,
                // mirroring the shell's guarded `relay:update-available` path (main.js).
                const v = frame.payload?.latestVersion;
                if (v && typeof v === 'string' && isVersionNewer(v, displayVersionRef.current)) {
                  setUpdateAvailableVersion(v);
                }
              }
            } catch { /* ignore */ }
          };
        })
        .catch((err: unknown) => {
          clearTimeout(abortTimer);
          if (!cancelled && ctrl === fetchAbort) {
            connectionInFlightRef.current = false;
            const isAuth = !!(err && typeof err === 'object' && (err as { isAuthFailure?: boolean }).isAuthFailure);
            if (isAuth) {
              consecutiveAuthFailures++;
              if (isAuthTerminal(consecutiveAuthFailures)) {
                // Stop retrying — surface terminal auth-expired state.
                try { (window as any).relayBridge?.logDiag?.(`[ws-gate] ticket fetch: auth terminal after ${consecutiveAuthFailures} consecutive 401/403 — stopping retry loop`); } catch { /* noop */ }
                setAuthTerminalState(true);
                return;
              }
            } else {
              // Network/5xx failure — reset consecutive auth counter.
              consecutiveAuthFailures = 0;
            }
            const delay = nextTicketRetryDelay(attempt);
            try { (window as any).relayBridge?.logDiag?.(`[ws-gate] ticket fetch failed (${isAuth ? 'auth' : 'network'}) — retry in ${Math.round(delay)}ms (attempt ${attempt + 1})`); } catch { /* noop */ }
            retryTimeout = setTimeout(() => connect(attempt + 1), delay);
          }
        });
    }

    connect();
    return () => {
      cancelled = true; clearTimeout(retryTimeout);
      connectionInFlightRef.current = false;
      connectedRef.current = false;
      if (wsRef.current === ws) wsRef.current = null;
      resetBridge();
      fetchAbort?.abort();
      try { (window as any).relayBridge?.logDiag?.('[ws-gate] teardown — closing WS'); } catch { /* noop */ }
      ws?.close();
    };
  // Depend on wsGate (hysteresis-smoothed) + reconnectTick. wsGate absorbs rapid
  // wsShouldConnect flaps so the WS only tears down after a 500 ms grace — this
  // prevents double-teardown races. The tick is bumped by the watchdog (15 s
  // disconnected while gate=true) as a final safety net for stuck retry loops.
  }, [wsGate, wsReconnectTick]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Public-mode REST polling (no auth required) ────────────────────────────
  // When rendered without a logged-in user (landing page), skip WS and poll
  // the public REST endpoints every 3 s. Mirrors PublicChatOverlay's approach.
  useEffect(() => {
    if (!isPublicMode || !activeSubId) return;
    const allChs = (channelsRaw || []).flatMap(
      (c: Channel) => [c, ...(c.children || [])]
    );
    const sub_ = allChs.find((c: Channel) => c.id === activeSubId);
    const isGeneral_ = !!sub_ && sub_.parentId != null
      && sub_.name?.toLowerCase() === 'general';
    const isFeed_ = mainChannels.some((m: Channel) => m.id === activeSubId)
      || isGeneral_;
    const feedParent_ = isGeneral_
      ? mainChannels.find((m: Channel) => m.id === sub_?.parentId)
      : mainChannels.find((m: Channel) => m.id === activeSubId);
    const channelIds: string[] = isFeed_ && feedParent_
      ? [feedParent_.id, ...(feedParent_.children || []).map((c: Channel) => c.id)]
      : [activeSubId];

    async function loadPublic() {
      try {
        const results = await Promise.all(
          channelIds.map(id =>
            fetch(`/api/messages/public?channelId=${id}&limit=300`)
              .then(r => r.json())
              .then(j => (j.data || []).map((m: any) => ({
                id: m.id,
                content: m.content,
                username: m.username,
                userId: m.userId ?? m.user_id ?? '',
                channelId: m.channelId ?? m.channel_id ?? id,
                source: m.source || 'game',
                timestamp: m.createdAt ?? m.created_at,
                editedAt: m.editedAt ?? m.edited_at ?? null,
                avatarUrl: m.avatarUrl ?? null,
                metadata: m.metadata ?? null,
                // Guild tags are public on public messages (rosters never are).
                ...guildIdentityFromPayload(m),
              } as ChatMessage)))
          )
        );
        const all = results.flat();
        all.sort((a: ChatMessage, b: ChatMessage) =>
          (a.timestamp ?? '') < (b.timestamp ?? '') ? -1 : 1);
        setMessages(prev => {
          const ids = new Set(all.map((m: ChatMessage) => m.id));
          // Drop ONLY the messages for the channel scope we just refreshed; keep
          // everything else (other channels) untouched.
          const kept = prev.filter(
            (m: ChatMessage) => !channelIds.includes(m.channelId) || !ids.has(m.id));
          const merged = [...kept, ...all];
          merged.sort((a: ChatMessage, b: ChatMessage) =>
            (a.timestamp ?? '') < (b.timestamp ?? '') ? -1 : 1);
          return merged.slice(-500);
        });
        if (!connected) setConnected(true);
      } catch { /* ignore poll failure */ }
    }

    loadPublic();
    const t = setInterval(loadPublic, 3000);
    return () => clearInterval(t);
  }, [isPublicMode, activeSubId, channelsRaw]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { activeSubIdRef.current = activeSubId; }, [activeSubId]);
  // Keep ref mirrors in sync for the once-registered onCommand IPC listener.
  useEffect(() => { activeMainIdRef.current = activeMainId; }, [activeMainId]);
  useEffect(() => { myGuildIdRef.current = myGuildId; }, [myGuildId]);
  // fo76SubsRef: the sub-channels of the first real main channel (General/Trading/Events/Raids).
  const fo76Main = mainChannels.find(c => c.id !== GUILD_MAIN_ID);
  useEffect(() => {
    fo76SubsRef.current   = fo76Main?.children ?? [];
    fo76MainIdRef.current = fo76Main?.id ?? null;
  }, [fo76Main?.id, channelsRaw, tabLayout.prefs]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!isPublicMode || activeMainId !== PM_MAIN_ID) return;
    setPmView('inbox');
    if (fo76Main?.id) {
      setActiveMainId(fo76Main.id);
      if (fo76Main.children?.[0]?.id) setActiveSubId(fo76Main.children[0].id);
    }
  }, [isPublicMode, activeMainId, fo76Main]);
  // Persist the selected tab at module level (overlay only) so a remount restores
  // it instead of snapping back to General. Only store real selections.
  useEffect(() => {
    if (!overlayShell) return;
    if (activeMainId) lastSelectedMainId = activeMainId;
    if (activeSubId) lastSelectedSubId = activeSubId;
  }, [activeMainId, activeSubId, overlayShell]);

  // Opening guild chat re-requests history if this WS session has not loaded it
  // yet (e.g. the membership arrived after the socket connected).
  useEffect(() => {
    if (!inGuildChat || !myGuildId) return;
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    if (requestedGuildHistoryRef.current === myGuildId) return;
    requestedGuildHistoryRef.current = myGuildId;
    wsRef.current.send(JSON.stringify(guildHistoryFrame()));
  }, [inGuildChat, myGuildId]);

  useEffect(() => {
    if (activeMainId !== PM_MAIN_ID || pmView === 'inbox') return;
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({
      type: 'pm:history',
      payload: { conversationId: pmView, limit: 100 },
    }));
  }, [activeMainId, pmView]); // eslint-disable-line react-hooks/exhaustive-deps

  // PM inbox hydration is demand-driven. Loading it on every socket connection
  // made ordinary overlay activation depend on the PM database path and could
  // surface a transient PM warning while the user was only opening chat. The
  // active-tab + connected guards also rehydrate the inbox after a real socket
  // reconnect when the user is actually using PMs.
  useEffect(() => {
    if (activeMainId !== PM_MAIN_ID || !connected) return;
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: 'pm:list', payload: {} }));
  }, [activeMainId, connected]);

  // Load the caller's guild history once per WS session (and again whenever
  // they join a different guild) so the General feed and guild chat show
  // messages from before this session, not just live ones.
  const connectedState = connected; // boolean from useState — stable value in effect dep
  useEffect(() => {
    if (!connectedState || isPublicMode || !myGuildId || wsRef.current?.readyState !== WebSocket.OPEN) return;
    if (requestedGuildHistoryRef.current === myGuildId) return;
    requestedGuildHistoryRef.current = myGuildId;
    wsRef.current.send(JSON.stringify(guildHistoryFrame()));
  }, [connectedState, myGuildId, isPublicMode]);

  // Fetch history on channel switch
  useEffect(() => {
    if (!activeSubId || wsRef.current?.readyState !== WebSocket.OPEN) return;
    const ws = wsRef.current;
    const activeChannel = [...mainChannels, ...mainChannels.flatMap(m => m.children || [])].find(c => c.id === activeSubId);
    const isMain = mainChannels.some(m => m.id === activeSubId);
    if (isMain && activeChannel) {
      if (!activeSubId.startsWith('server:')) ws.send(JSON.stringify({ type: 'chat:history', payload: { channelId: activeSubId, limit: 300 } }));
      for (const sub of (activeChannel as Channel).children || []) {
        if (!sub.id.startsWith('server:')) ws.send(JSON.stringify({ type: 'chat:history', payload: { channelId: sub.id, limit: 300 } }));
      }
    } else {
      if (!activeSubId.startsWith('server:')) ws.send(JSON.stringify({ type: 'chat:history', payload: { channelId: activeSubId, limit: 300 } }));
    }
  }, [activeSubId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-scroll: keep the list PINNED to the bottom, but INSTANTLY (no smooth
  // animation) and only when the user is already near the bottom. Smooth-scrolling
  // on every messages change caused a visible "scroll to bottom" jump on click /
  // re-render even when already at the bottom; instant + near-bottom gate means it
  // just stays at the bottom (and never yanks you down while reading history).
  // Deferred scroll-to-bottom of the message container. Used for initial load,
  // channel/sub-tab switch, and the external fcm-scroll-bottom event (overlay
  // un-collapse / focus-to-chat). HARDENED: when the shell un-hides the message
  // body (display toggled) and dispatches this, the container's scrollHeight
  // isn't settled on the first frame — React re-renders and layout reflows over
  // the next several frames. So we pin to bottom across multiple frames: once
  // next rAF, again the frame after, then a couple of timed retries to catch the
  // settled layout. Each pass sets scrollTop = scrollHeight. A reader scrolling
  // up cancels outstanding passes, including passes queued
  // by a previous tab switch. Otherwise a late retry could steal their position.
  const scrollPinGenerationRef = useRef(0);
  const scrollToBottom = useCallback(() => {
    resetRenderWindowRef.current();
    const generation = ++scrollPinGenerationRef.current;
    stickToBottomRef.current = true;
    const pin = () => {
      if (generation !== scrollPinGenerationRef.current) return;
      const cont = messagesContRef.current;
      if (cont) {
        cont.scrollTop = cont.scrollHeight;
        stickToBottomRef.current = true;
      } else {
        const end = messagesEndRef.current;
        if (end) end.scrollIntoView({ behavior: 'auto', block: 'end' });
      }
    };
    requestAnimationFrame(() => {
      pin();
      // A second rAF runs after the browser has applied the first frame's layout.
      requestAnimationFrame(pin);
    });
    // Timed retries catch the post-re-show reflow (body display toggle) once
    // React has re-rendered and the new scrollHeight is real.
    setTimeout(pin, 60);
    setTimeout(pin, 140);
  }, []);

  useEffect(() => {
    // Don't pin to bottom while a top-scroll lazy-load is prepending older
    // history — that path manages its own scroll restoration.
    if (lazyLoadingRef.current) return;
    const end = messagesEndRef.current;
    if (!end) return;

    // History arrives in multiple chat:history batches. Pinning on the first
    // batch caused the "user scrolled up" guard (distanceFromBottom > 80) to
    // misread the still-growing feed as intentional scroll — view opened above
    // the bottom. Fix: debounce the initial pin to fire only after a ~220ms
    // quiet period with no new batches. Resets on each new batch. Runs once
    // per mount; lazy-load top-scroll is guarded by lazyLoadingRef.
    if (!didInitialScrollRef.current && messages.length > 0) {
      // Cancel any previous pending pin and schedule a fresh one.
      if (initialScrollTimerRef.current !== null) {
        clearTimeout(initialScrollTimerRef.current);
      }
      initialScrollTimerRef.current = setTimeout(() => {
        initialScrollTimerRef.current = null;
        // Only pin if the user hasn't manually scrolled up to read history.
        // lazyLoadingRef guards the lazy-load path.
        if (lazyLoadingRef.current) return;
        didInitialScrollRef.current = true;
        scrollToBottom();
      }, 220);
      return;
    }

    // #313: Decide from the user's tracked intent (sampled during real scroll
    // events, see the stick-tracking effect below) — NOT from a distance reading
    // taken after a tall card was already appended, which reads as the card's
    // height and was misfiring the "user scrolled up" guard.
    if (!stickToBottomRef.current) return; // user scrolled up to read — don't yank them
    // Multi-pass pin so a tall card (and its async-loading image) lands fully in
    // view across the reflow frames, not a single-shot scrollIntoView that ends
    // up short.
    scrollToBottom();
  }, [messages, scrollToBottom]); // eslint-disable-line react-hooks/exhaustive-deps

  // Clean up the initial-scroll debounce timer on unmount.
  useEffect(() => {
    return () => {
      scrollPinGenerationRef.current++;
      if (initialScrollTimerRef.current !== null) {
        clearTimeout(initialScrollTimerRef.current);
      }
    };
  }, []);

  // Browser layout/resize scroll events must not cancel bottom-follow. Only
  // wheel, scrollbar/touch and navigation-key input on the list changes intent.
  // Preserve that intent across hide/reveal and late images/history batches.
  useEffect(() => {
    const cont = messagesContRef.current;
    if (!cont) return;
    return observeScrollIntent(cont, {
      isPinned: () => stickToBottomRef.current && !lazyLoadingRef.current,
      setPinned: pinned => {
        const wasPinned = stickToBottomRef.current;
        stickToBottomRef.current = pinned;
        if (!pinned) freezeRenderWindowRef.current();
        else if (!wasPinned) resetRenderWindowRef.current();
      },
      cancelPendingPin: () => {
        scrollPinGenerationRef.current++;
        didInitialScrollRef.current = true;
        if (initialScrollTimerRef.current !== null) {
          clearTimeout(initialScrollTimerRef.current);
          initialScrollTimerRef.current = null;
        }
      },
    });
  }, []);

  // (a3) The typing indicator is a flexShrink:0 sibling BELOW the flex:1 message
  // scroll area, so when it appears/disappears the message area resizes. If the
  // user was at the bottom, the last (possibly multi-row wrapped) message gets
  // pushed under the indicator. Re-pin to bottom on each typing-visibility change
  // so the newest message stays fully visible above the indicator.
  const typingVisibleForScope = useMemo(() => {
    if (activeMainId === PM_MAIN_ID) return false;
    const activeScopeKey = inGuildChat && myGuildId ? `guild:${myGuildId}` : `ch:${activeSubId}`;
    const myId = user?.id ?? '';
    const now = Date.now();
    return Object.entries(typingUsers).some(([uid, v]) => uid !== myId && v.scopeKey === activeScopeKey && v.clearAt > now);
  }, [typingUsers, activeMainId, inGuildChat, myGuildId, activeSubId, user?.id]);
  useEffect(() => {
    const cont = messagesContRef.current;
    if (!cont) return;
    // Reuse intent and cancellable pin retries; post-layout distance is not
    // evidence of a reader gesture, and a late typing retry must be cancellable.
    if (!stickToBottomRef.current || lazyLoadingRef.current) return;
    scrollToBottom();
  }, [typingVisibleForScope, scrollToBottom]);

  // (b) Channel / sub-tab switch OR main-tab switch → land at the bottom (latest
  // message). HARD RULE: opening a channel (e.g. Fallout 76 → General, including
  // coming back from the Guild tab) must ALWAYS show the bottom, never the top.
  // Keyed on activeMainId too because Guild → Fallout 76 often keeps the same
  // activeSubId (General), so an activeSubId-only effect wouldn't re-fire. Defers
  // a frame so the newly-filtered message nodes are painted first.
  useEffect(() => {
    if (!activeSubId) return;
    lazyRequestGenerationRef.current++;
    lazyLoadingRef.current = false;
    pendingLazyChannelRef.current = null;
    scrollToBottom();
  }, [activeSubId, activeMainId, scrollToBottom]);

  // (b2) Guild chat opened — scroll to bottom whenever the user switches to the
  // guild chat sub-tab.
  useEffect(() => {
    if (!inGuildChat) return;
    scrollToBottom();
  }, [inGuildChat, scrollToBottom]);

  // (c) External request to scroll to bottom — the Electron shell dispatches
  // 'fcm-scroll-bottom' on overlay-expand so the view lands at the latest msg.
  useEffect(() => {
    const onScrollBottom = () => scrollToBottom();
    window.addEventListener('fcm-scroll-bottom', onScrollBottom);
    return () => window.removeEventListener('fcm-scroll-bottom', onScrollBottom);
  }, [scrollToBottom]);

  // (Lazy-load) Top-scroll handler: when the user scrolls near the TOP of the
  // message list, fetch the next older page for the visible channel(s) and
  // prepend it (the chat:history handler preserves scroll position). Guards
  // against overlapping fetches (lazyLoadingRef), end-of-history
  // (lazyEndReachedRef), and only runs on the authed WS path.
  useEffect(() => {
    const cont = messagesContRef.current;
    if (!cont || isPublicMode) return;
    const TOP_THRESHOLD = 60;
    const onScroll = () => {
      if (stickToBottomRef.current || cont.clientHeight === 0) return;
      freezeRenderWindowRef.current();
      if (cont.scrollTop > TOP_THRESHOLD) return;
      if (revealCachedHistoryRef.current()) return;
      if (lazyLoadingRef.current) return;
      const ws = wsRef.current;
      if (ws?.readyState !== WebSocket.OPEN) return;
      // Resolve which channel(s) the current view shows.
      const isMain = mainChannels.some(m => m.id === activeSubId);
      const activeChannel = [...mainChannels, ...mainChannels.flatMap(m => m.children || [])]
        .find(c => c.id === activeSubId);
      // Skip lazy-load for the guild tab and the virtual server channel (their
      // history uses different paging semantics).
      if (activeMainId === GUILD_MAIN_ID || activeSubId.startsWith('server:')) return;
      const channelIds = isMain && activeChannel
        ? [activeSubId, ...((activeChannel as Channel).children || []).map(c => c.id)]
        : [activeSubId];
      // Pick the first channel that still has older history to fetch.
      const target = channelIds.find(id => !id.startsWith('server:') && !lazyEndReachedRef.current.has(id));
      if (!target) return;
      const offset = lazyLoadedCountRef.current.get(target) || 0;
      const boundary = messages.filter(message => message.channelId === target)
        .reduce<string | null>((oldest, message) => message.timestamp && (oldest === null || message.timestamp < oldest) ? message.timestamp : oldest, null);
      if (!boundary) return;
      const generation = ++lazyRequestGenerationRef.current;
      lazyLoadingRef.current = true;
      pendingLazyChannelRef.current = target;
      pendingLazyBoundaryRef.current = boundary;
      ws.send(JSON.stringify({
        type: 'chat:history',
        payload: { channelId: target, limit: HISTORY_PAGE, offset },
      }));
      // Safety: if no history frame comes back, release the lock after 5s.
      setTimeout(() => {
        if (lazyRequestGenerationRef.current === generation && pendingLazyChannelRef.current === target) {
          lazyRequestGenerationRef.current++;
          lazyLoadingRef.current = false;
          pendingLazyChannelRef.current = null;
        }
      }, 5000);
    };
    cont.addEventListener('scroll', onScroll, { passive: true });
    return () => cont.removeEventListener('scroll', onScroll);
  }, [activeSubId, activeMainId, mainChannels, isPublicMode, messages]);

  // SR-012: cancel mention debounce on unmount
  useEffect(() => () => { if (mentionDebounce.current) clearTimeout(mentionDebounce.current); }, []);

  // Close context menu on any click outside it (document-level, so it doesn't eat the click)
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => { setCtxMenu(null); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [ctxMenu]);

  // Keep the right-click context menu fully inside the window. After it renders
  // at the cursor position, measure it and shift it back in by however much it
  // overflows the right/bottom edges (flipping above/left of the cursor when
  // there isn't room below/right). Only adjusts on overflow, so when there's
  // room the menu stays exactly at the cursor as before.
  const ctxMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ctxMenu) return;
    const el = ctxMenuRef.current;
    if (!el) return;
    const GAP = 6;
    const r = el.getBoundingClientRect();
    let left = ctxMenu.x;
    let top = ctxMenu.y;
    if (left + r.width + GAP > window.innerWidth) {
      // flip to the left of the cursor, then clamp so it never goes off-screen.
      left = Math.max(GAP, window.innerWidth - r.width - GAP);
    }
    if (top + r.height + GAP > window.innerHeight) {
      top = Math.max(GAP, window.innerHeight - r.height - GAP);
    }
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    // If the menu is taller than the viewport, cap it and scroll internally.
    el.style.maxHeight = `${window.innerHeight - GAP * 2}px`;
    el.style.overflowY = 'auto';
  }, [ctxMenu, accountHudMute.data, accountHudMute.isError, globalHudMute.data, globalHudMute.isError]);

  const handleMainClick = useCallback((mainId: string) => {
    setActiveMainId(mainId);
    // Never land on the main "Fallout 76" channel itself — nobody chats in the
    // main channel. Default to its General sub-channel (or the first sub if
    // General is absent). This replaces the old combined-feed-on-main behavior.
    const main = (channelsRaw || []).find(c => c.id === mainId);
    const subs = overlayShell ? orderedTabs(main?.children ?? [], mainId, tabLayout.prefs) : main?.children || [];
    const general = overlayShell ? fallbackTab(subs, tabLayout.prefs.hidden) : subs.find(s => s.name?.toLowerCase() === 'general') ?? subs[0];
    setActiveSubId(general ? general.id : mainId);
  }, [channelsRaw, overlayShell, tabLayout.prefs]);

  // Sync autocomplete visibility with input changes
  useEffect(() => {
    if (inputText.startsWith('/') && acSuggestions.length > 0) {
      setAcOpen(true);
      setAcIndex(acSuggestions.length - 1); // default: bottom item highlighted (matches desktop)
    } else {
      setAcOpen(false);
    }
  }, [inputText, acSuggestions.length]); // eslint-disable-line react-hooks/exhaustive-deps

  function selectAcSuggestion(cmd: SlashCommand) {
    const nextText = cmd.trigger + ' ';
    // Land the caret at the END of the completed command, not wherever it sat
    // mid-typing (the rich-input sync effect would otherwise restore the saved
    // offset and drop the caret into the middle of the command).
    caretToEndRef.current = true;
    setInputText(nextText);
    setAcOpen(false);
    if (richInputRef.current) {
      richInputRef.current.focus();
    } else if (inputRef.current) {
      // Website plain-textarea path: place caret at end directly (no rich sync effect).
      const ta = inputRef.current;
      ta.focus();
      requestAnimationFrame(() => { ta.setSelectionRange(nextText.length, nextText.length); });
    }
  }

  // ── Wiki autocomplete effect ──────────────────────────────────────────────
  // Activates when inputText starts with '/wiki ' and >=2 chars of term.
  // Mutually exclusive with slash-command autocomplete (ac* state).
  // Uses useDebouncedSearch for debounce, AbortController, and stale-result guard.
  const _wikiAcTerm = inputText.startsWith('/wiki ')
    ? inputText.slice('/wiki '.length).trimStart()
    : null;
  useDebouncedSearch<WikiSearchResult>({
    term: _wikiAcTerm,
    minLength: 2,
    delay: 280,
    onDeactivate: () => { if (wikiAcOpen) { setWikiAcOpen(false); setWikiAcItems([]); } },
    onHint: () => { setWikiAcItems([]); setWikiAcLoading(false); setWikiAcOpen(true); },
    onClearStale: () => { setWikiAcItems([]); setWikiAcIndex(0); },
    onSearch: async (term, signal) => {
      const res = await fetch(`/api/wiki/search?q=${encodeURIComponent(term)}&limit=8`, { signal });
      if (!res.ok) throw new Error('search failed');
      const json = await res.json();
      return json.data ?? [];
    },
    onResults: (items) => { setWikiAcItems(items); setWikiAcOpen(true); setWikiAcIndex(0); },
    onLoading: setWikiAcLoading,
    onError: () => setWikiAcOpen(true), // show "search unavailable" row
  });

  function selectWikiAcItem(item: WikiSearchResult) {
    setInputText('');
    if (richInputRef.current) richInputRef.current.innerHTML = '';
    setWikiAcOpen(false);
    setWikiAcItems([]);
    // Use the clean display NAME (not wikiTitle) — the panel fetches the entry
    // directly by name. NEVER pass the wiki title here: a "(Fallout 76)" suffix
    // gets fuzzy-matched to "Fallout 76 railways"/"roadways" and loads the wrong
    // article. getEntry resolves by name, so item.name → exact hit.
    setWikiPanelTerm(item.name);
    setWikiPanelOpen(true);
    if (richInputRef.current) richInputRef.current.focus();
    else inputRef.current?.focus();
  }

  function openWikiPanel(term: string, exact = false) {
    setInputText('');
    if (richInputRef.current) richInputRef.current.innerHTML = '';
    setWikiAcOpen(false);
    setWikiAcItems([]);
    setWikiPanelTerm(term);
    setWikiPanelExact(exact);
    setWikiPanelOpen(true);
  }

  // ── CAMP autocomplete effect ───────────────────────────────────────────────
  // Activates when inputText starts with '/camp ' and >=2 chars of term.
  // Mutually exclusive with slash-command and wiki autocompletes.
  // Uses useDebouncedSearch for debounce, AbortController, and stale-result guard.
  const _campAcTerm = inputText.startsWith('/camp ')
    ? inputText.slice('/camp '.length).trimStart()
    : null;
  useDebouncedSearch<{ name: string; category: string; subCategory: string; imageUrl: string | null }>({
    term: _campAcTerm,
    minLength: 2,
    delay: 280,
    onDeactivate: () => { if (campAcOpen) { setCampAcOpen(false); setCampAcItems([]); } },
    onHint: () => { setCampAcItems([]); setCampAcLoading(false); setCampAcOpen(true); },
    onClearStale: () => { setCampAcItems([]); setCampAcIndex(0); },
    onSearch: async (term, signal) => {
      const res = await fetch(`/api/camp/search?q=${encodeURIComponent(term)}&limit=8`, { signal });
      if (!res.ok) throw new Error('search failed');
      const json = await res.json();
      return (json.data ?? []).map((r: { name: string; category: string; subCategory: string; imageUrl?: string | null }) => ({ ...r, imageUrl: r.imageUrl ?? null }));
    },
    onResults: (items) => { setCampAcItems(items); setCampAcOpen(true); setCampAcIndex(0); },
    onLoading: setCampAcLoading,
    onError: () => setCampAcOpen(true),
  });

  function selectCampAcItem(item: { name: string; category: string; subCategory: string; imageUrl: string | null }) {
    // Load the highlighted item immediately — send the /camp command for it (the
    // backend replies with an ephemeral card), instead of only filling the input.
    setCampAcOpen(false);
    setCampAcItems([]);
    setInputText('');
    if (richInputRef.current) richInputRef.current.innerHTML = '';
    sendChatMessage(`/camp ${item.name}`, activeSubId);
    if (richInputRef.current) richInputRef.current.focus();
    else inputRef.current?.focus();
  }

  async function handleWikiShareToChat(entry: WikiEntry, channelId: string) {
    // No external URL — the in-feed card is a clickable link that opens the entry
    // in the OVERLAY (via the wiki_share metadata). The plain content is just a
    // fallback label for the Discord bridge / non-card clients.
    const content = `[WIKI] ${entry.name}`;
    // Guild target: guild:send carries only content (no card metadata).
    if (myGuildId && channelId === myGuildId) {
      sendGuildMessage(content);
      return;
    }
    sendOrQueueChat({
      type: 'chat:send',
      payload: {
        content,
        channelId,
        clientCreatedAt: new Date().toISOString(),
        metadata: {
          type: 'wiki_share',
          wikiEntryId: entry.id,
          name: entry.name,
          kind: entry.kind,
          wikiTitle: entry.wikiTitle,
        },
      },
    });
  }

  // ── @ mention helpers ──────────────────────────────────────────────────────
  function getMentionAt(text: string, cursor: number): { query: string; atStart: number } | null {
    const before = text.slice(0, cursor);
    const match = before.match(/(?:^|[\s,])@(\w{0,32})$/);
    if (!match) return null;
    return { query: match[1], atStart: before.lastIndexOf('@') };
  }

  function fetchMentionSuggestions(q: string) {
    if (mentionDebounce.current) clearTimeout(mentionDebounce.current);
    if (q.length === 0) { setMentionSuggestions([]); setMentionOpen(false); return; }
    mentionDebounce.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/users/mention-search?q=${encodeURIComponent(q)}`);
        if (!res.ok) return;
        const json = await res.json();
        const list = (json.data ?? []).slice(0, 4);
        setMentionSuggestions(list);
        setMentionOpen(list.length > 0);
        setMentionIdx(0);
      } catch { /* non-critical */ }
    }, 180);
  }

  function selectMention(displayName: string, discordId?: string | null) {
    const meta = mentionMeta;
    if (!meta) return;
    const cursor = inputRef.current?.selectionStart ?? inputText.length;
    const live = getMentionAt(inputText, cursor) ?? meta;
    const next = inputText.slice(0, live.atStart) + '@' + displayName + ' ' + inputText.slice(live.atStart + 1 + live.query.length);
    setInputText(next.slice(0, 255));
    setMentionOpen(false);
    setMentionSuggestions([]);
    setMentionMeta(null);
    // Remember the Discord ID so the relay can ping exactly this user.
    if (discordId && !pendingMentionsRef.current.some(p => p.name === displayName && p.discordId === discordId)) {
      pendingMentionsRef.current.push({ name: displayName, discordId });
    }
    if (richInputRef.current) richInputRef.current.focus();
    else inputRef.current?.focus();
  }

  function insertMentionFromClick(displayName: string) {
    const textarea = inputRef.current;
    if (textarea) {
      const start = textarea.selectionStart ?? inputText.length;
      const end = textarea.selectionEnd ?? start;
      const next = buildMentionInsert(inputText, displayName, start, end);
      const afterLen = inputText.slice(end).length;
      const newCaret = Math.max(0, next.length - afterLen);
      setInputText(next);
      requestAnimationFrame(() => {
        if (!inputRef.current) return;
        inputRef.current.focus();
        inputRef.current.setSelectionRange(newCaret, newCaret);
      });
      return;
    }
    if (richInputRef.current) {
      const next = buildMentionInsert(inputText, displayName, inputText.length, inputText.length);
      setInputText(next);
      richInputRef.current.innerHTML = buildRichHtml(next);
      requestAnimationFrame(() => {
        if (!richInputRef.current) return;
        richInputRef.current.focus();
        const r = document.createRange();
        r.selectNodeContents(richInputRef.current);
        r.collapse(false);
        const s = window.getSelection();
        if (s) { s.removeAllRanges(); s.addRange(r); }
      });
    }
  }

  // ── Offline outbox helper ─────────────────────────────────────────────────
  // Sends a chat:send frame immediately when the WS is open, or queues it for
  // automatic flush on the next reconnect. Inert in public mode.
  const sendOrQueueChat = useCallback((frame: object) => {
    const ws = wsRef.current;
    const outgoing = frame as { type?: string; payload?: { channelId?: string } };
    if (outgoing.type === 'chat:send' && outgoing.payload?.channelId?.startsWith('server:')) {
      const payload = bridgeSendPayload(outgoing.payload, bridgeStateRef.current);
      if (isPublicMode || !payload || !ws || ws.readyState !== WebSocket.OPEN) {
        showActionToast('err', 'Server bridge is not connected.');
        return;
      }
      ws.send(JSON.stringify({ ...outgoing, payload }));
      return;
    }
    const json = JSON.stringify(frame);
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(json);
    } else if (!isPublicMode) {
      outboxRef.current.enqueue(json, Date.now());
      setOutboxCount(outboxRef.current.size());
    }
  }, [isPublicMode]);

  // Build + send/queue a plain chat:send frame. Centralizes the payload shape
  // (clientCreatedAt stamping, mentions default) shared by every text send site.
  // Log any emoji (native or custom) in an OUTGOING message into the recent-emoji
  // store, so typing+sending an emoji surfaces it in the picker's Recent row the
  // same as clicking it from the picker. Newest-first, deduped, capped at
  // RECENT_EMOJI_LIMIT — all enforced by recordRecentEmoji/save.
  const recordSentEmojis = useCallback((content: string) => {
    const tokens = extractEmojiTokens(content);
    if (tokens.length === 0) return;
    let next = loadRecentEmojiTokens();
    for (const token of tokens) next = recordRecentEmoji(next, token);
    saveRecentEmojiTokens(next);
  }, []);

  const sendChatMessage = useCallback((content: string, channelId: string, mentions: { name: string; discordId: string }[] = []) => {
    recordSentEmojis(content);
    sendOrQueueChat({
      type: 'chat:send',
      payload: { content, channelId, clientCreatedAt: new Date().toISOString(), mentions },
    });
  }, [sendOrQueueChat, recordSentEmojis]);

  // Send a guild:send frame. Unlike chat:send, guild messages are NEVER queued
  // (membership may have changed while offline), so this no-ops when the WS is
  // down. Callers still guard their own input/focus flow on wsOpen. The server
  // resolves the guild from the session, so the payload carries no guild id.
  const sendGuildMessage = useCallback((content: string) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    recordSentEmojis(content);
    ws.send(JSON.stringify(guildSendFrame(content)));
    return true;
  }, [recordSentEmojis]);

  const openPrivateConversation = useCallback((targetUserId: string) => {
    setActiveMainId(PM_MAIN_ID);
    setPmView('inbox');
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      showActionToast('err', 'Private messaging is still connecting. Please try again.');
      return;
    }
    setPrivateMessagingError(null);
    ws.send(JSON.stringify({ type: 'pm:open', payload: { targetUserId } }));
  }, [showActionToast]);

  const retryPrivateConversationList = useCallback(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      showActionToast('err', 'Private messaging is still connecting. Please try again.');
      return;
    }
    setPrivateMessagingError(null);
    ws.send(JSON.stringify({ type: 'pm:list', payload: {} }));
  }, [showActionToast]);

  const sendPrivateMessageFrame = useCallback((conversationId: string, recipientUserId: string, content: string) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    recordSentEmojis(content);
    ws.send(JSON.stringify({
      type: 'pm:send',
      payload: {
        conversationId,
        recipientUserId,
        content,
        clientCreatedAt: new Date().toISOString(),
      },
    }));
  }, [recordSentEmojis]);

  const startEditingMessage = useCallback((message: ChatMessage) => {
    if (!canEditOwnMessage(message, user?.id, isPublicMode)) return;
    setEditingMessage(message);
    editPendingRef.current = false;
    setEditPending(false);
    setInputText(message.content);
    setCtxMenu(null);
    setOpenPicker(null);
    requestAnimationFrame(() => {
      if (richInputRef.current) {
        richInputRef.current.innerHTML = buildRichHtml(message.content);
        richInputRef.current.focus();
        placeRichCaretAtOffset(richInputRef.current, message.content.length);
      } else {
        inputRef.current?.focus();
      }
    });
  }, [user?.id, isPublicMode, buildRichHtml]);

  const cancelEditingMessage = useCallback(() => {
    setEditingMessage(null);
    editPendingRef.current = false;
    setEditPending(false);
    setInputText('');
    if (richInputRef.current) richInputRef.current.innerHTML = '';
    requestAnimationFrame(() => {
      if (richInputRef.current) richInputRef.current.focus();
      else inputRef.current?.focus();
    });
  }, []);

  const sendEditMessage = useCallback((message: ChatMessage, content: string): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !canEditOwnMessage(message, user?.id, isPublicMode)) return false;
    recordSentEmojis(content);
    ws.send(JSON.stringify({
      type: 'chat:edit',
      payload: {
        messageId: message.id,
        content,
        source: message.source,
        ...(message.source === 'pm'
          ? { conversationId: message.channelId }
          : { channelId: message.channelId }),
      },
    }));
    return true;
  }, [user?.id, isPublicMode, recordSentEmojis]);

  // Send a throttled chat:typing frame (once per 2s per scope).
  const sendTyping = useCallback(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (activeMainId === PM_MAIN_ID) return;
    if (isOnGuildTab && !inGuildChat) return;
    const guildId = inGuildChat && myGuild ? myGuild.id : null;
    const scopeKey = guildId ? `guild:${guildId}` : `ch:${activeSubId}`;
    const now = Date.now();
    if ((typingLastSentRef.current[scopeKey] || 0) + 2000 > now) return;
    typingLastSentRef.current[scopeKey] = now;
    ws.send(JSON.stringify({
      type: 'chat:typing',
      payload: guildId ? { guildId } : { channelId: activeSubId },
    }));
  }, [activeMainId, activeSubId, isOnGuildTab, inGuildChat, myGuild?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Card share helpers ────────────────────────────────────────────────────
  // 1-minute cooldown so the "Send to chat" button can't spam-broadcast cards.
  const [cardShareCooldown, setCardShareCooldown] = useState(false);
  const lastCardShareRef = useRef(0);
  const shareCardToChat = useCallback((opts: { command: string; label: string; accent: string; icon: string }) => {
    if (!activeSubId) return;
    if (Date.now() - lastCardShareRef.current < 60_000) return; // cooldown active — ignore
    // Source attribution link for the shared post (like "Fallout Wiki ↗" on wiki shares).
    const src = opts.command.startsWith('/camp')
      ? { sourceName: '76 CAMP Database', sourceUrl: 'https://mrsblobby.github.io/76-CAMPDatabase/Live/' }
      : opts.command.startsWith('/nukecodes')
        ? { sourceName: 'NukaCrypt', sourceUrl: 'https://nukacrypt.com' }
        : opts.command.startsWith('/serverstatus')
          ? { sourceName: 'Bethesda', sourceUrl: 'https://bethesda.net/en/status' }
          : opts.command.startsWith('/minerva')
            ? { sourceName: 'Fallout Builds', sourceUrl: 'https://www.falloutbuilds.com/fo76/minerva' }
          : { sourceName: undefined, sourceUrl: undefined };
    sendOrQueueChat({
      type: 'chat:send',
      payload: {
        // Non-empty content is REQUIRED — the backend drops empty messages. It's
        // the fallback/Discord/history text; the card_share metadata renders the
        // styled inline link in-overlay.
        content: `${opts.icon} ${opts.label} ↗`,
        channelId: activeSubId,
        clientCreatedAt: new Date().toISOString(),
        mentions: [],
        metadata: {
          type: 'card_share',
          command: opts.command,
          label: opts.label,
          accent: opts.accent,
          icon: opts.icon,
          sourceName: src.sourceName,
          sourceUrl: src.sourceUrl,
        } satisfies CardShareMetadata,
      },
    });
    lastCardShareRef.current = Date.now();
    setCardShareCooldown(true);
    setTimeout(() => setCardShareCooldown(false), 60_000);
  }, [activeSubId]);

  /** Re-run a shared card command on the caller's own client (produces an ephemeral card). */
  const openSharedCard = useCallback((command: string, messageChannelId?: string) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    const targetChannelId = resolveSharedCardChannelId(messageChannelId, activeSubId);
    if (!targetChannelId) return;
    if (!/^\/(nukecodes|serverstatus|camp|minerva)\b/.test(command)) return;
    wsRef.current.send(JSON.stringify({
      type: 'chat:send',
      payload: {
        content: command,
        channelId: targetChannelId,
        clientCreatedAt: new Date().toISOString(),
        mentions: [],
      },
    }));
  }, [activeSubId]);

  const handleSend = useCallback(() => {
    setOpenPicker(null);
    const text = inputText.trim();
    if (!text) return;
    if (editingMessage) {
      if (editPending || !sendEditMessage(editingMessage, text)) return;
      editPendingRef.current = true;
      setEditPending(true);
      return;
    }
    // guild:send paths require an active connection (membership may be stale after
    // a reconnect; never queue them). chat:send paths go through sendOrQueueChat which
    // will queue them if the WS is down.
    const wsOpen = wsRef.current?.readyState === WebSocket.OPEN;

    if (activeMainId === PM_MAIN_ID && pmView !== 'inbox') {
      const conversation = privateConversations.find(entry => entry.conversationId === pmView);
      if (!wsOpen || !conversation) return;
      sendPrivateMessageFrame(pmView, conversation.otherUserId, text);
      setInputText('');
      if (richInputRef.current) richInputRef.current.innerHTML = '';
      if (richInputRef.current) richInputRef.current.focus();
      else inputRef.current?.focus();
      return;
    }

    // Client-side relay: intercept /g /t /e /r /i /s so they always go to the
    // correct target channel regardless of which sub-tab is active.
    const spaceIdx = text.indexOf(' ');
    const trigger  = (spaceIdx < 0 ? text : text.slice(0, spaceIdx)).toLowerCase();
    const args     = spaceIdx < 0 ? '' : text.slice(spaceIdx + 1).trim();
    const relay    = BUILTIN_RELAYS.find(b => b.cmd.trigger === trigger);

    // /wiki <term> — open the wiki panel with best-match lookup instead of sending.
    if (trigger === '/wiki') {
      if (args.length >= 1) openWikiPanel(args);
      setInputText('');
      if (richInputRef.current) richInputRef.current.innerHTML = '';
      return;
    }

    // /camp <item> — send to backend; reply is an ephemeral camp_item card.
    if (trigger === '/camp') {
      setInputText('');
      if (richInputRef.current) richInputRef.current.innerHTML = '';
      setCampAcOpen(false);
      setCampAcItems([]);
      if (!args) return;
      const campMentions = pendingMentionsRef.current.slice();
      pendingMentionsRef.current = [];
      sendChatMessage(text, activeSubId, campMentions);
      return;
    }

    // /c <message> — send to your guild. Routed client-side straight to
    // guild:send (see resolveGuildCommand); never queued.
    const guildCommand = resolveGuildCommand(text, !!myGuild && !isPublicMode);
    if (guildCommand) {
      if (guildCommand.kind === 'no-guild') {
        showActionToast('err', 'You are not in a guild.');
        return; // keep the draft
      }
      if (guildCommand.kind === 'empty') {
        setInputText('');
        if (richInputRef.current) richInputRef.current.innerHTML = '';
        return;
      }
      if (!wsOpen) return;
      pendingMentionsRef.current = [];
      sendGuildMessage(guildCommand.content);
      setInputText('');
      if (richInputRef.current) richInputRef.current.innerHTML = '';
      if (richInputRef.current) richInputRef.current.focus();
      else inputRef.current?.focus();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).relayBridge?.returnToGame?.();
      return;
    }

    // /guild <verb> — the shared guild command set (same as the HUD and Discord).
    // View verbs open that Guild view here; a moderator's mute verbs update this
    // overlay's mute list and are also sent so the HUD list matches.
    const guildText = isPublicMode ? null : resolveGuildTextCommand(text, { isMod });
    if (guildText?.kind === 'view') {
      setActiveMainId(GUILD_MAIN_ID);
      setGuildView(guildText.view);
      if (guildText.view === 'directory' && guildText.query) setGuildSearch(guildText.query);
      setInputText('');
      if (richInputRef.current) richInputRef.current.innerHTML = '';
      return;
    }
    if (guildText?.kind === 'mute') {
      const guild = findGuildByRef(knownGuilds.values(), guildText.ref);
      if (guild) {
        const others = settings.mutedGuildIds.filter(id => id !== guild.id);
        patchSettings({ mutedGuildIds: guildText.muted ? [...others, guild.id] : others });
      }
    }
    if (guildText && !inGuildChat) {
      // Commands run server-side and answer privately; send them through General
      // when the current tab is not a chat room (Guild views, the Fallout 76 feed).
      const fo76 = fo76SubsRef.current;
      const target = fo76.some(sub => sub.id === activeSubId) ? activeSubId
        : (fo76.find(sub => sub.name?.toLowerCase() === 'general') ?? fo76[0])?.id;
      if (!target) return;
      pendingMentionsRef.current = [];
      sendChatMessage(slashGuildText(text), target, []);
      setInputText('');
      if (richInputRef.current) richInputRef.current.innerHTML = '';
      return;
    }

    if (overlayShell && trigger === '/s') {
      const state = bridgeStateRef.current;
      if (!args) return;
      if (state.status !== 'ready' || !wsOpen || isPublicMode) {
        showActionToast('err', 'Server bridge is not connected.');
        return; // Keep the draft and mentions; never fall back to another channel.
      }
      sendChatMessage(args, state.channelId, pendingMentionsRef.current.slice());
      pendingMentionsRef.current = [];
      setInputText('');
      if (richInputRef.current) richInputRef.current.innerHTML = '';
      (window as Window & { relayBridge?: { returnToGame?: () => void } }).relayBridge?.returnToGame?.();
      return;
    }

    const mentions = pendingMentionsRef.current.slice();
    pendingMentionsRef.current = [];

    if (relay) {
      setInputText('');
      inputRef.current?.focus();
      if (!args) return; // no message — ignore silently (autocomplete shows usage)
      if (relay.channelId === null) return; // /s not available from web overlay
      sendChatMessage(args, relay.channelId, mentions);
      // Electron only: signal the shell to return focus to FO76 after send.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).relayBridge?.returnToGame?.();
      return;
    }

    // Guild send: when the Guild tab shows guild chat (requires a live
    // connection — guild:send is never queued).
    if (inGuildChat) {
      if (!wsOpen) return;
      // A `.guild` command is sent as `/guild` so the server runs it instead of posting it.
      sendGuildMessage(guildText ? slashGuildText(text) : text);
      setInputText('');
      if (richInputRef.current) richInputRef.current.innerHTML = '';
      if (richInputRef.current) richInputRef.current.focus();
      else inputRef.current?.focus();
      // Electron only: signal the shell to return focus to FO76 after send.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).relayBridge?.returnToGame?.();
      return;
    }

    // Never send to the main "Fallout 76" channel — it's a tab/feed only, not a
    // chat room. (handleMainClick already routes main-tab clicks to General; this
    // is defense-in-depth so a stray main-channel id can't post there.)
    if (mainChannels.some(m => m.id === activeSubId)) return;

    sendChatMessage(text, activeSubId, mentions);
    setInputText('');
    if (richInputRef.current) richInputRef.current.innerHTML = '';
    if (richInputRef.current) richInputRef.current.focus();
    else inputRef.current?.focus();
    // Electron only: signal the shell to return focus to FO76 after send.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).relayBridge?.returnToGame?.();
  }, [inputText, activeSubId, mainChannels, myGuild, inGuildChat, isPublicMode, isMod, knownGuilds, settings.mutedGuildIds, sendChatMessage, sendGuildMessage, activeMainId, pmView, privateConversations, sendPrivateMessageFrame, editingMessage, editPending, sendEditMessage]); // eslint-disable-line react-hooks/exhaustive-deps

  // Moderation actions
  async function executeModAction(body: any) {
    if (!modModal) return;
    const { action, target, isServerMsg } = modModal;
    setModLoading(true);
    setModError(null);
    try {
      if (action === 'delete') {
        if (isServerMsg) {
          await api.delete(`/api/presence/server-messages/${target.id}`);
          setFeedMessages(prev => prev.filter(m => m.id !== target.id));
        } else {
          await api.delete(`/api/messages/${target.id}`);
          setMessages(prev => prev.filter(m => m.id !== target.id));
        }
      } else if (action === 'mute') {
        await api.post(`/api/users/${target.userId}/mute`, { duration: body.duration, reason: body.reason });
      } else if (action === 'kick') {
        await api.post(`/api/users/${target.userId}/kick`);
      } else if (action === 'ban') {
        await api.post(`/api/users/${target.userId}/ban`, { reason: body.reason });
      }
      setModModal(null);
    } catch (err: any) {
      setModError(err.message);
    } finally {
      setModLoading(false);
    }
  }

  const activeMain = mainChannels.find(c => c.id === activeMainId);
  const subChannels = activeMain?.children || [];
  const isOnPmTab = activeMainId === PM_MAIN_ID;
  const activePmConversation = privateConversations.find(c => c.conversationId === pmView) ?? null;
  const pmMainUnread = privateConversations.reduce((sum, conversation) => sum + (conversation.unreadCount || 0), 0);
  const flattenedChannels = useMemo(
    () => [...mainChannels, ...mainChannels.flatMap(m => m.children || [])],
    [mainChannels]
  );

  // Channel IDs the viewer has hidden (resolved from the "Hidden channels" name
  // filter). Used to drop their messages from the feed and to hide their sub-tabs.
  const hiddenChannelIds = useMemo(
    () => overlayShell && tabLayout.ready
      ? new Set(flattenedChannels.filter(c => tabLayout.prefs.hidden.includes(tabKey(c.id))).map(c => c.id))
      : hiddenChannelIdSet(settings.channelFilters, flattenedChannels),
    [settings.channelFilters, flattenedChannels, overlayShell, tabLayout.ready, tabLayout.prefs],
  );

  // Hidden/removed selections must not leave an empty or hidden conversation open.
  // Overlay uses a visible fallback (following a confirmed Server replacement);
  // the website retains its existing aggregate-feed fallback.
  useEffect(() => {
    // The `!== activeMainId` guard prevents an effect loop if the redirect target
    // (the main feed) were itself somehow in the hidden set.
    const unavailable = !!overlayShell && !!activeMain && activeSubId !== activeMainId && !subChannels.some(c => c.id === activeSubId);
    if (activeSubId && activeSubId !== activeMainId && (hiddenChannelIds.has(activeSubId) || unavailable)) {
      setActiveSubId(overlayShell ? replacementTab(subChannels, tabLayout.prefs, activeSubId)?.id ?? activeMainId : activeMainId);
    }
  }, [hiddenChannelIds, activeSubId, activeMainId, overlayShell, subChannels, tabLayout.prefs]);

  const activeSub = flattenedChannels.find(c => c.id === activeSubId);
  // GIFs default OFF (shown only when explicitly enabled); emojis default ON
  // (hidden only when explicitly disabled) — keeps the emoji picker available
  // even against a backend that predates these per-channel flags.
  const activeChannelAllowsGifs = activeSub?.allowGifs === true;
  const activeChannelAllowsEmojis = activeSub?.allowEmojis !== false;
  const isMainAsFeed = mainChannels.some(m => m.id === activeSubId);
  const isGeneralSubFeed = !!activeSub && activeSub.parentId != null
    && activeSub.name?.toLowerCase() === 'general';
  const isMainFeedView = isMainAsFeed || isGeneralSubFeed;

  const feedParent = isGeneralSubFeed
    ? mainChannels.find(m => m.id === activeSub?.parentId)
    : activeMain;

  // Keep the view context current (for live mention detection) and clear unread
  // badges for whatever channel(s) I'm now looking at.
  useEffect(() => {
    const feedId = isMainFeedView && feedParent ? feedParent.id : null;
    const feedChildIds = isMainFeedView && feedParent ? (feedParent.children || []).map(c => c.id) : [];
    const activeGuildId = inGuildChat && myGuild ? myGuild.id : null;
    viewCtxRef.current = { activeSubId, feedId, feedChildIds, activeGuildId };
    jumpIdxRef.current = 0;
    // NOTE: do NOT clear dismissedMentionIdsRef on channel switch — dismissed
    // mentions must stay dismissed across tab changes. A dismissed mention
    // should never re-appear; only genuinely new mentions show the button.
    setUnreadMentions(prev => {
      const clearIds = activeGuildId ? [activeGuildId] : feedId ? [feedId, ...feedChildIds] : [activeSubId];
      if (!clearIds.some(id => prev[id])) return prev;
      const next = { ...prev };
      for (const id of clearIds) delete next[id];
      return next;
    });
    setUnreadChannels(prev => {
      const next = { ...prev };
      if (activeMainId !== GUILD_MAIN_ID && activeMainId !== PM_MAIN_ID) delete next[activeSubId];
      return next;
    });
  }, [activeSubId, isMainFeedView, feedParent, activeMainId, inGuildChat, myGuild?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const visibleMessages = useMemo(() => {
    // Client-side block filter backstop (server enforcement is primary): hide
    // messages authored by a blocked user. Never hides your own / system / bot.
    const notBlocked = (m: ChatMessage) =>
      !m.userId || m.userId === (user?.id ?? '') || !blockedIds.has(m.userId);
    if (activeMainId === PM_MAIN_ID && pmView !== 'inbox') {
      return (privateMessages[pmView] ?? []).filter(notBlocked);
    }
    // Guild chat view: messages keyed by guild id (channelId === guild id, source 'guild').
    if (inGuildChat && myGuild) {
      return messages.filter(m => m.source === 'guild' && m.channelId === myGuild.id && notBlocked(m));
    }
    if (isMainFeedView && feedParent) {
      const childIds = (feedParent.children || []).map(c => c.id);
      // Members see their own guild chat inline (source 'guild', [GuildName]
      // tag). Privileged mods (isMod && !isPublicMode) also see foreign-guild
      // messages via shouldShowInMainFeed — server-enforced, never in public mode.
      const combined = moderationEnabled
        ? [...new Map([...messages, ...moderatorHistoryPage, ...moderatorRows].map(row => [row.id, row])).values()].sort((a, b) => (a.timestamp ?? '').localeCompare(b.timestamp ?? ''))
        : messages;
      const eligible = combined
        .filter(m =>
          (((moderationEnabled || overlayShell) && m.channelId.startsWith('server:')) || shouldShowInMainFeed(m, {
            feedParentId: feedParent.id,
            childIds,
            myGuildId: isPublicMode ? null : myGuild?.id ?? null,
            isMod,
            isPublicMode,
            mutedGuildIds: settings.mutedGuildIds,
          })) &&
          !(moderationEnabled && mutedServerRooms.includes(m.channelId)) &&
          // Drop messages from channels the viewer hid (e.g. Trading) out of the
          // aggregated feed.
          !hiddenChannelIds.has(m.channelId) &&
          notBlocked(m)
        );
      return bridgeReplayRowsInMainFeed(eligible, bridgeReplayIdsRef.current);
    }
    return messages.filter(m => ((overlayShell && activeSubId.startsWith('server:'))
      ? m.channelId.startsWith('server:') : m.channelId === activeSubId) && notBlocked(m));
  }, [messages, moderatorRows, moderatorHistoryPage, moderationEnabled, roomMutes, activeSubId, isMainFeedView, feedParent, activeMainId, inGuildChat, myGuild, pmView, blockedIds, user?.id, isPublicMode, isMod, hiddenChannelIds, settings.mutedGuildIds, privateMessages, overlayShell]);

  // Keep cached history intact; only limit expensive row construction in desktop chat.
  const renderScope = `${activeMainId}|${activeSubId}|${inGuildChat ? 'guild' : effectiveGuildView}|${pmView}`;
  const [renderWindow, setRenderWindow] = useState<{ scope: string; firstId: string | null; all: boolean }>({
    scope: '', firstId: null, all: false,
  });
  const renderAnchorRef = useRef<{ scope: string; height: number; top: number } | null>(null);
  const windowMatches = renderWindow.scope === renderScope;
  const renderStart = overlayShell ? messageWindowStart(visibleMessages,
    windowMatches ? renderWindow.firstId : null, windowMatches && renderWindow.all) : 0;
  const renderedMessages = useMemo(() => visibleMessages.slice(renderStart), [visibleMessages, renderStart]);
  freezeRenderWindowRef.current = () => {
    if (overlayShell && renderStart > 0 && (!windowMatches || (!renderWindow.firstId && !renderWindow.all))) {
      setRenderWindow({ scope: renderScope, firstId: visibleMessages[renderStart].id, all: false });
    }
  };
  resetRenderWindowRef.current = () => {
    renderAnchorRef.current = null;
    setRenderWindow(previous => previous.scope === renderScope && previous.firstId === null && !previous.all
      ? previous : { scope: renderScope, firstId: null, all: false });
  };
  revealAllHistoryRef.current = () => {
    if (overlayShell) setRenderWindow({ scope: renderScope, firstId: null, all: true });
  };
  revealCachedHistoryRef.current = () => {
    if (!overlayShell || renderStart === 0) return false;
    if (renderAnchorRef.current) return true;
    const cont = messagesContRef.current;
    if (!cont) return false;
    renderAnchorRef.current = { scope: renderScope, height: cont.scrollHeight, top: cont.scrollTop };
    setRenderWindow({ scope: renderScope, firstId: previousMessagePage(visibleMessages, renderStart), all: false });
    return true;
  };
  useLayoutEffect(() => {
    const anchor = renderAnchorRef.current;
    renderAnchorRef.current = null;
    const cont = messagesContRef.current;
    if (anchor && anchor.scope === renderScope && cont) {
      cont.scrollTop = anchor.top + cont.scrollHeight - anchor.height;
    }
  }, [renderedMessages, renderScope]);

  // After a mention-badge click switched channel, run the scroll once the new
  // channel's messages have rendered into the DOM (this effect re-runs whenever
  // the visible set / active sub changes).
  useEffect(() => {
    if (!pendingJumpRef.current) return;
    pendingJumpRef.current = false;
    // Defer one frame so the message nodes (incl. [data-mention-msg]) are painted.
    const id = requestAnimationFrame(() => { jumpIdxRef.current = 0; jumpToMention(); });
    return () => cancelAnimationFrame(id);
  }, [visibleMessages, activeSubId, renderStart]); // eslint-disable-line react-hooks/exhaustive-deps

  // Which visible messages mention me (for jump-to-mention).
  // Also fires on the viewer's configured notification keywords (#422), so the
  // existing highlight / unread-badge / jump-to-mention pipeline covers them with
  // no extra wiring. Read through a ref so changing the keyword list takes effect
  // immediately without rebuilding this callback (and re-rendering the feed).
  const msgMentionsMe = useCallback((m: ChatMessage) =>
    m.userId !== myUserIdRef.current
      && messageTriggersNotify(m.content, myNamesRef.current, notifyKeywordsRef.current, chatEntities(m.metadata ?? null), myDiscordIdRef.current),
  []);
  // Show the jump button only when there is at least one visible mention whose
  // message id has NOT yet been dismissed. dismissedMentionEpoch is bumped each
  // time we add to the dismissed set so this recomputes correctly.
  // NOTE: hasMentionsInView is kept for any internal scroll/dismiss logic but is
  // no longer used to gate the central jump button (see hasCrossChannelMention below).
  const hasMentionsInView = useMemo(
    () => visibleMessages.some(m => msgMentionsMe(m) && !dismissedMentionIdsRef.current.has(m.id)),
    [visibleMessages, dismissedMentionEpoch], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // Cross-channel unread mention: any channel OTHER than the one currently in view
  // has an undismissed @mention badge. This drives the central "Jump to mention"
  // button — we suppress the button for the active channel (the user can already
  // see those messages) and show it only for mentions elsewhere.
  const hasCrossChannelMention = useMemo(() => {
    const v = viewCtxRef.current;
    return Object.entries(unreadMentions).some(([chId, n]) => {
      if (n <= 0) return false;
      // Is this channel currently in view?
      const inView = v.feedId
        ? (chId === v.feedId || v.feedChildIds.includes(chId))
        : chId === v.activeSubId;
      return !inView;
    });
  }, [unreadMentions, activeSubId]); // eslint-disable-line react-hooks/exhaustive-deps
  // For the cross-channel jump button: find the channel with the most unread cross-
  // channel mentions so clicking the button navigates to the right place.
  const crossChannelJumpTarget = useMemo((): Channel | null => {
    const v = viewCtxRef.current;
    let bestChannel: Channel | null = null;
    let bestCount = 0;
    for (const ch of mainChannels) {
      const allIds = [ch.id, ...(ch.children || []).map(s => s.id)];
      const total = allIds.reduce((s, id) => {
        const inView = v.feedId
          ? (id === v.feedId || v.feedChildIds.includes(id))
          : id === v.activeSubId;
        return s + (!inView ? (unreadMentions[id] || 0) : 0);
      }, 0);
      if (total > bestCount) { bestCount = total; bestChannel = ch; }
    }
    return bestChannel;
  }, [unreadMentions, activeSubId, mainChannels]); // eslint-disable-line react-hooks/exhaustive-deps
  const persistDismissed = () => {
    try {
      localStorage.setItem('fcm-dismissed-mentions', JSON.stringify([...dismissedMentionIdsRef.current]));
    } catch { /* ignore */ }
  };
  const jumpToMention = () => {
    const cont = messagesContRef.current;
    if (!cont) return;
    if (renderStart > 0) {
      pendingJumpRef.current = true;
      revealAllHistoryRef.current();
      return;
    }
    const nodes = cont.querySelectorAll('[data-mention-msg="1"]');
    if (nodes.length === 0) {
      // No DOM nodes — dismiss all visible mention ids so the button goes away.
      visibleMessages.filter(msgMentionsMe).forEach(m => dismissedMentionIdsRef.current.add(m.id));
      persistDismissed();
      setDismissedMentionEpoch(e => e + 1);
      return;
    }
    const i = jumpIdxRef.current % nodes.length;
    jumpIdxRef.current = i + 1;
    // Explicit mention navigation is reading intent, unlike a layout scroll.
    stickToBottomRef.current = false;
    scrollPinGenerationRef.current++;
    didInitialScrollRef.current = true;
    if (initialScrollTimerRef.current !== null) {
      clearTimeout(initialScrollTimerRef.current);
      initialScrollTimerRef.current = null;
    }
    nodes[i].scrollIntoView({ behavior: 'smooth', block: 'center' });
    // Mark the message at this index as dismissed by its data attribute or id.
    const el = nodes[i] as HTMLElement;
    const msgId = el.dataset.msgId ?? el.id;
    if (msgId) { dismissedMentionIdsRef.current.add(msgId); persistDismissed(); }
    // If no more undismissed mentions remain, bump epoch to hide the button.
    const anyUndismissed = visibleMessages.some(
      m => msgMentionsMe(m) && !dismissedMentionIdsRef.current.has(m.id),
    );
    if (!anyUndismissed) setDismissedMentionEpoch(e => e + 1);
  };

  // Clicking an unread @mention badge: switch to the channel that holds the
  // mention, then scroll the mentioning message into view. The scroll can't run
  // synchronously because the target channel's messages haven't rendered yet —
  // we set pendingJumpRef and a post-render effect (keyed on visibleMessages /
  // activeSubId) fires jumpToMention on the next tick. Works cross-channel:
  //   - MAIN badge: activate the main, then pick the sub with unread mentions
  //     (highest count) — or the main's General feed — as the active sub.
  //   - SUB badge: activate that sub directly.
  const jumpToMainMention = (e: React.MouseEvent, ch: Channel) => {
    e.stopPropagation();
    setActiveMainId(ch.id);
    // Prefer the sub-channel carrying the most unread mentions; fall back to the
    // main's own id (combined feed) if only the main itself is badged.
    const subs = ch.children || [];
    let bestId = (unreadMentions[ch.id] || 0) > 0 ? ch.id : '';
    let bestN = unreadMentions[ch.id] || 0;
    for (const s of subs) {
      const n = unreadMentions[s.id] || 0;
      if (n > bestN) { bestN = n; bestId = s.id; }
    }
    if (!bestId) {
      const general = subs.find(s => s.name?.toLowerCase() === 'general') ?? subs[0];
      bestId = general ? general.id : ch.id;
    }
    setActiveSubId(bestId);
    pendingJumpRef.current = true;
  };
  const jumpToSubMention = (e: React.MouseEvent, subId: string) => {
    e.stopPropagation();
    setActiveSubId(subId);
    pendingJumpRef.current = true;
  };

  // Unread @mention count for a main channel = its own + all its sub-channels'.
  const mainUnread = (ch: Channel) => {
    let t = unreadMentions[ch.id] || 0;
    for (const s of ch.children || []) t += unreadMentions[s.id] || 0;
    return t;
  };

  // Theme-accent unread pill, drawn left of a tab label.
  const UnreadBadge = ({ n, onClick }: { n: number; onClick?: (e: React.MouseEvent) => void }) => (
    <span
      onClick={onClick}
      title={onClick ? 'Jump to mention' : undefined}
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        minWidth: '14px', height: '14px', padding: '0 4px', marginRight: '4px',
        borderRadius: '7px', background: primaryColor, color: bgRgba,
        fontSize: `${Math.max(7, fontSize - 3)}px`, fontWeight: 'bold', lineHeight: 1,
        verticalAlign: 'middle',
        cursor: onClick ? 'pointer' : 'inherit',
        ...(overlayShell ? { WebkitAppRegion: 'no-drag' } as React.CSSProperties : {}),
      }}
    >{n > 9 ? '9+' : n}</span>
  );

  // Render message content with @mention tokens highlighted in the theme accent,
  // and URLs as truncated clickable hyperlinks (full URL is the href).
  // `inGuildView`: true when rendering a message in the guild chat view. Inline
  // image/GIF/video rendering is ONLY allowed in guild chat — in public/channel
  // views any media URL is rendered as a plain link (no inline img/video).
  // Cache rendered content by (scope|text), reset when the styling deps change.
  // Returning the SAME element array for unchanged message text lets React skip
  // reconciling those subtrees on unrelated re-renders (notably every keystroke in
  // the input) — the bulk of the "holding Backspace lags" cost was re-running
  // splitParts + rebuilding content nodes for all ~300 visible messages per key.
  const renderContentCache = useMemo(
    () => new Map<string, React.ReactNode>(),
    [primaryText, glowEnabled, primaryColor, textAlpha],
  );
  const renderContent = useCallback((content: string, inGuildView = false, metadata: ChatMessageMetadata = null): React.ReactNode => {
    const entities = chatEntities(metadata);
    const ck = (inGuildView ? 'g|' : 'c|') + content + '|' + JSON.stringify(entities);
    const cached = renderContentCache.get(ck);
    if (cached !== undefined) return cached;
    const out = splitParts(content, entities).map((p, i) => {
      if (p.kind === 'mention') {
        return (
          <span key={i} style={{
            color: primaryText, fontWeight: 'bold',
            textShadow: glowEnabled ? `0 0 4px ${hexAlpha(primaryColor, 0.5 * textAlpha)}` : 'none',
          }} data-discord-user-id={p.discordId}>{p.text}</span>
        );
      }
      if (p.kind === 'channel' && p.url) {
        return (
          <a key={i} href={p.url} target="_blank" rel="noopener noreferrer"
            title={`Open ${p.text} in Discord`}
            onClick={e => e.stopPropagation()}
            style={{
              color: primaryText, fontWeight: 'bold', textDecoration: 'none',
              borderBottom: `1px solid ${hexAlpha(primaryColor, 0.55)}`,
              textShadow: glowEnabled ? `0 0 4px ${hexAlpha(primaryColor, 0.5 * textAlpha)}` : 'none',
            }}
          >{p.text}</a>
        );
      }
      if (p.kind === 'url' && p.url) {
        const media = inGuildView ? classifyMedia(p.url) : null;
        // Renderable image URL — render ONLY in guild chat. In channel views
        // fall through to the plain hyperlink below (no inline images).
        // Relative media URLs (e.g. uploaded emblems) are resolved via
        // resolveMediaUrl so they load in the Electron overlay too.
        if (media === 'image') {
          const src = resolveMediaUrl(p.url);
          return (
            <span key={i} onClick={e => { e.stopPropagation(); e.preventDefault(); setLightboxUrl(src); }}
              style={{ display: 'block', marginTop: '4px', cursor: 'zoom-in' }}
            >
              <img src={src} alt="" loading="lazy"
                style={{
                  display: 'block',
                  maxWidth: '240px',
                  maxHeight: '180px',
                  objectFit: 'contain',
                  border: `1px solid ${hexAlpha(primaryColor, 0.25)}`,
                  borderRadius: '3px',
                  background: 'rgba(0,0,0,0.3)',
                }}
              />
            </span>
          );
        }
        const link = (
          <a key={`${i}-link`} href={p.url} target="_blank" rel="noopener noreferrer"
            title={p.url}
            onClick={e => e.stopPropagation()}
            style={{
              color: primaryText, fontWeight: 'bold',
              textDecoration: 'underline',
              textShadow: glowEnabled ? `0 0 4px ${hexAlpha(primaryColor, 0.5 * textAlpha)}` : 'none',
            }}
          >{truncateUrl(p.url)}</a>
        );
        if (media === 'video') {
          return (
            <React.Fragment key={i}>
              {link}
              <video src={p.url} autoPlay loop muted playsInline
                onClick={e => e.stopPropagation()}
                style={{
                  display: 'block',
                  maxWidth: '280px',
                  maxHeight: '180px',
                  marginTop: '4px',
                  border: `1px solid ${hexAlpha(primaryColor, 0.25)}`,
                  borderRadius: '3px',
                  background: 'rgba(0,0,0,0.3)',
                }}
              />
            </React.Fragment>
          );
        }
        return link;
      }
      if (p.kind === 'emoji' && p.url && p.fallbackUrl && p.emojiName) {
        return <InlineDiscordEmoji key={i} name={p.emojiName} primaryUrl={p.url} fallbackUrl={p.fallbackUrl} />;
      }
      return <React.Fragment key={i}>{p.text}</React.Fragment>;
    });
    if (renderContentCache.size > 1000) renderContentCache.clear();
    renderContentCache.set(ck, out);
    return out;
  }, [renderContentCache]);

  // Display-name priority resolution (Bug 2): apply the same FO76 name >
  // discordDisplayName > discordUsername priority as the desktop overlay.
  // The backend already resolves displayName server-side before broadcasting,
  // so msg.username is usually correct. This helper additionally applies any
  // fresh identity from user:identity_updated frames so history messages with
  // stale login-handle usernames get corrected immediately.
  const resolveUsername = useCallback((msg: ChatMessage): string => {
    if (msg.userId && msg.source !== 'bot' && msg.username !== '[Vault-Tec]') {
      const known = knownDisplayNames.current.get(msg.userId);
      if (known) return known;
    }
    return msg.username;
  }, []);

  const toggleGuildFeedMute = useCallback((guildId: string, guildName: string) => {
    if (!isMod || isPublicMode) return;
    const muted = new Set(settings.mutedGuildIds ?? []);
    const wasMuted = muted.has(guildId);
    if (wasMuted) muted.delete(guildId);
    else muted.add(guildId);
    patchSettings({ mutedGuildIds: [...muted] });
    showActionToast('ok', wasMuted
      ? `${guildName} is visible in General again`
      : `${guildName} is muted in General`);
  }, [isMod, isPublicMode, settings.mutedGuildIds, showActionToast, patchSettings]);

  // ── Active tab rendering helpers ──────────────────────────────────────────
  function renderMainTab(ch: Channel) {
    const isActive = ch.id === activeMainId;
    const unread = mainUnread(ch);
    // Desktop-overlay parity (Electron shell only): the active main tab renders
    // as a bordered "cutout" box with a faint fill + theme-color label, exactly
    // like ChatOverlayWindow.cs draws it (top/left/right border, faint inner
    // fill, primary-color text). On the website (overlayShell == null) the tab
    // keeps its original flat text look — no appearance change there.
    if (overlayShell) {
      // Desktop-overlay main-tab parity (authoritative): a SUBTLE BORDERED
      // OUTLINE tab — the Pip-Boy 3-sided border (top + left + right, OPEN at the
      // bottom so it sits on the divider), TRANSPARENT interior, theme-colored
      // text, proper-case ("Fallout 76"). The main-tab font is slightly LARGER
      // than the sub-tab font (main > sub). The active tab is measured (ref) so
      // the divider below can cut out under it.
      return (
        <div key={ch.id} ref={isActive ? activeMainTabRef : undefined} onClick={() => handleMainClick(ch.id)} style={{
          height: '20px',
          // BOTTOM-aligned in the 28px tab row so the tab's open bottom always
          // sits ON the cutout divider (row bottom) — otherwise a shorter tab
          // floats centered and its side borders stop short of the divider,
          // leaving the bottom corners disconnected ("no corners").
          alignSelf: 'flex-end',
          // Left padding is the tab's own text inset; combined with the row's
          // 8px padding it puts the "F" of "Fallout" at x=16 — the SAME x the
          // sub-tab row uses for the "G" of "General" (see the sub-row below).
          padding: '0 9px 0 8px',
          marginRight: '4px',
          marginBottom: '-1px',            // overlap the divider (open bottom sits on it)
          // Main tab font: still a touch BIGGER than the sub-tab font (sub uses
          // fontSize - 1), but trimmed down — it was reading a little too large.
          fontSize: `${fontSize}px`,
          fontWeight: 'bold',
          letterSpacing: tabLetterSpacing,
          cursor: 'pointer',
          color: isActive ? primaryText : inactiveTabText,
          background: 'transparent',       // transparent interior — outline only
          borderTop: isActive ? `1px solid ${hexAlpha(primaryColor, 0.5)}` : '1px solid transparent',
          borderLeft: isActive ? `1px solid ${hexAlpha(primaryColor, 0.5)}` : '1px solid transparent',
          borderRight: isActive ? `1px solid ${hexAlpha(primaryColor, 0.5)}` : '1px solid transparent',
          borderBottom: 'none',            // open bottom — sits on the cutout divider
          textTransform: 'uppercase' as const,
          userSelect: 'none',
          whiteSpace: 'nowrap',           // label NEVER wraps mid-word ("FALLOUT 76" stays one line)
          display: 'inline-flex', alignItems: 'center', boxSizing: 'border-box',
          textShadow: isActive && glowEnabled ? `0 0 6px ${hexAlpha(primaryColor, 0.6 * textAlpha)}, ${textOutline}` : textOutline,
          // Clicking a tab switches channel (not a drag).
          WebkitAppRegion: 'no-drag',
        } as React.CSSProperties}>
          {unread > 0 && <UnreadBadge n={unread} onClick={e => jumpToMainMention(e, ch)} />}
          {ch.name}
        </div>
      );
    }
    // Website parity (overlayShell == null): the active main tab gets the SAME
    // Pip-Boy 3-sided bordered "cutout" treatment as the Electron shell — top +
    // left + right border (open at the bottom so it sits ON the divider),
    // transparent fill, theme-colored bold label. Measured via activeMainTabRef
    // so the row divider below cuts out under it. (No window-drag region on web.)
    return (
      <div key={ch.id} ref={isActive ? activeMainTabRef : undefined} onClick={() => handleMainClick(ch.id)} style={{
        height: '20px',
        alignSelf: 'flex-end',
        padding: '0 9px 0 8px',
        marginRight: '4px',
        marginBottom: '-1px',            // overlap the divider (open bottom sits on it)
        fontSize: `${fontSize}px`,
        fontWeight: 'bold',
        letterSpacing: tabLetterSpacing,
        cursor: 'pointer',
        color: isActive ? primaryText : inactiveTabText,
        background: 'transparent',
        borderTop: isActive ? `1px solid ${hexAlpha(primaryColor, 0.5)}` : '1px solid transparent',
        borderLeft: isActive ? `1px solid ${hexAlpha(primaryColor, 0.5)}` : '1px solid transparent',
        borderRight: isActive ? `1px solid ${hexAlpha(primaryColor, 0.5)}` : '1px solid transparent',
        borderBottom: 'none',            // open bottom — sits on the cutout divider
        textTransform: 'uppercase' as const,
        userSelect: 'none',
        whiteSpace: 'nowrap',           // label NEVER wraps mid-word
        display: 'inline-flex', alignItems: 'center', boxSizing: 'border-box',
        textShadow: isActive && glowEnabled ? `0 0 6px ${hexAlpha(primaryColor, 0.6 * textAlpha)}, ${textOutline}` : textOutline,
      }}>
        {unread > 0 && <UnreadBadge n={unread} onClick={e => jumpToMainMention(e, ch)} />}
        {ch.name}
      </div>
    );
  }

  // ── Guild tab render helper ───────────────────────────────────────────────
  function renderGuildMainTab() {
    const isActive = activeMainId === GUILD_MAIN_ID;
    const guildMainUnread = myGuild ? (unreadMentions[myGuild.id] || 0) : 0;
    const style: React.CSSProperties = {
      height: '20px', alignSelf: 'flex-end',
      padding: '0 9px 0 8px', marginRight: '4px', marginBottom: '-1px',
      fontSize: `${fontSize}px`, fontWeight: 'bold', letterSpacing: tabLetterSpacing,
      cursor: 'pointer', color: isActive ? primaryText : inactiveTabText,
      background: 'transparent',
      borderTop: isActive ? `1px solid ${hexAlpha(primaryColor, 0.5)}` : '1px solid transparent',
      borderLeft: isActive ? `1px solid ${hexAlpha(primaryColor, 0.5)}` : '1px solid transparent',
      borderRight: isActive ? `1px solid ${hexAlpha(primaryColor, 0.5)}` : '1px solid transparent',
      borderBottom: 'none',
      textTransform: 'uppercase', userSelect: 'none', whiteSpace: 'nowrap',
      display: 'inline-flex', alignItems: 'center', boxSizing: 'border-box',
      textShadow: isActive && glowEnabled ? `0 0 6px ${hexAlpha(primaryColor, 0.6 * textAlpha)}, ${textOutline}` : textOutline,
      ...(overlayShell ? { WebkitAppRegion: 'no-drag' } as React.CSSProperties : {}),
    };
    return (
      <div key={GUILD_MAIN_ID} data-fcm-main-tab="guild" ref={isActive ? activeMainTabRef : undefined} onClick={() => setActiveMainId(GUILD_MAIN_ID)} style={style}>
        {guildMainUnread > 0 && <UnreadBadge n={guildMainUnread} />}
        {pendingGuildCount > 0 && <UnreadBadge n={pendingGuildCount} />}
        GUILD
      </div>
    );
  }

  function renderPmMainTab() {
    const isActive = activeMainId === PM_MAIN_ID;
    const tabStyle: React.CSSProperties = {
      height: '20px',
      alignSelf: 'flex-end',
      padding: '0 9px 0 8px',
      marginRight: '4px',
      marginBottom: '-1px',
      fontSize: `${fontSize}px`,
      fontWeight: 'bold',
      letterSpacing: tabLetterSpacing,
      cursor: 'pointer',
      color: isActive ? primaryText : inactiveTabText,
      background: 'transparent',
      borderTop: isActive ? `1px solid ${hexAlpha(primaryColor, 0.5)}` : '1px solid transparent',
      borderLeft: isActive ? `1px solid ${hexAlpha(primaryColor, 0.5)}` : '1px solid transparent',
      borderRight: isActive ? `1px solid ${hexAlpha(primaryColor, 0.5)}` : '1px solid transparent',
      borderBottom: 'none',
      textTransform: 'uppercase',
      userSelect: 'none',
      whiteSpace: 'nowrap',
      display: 'inline-flex',
      alignItems: 'center',
      boxSizing: 'border-box',
      textShadow: isActive && glowEnabled ? `0 0 6px ${hexAlpha(primaryColor, 0.6 * textAlpha)}, ${textOutline}` : textOutline,
      ...(overlayShell ? { WebkitAppRegion: 'no-drag' } as React.CSSProperties : {}),
    };
    return (
      <div key={PM_MAIN_ID} ref={isActive ? activeMainTabRef : undefined} onClick={() => setActiveMainId(PM_MAIN_ID)} style={tabStyle}>
        {pmMainUnread > 0 && <UnreadBadge n={pmMainUnread} />}
        PM
      </div>
    );
  }

  // ── Render ────────────────────────────────────────────────────────────────
  // Memoized normal-feed message rows. Decoupled from inputText so typing
  // (e.g. holding Backspace) no longer re-renders all ~300 rows. Recomputes
  // only when a listed dependency actually changes.
  const filteredPrivateConversations = useMemo(() => {
    const term = pmSearch.trim().toLowerCase();
    if (!term) return privateConversations;
    return privateConversations.filter(conversation => {
      const formattedPreview = formatPrivateConversationPreview(
        conversation,
        privateMessages[conversation.conversationId],
        user?.id ?? '',
      ).toLowerCase();
      return conversation.otherDisplayName.toLowerCase().includes(term)
        || conversation.lastMessagePreview.toLowerCase().includes(term)
        || formattedPreview.includes(term);
    });
  }, [privateConversations, privateMessages, pmSearch, user?.id]);

  const privateSearchResults = useMemo(() => {
    const existingUserIds = new Set(privateConversations.map(conversation => conversation.otherUserId));
    return pmSearchResults.filter(result => !existingUserIds.has(result.userId));
  }, [pmSearchResults, privateConversations]);

  function renderPrivateInboxContent() {
    return (
      <div data-pm-inbox="true" style={{ padding: '6px 8px 8px' }}>
        <input
          value={pmSearch}
          onChange={e => setPmSearch(e.target.value)}
          placeholder="Type to search..."
          style={{
            width: '100%',
            boxSizing: 'border-box',
            marginBottom: '8px',
            background: inputBgRgba,
            border: `1px solid ${hexAlpha(primaryColor, 0.25)}`,
            color: textRgba,
            fontFamily: theme.fontFamily,
            fontSize: `${fontSize}px`,
            lineHeight: '18px',
            padding: '5px 8px',
            outline: 'none',
          }}
        />
        {privateMessagingError && (
          <div role="status" style={{
            marginBottom: '8px',
            padding: '6px 4px',
            color: '#FF9A9A',
            border: '1px solid rgba(255,96,96,0.45)',
            fontSize: `${Math.max(10, fontSize - 1)}px`,
          }}>
            {privateMessagingError}
            <button
              type="button"
              onClick={retryPrivateConversationList}
              style={{
                display: 'block',
                marginTop: '5px',
                padding: '2px 0',
                background: 'transparent',
                border: 0,
                color: primaryColor,
                cursor: 'pointer',
                fontFamily: theme.fontFamily,
                fontSize: `${Math.max(9, fontSize - 2)}px`,
                letterSpacing: '0.06em',
              }}
            >RETRY</button>
          </div>
        )}
        {privateSearchResults.length > 0 && (
          <div style={{ marginBottom: '8px' }}>
            <div style={{ color: hexAlpha(dimText, 0.8), fontSize: '10px', letterSpacing: '0.08em', marginBottom: '4px' }}>
              USERS
            </div>
            {privateSearchResults.map(result => (
              <div
                key={`pm-user-${result.userId}`}
                onClick={() => {
                  setPmSearch('');
                  setPmSearchResults([]);
                  openPrivateConversation(result.userId);
                }}
                style={{
                  padding: '6px 4px',
                  cursor: 'pointer',
                  borderBottom: `1px solid ${hexAlpha(primaryColor, 0.08)}`,
                }}
                onMouseEnter={e => { e.currentTarget.style.background = hexAlpha(primaryColor, 0.08); }}
                onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}
              >
                <div style={{ color: primaryText, fontWeight: 'bold', textShadow: textOutline }}>
                  {result.displayName}
                </div>
              </div>
            ))}
          </div>
        )}
        {pmSearchLoading && (
          <div style={{ color: dimText, fontSize: `${Math.max(10, fontSize - 1)}px`, marginBottom: '6px' }}>
            Searching...
          </div>
        )}
        {filteredPrivateConversations.length === 0 ? (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: '120px',
            color: hexAlpha(theme.secondaryColor, 0.4),
            fontSize: `${fontSize}px`,
            fontFamily: theme.fontFamily,
          }}>
            No Private Messages Yet...
          </div>
        ) : (
          filteredPrivateConversations.map(conversation => (
            <div
              key={conversation.conversationId}
              data-pm-inbox-row="true"
              onClick={() => setPmView(conversation.conversationId)}
              style={{
                padding: '6px 4px',
                cursor: 'pointer',
                borderBottom: `1px solid ${hexAlpha(primaryColor, 0.08)}`,
              }}
              onMouseEnter={e => { e.currentTarget.style.background = hexAlpha(primaryColor, 0.08); }}
              onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}
            >
              <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px' }}>
                <span style={{
                  flex: 1,
                  color: primaryText,
                  fontWeight: 'bold',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  textShadow: textOutline,
                }}>
                  <GuildChip tag={conversation.otherGuildTag} color={conversation.otherGuildColor} fallbackColor={primaryText} />
                  {conversation.otherGuildTag ? ' ' : null}
                  {conversation.otherDisplayName}
                </span>
                <span style={{
                  color: hexAlpha(dimText, 0.78),
                  fontSize: `${Math.max(9, fontSize - 2)}px`,
                  whiteSpace: 'nowrap',
                  textShadow: textOutline,
                }}>
                  {formatMessageTimestamp(conversation.lastMessageAt, settings.timestampFormat)}
                </span>
                {conversation.unreadCount > 0 && <UnreadBadge n={conversation.unreadCount} />}
              </div>
              <div style={{
                color: textRgba,
                fontSize: `${Math.max(10, fontSize - 1)}px`,
                marginTop: '2px',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                textShadow: textOutline,
              }}>
                {formatPrivateConversationPreview(
                  conversation,
                  privateMessages[conversation.conversationId],
                  user?.id ?? '',
                )}
              </div>
            </div>
          ))
        )}
      </div>
    );
  }

  const inputPlaceholder = editingMessage ? 'Edit message...' : 'Type a message...';
  const composerMaxLength = editingMessage && editingMessage.source !== 'pm' ? 500 : 255;
  const showComposer = !isPublicMode
    && !adminFeedActive
    && (!isOnGuildTab || inGuildChat)
    && (!isOnPmTab || pmView !== 'inbox');

  // The composer unmounts on views without one (the Guild directory, roster and settings, the
  // PM inbox). The draft stays in inputText, but the overlay's rich input is filled imperatively,
  // so put the draft back when it remounts; otherwise cycling past those tabs would blank it.
  useLayoutEffect(() => {
    if (!showComposer) return;
    const el = richInputRef.current;
    if (!el || serializeRichInput(el) === inputText) return;
    el.innerHTML = buildRichHtml(inputText);
  }, [showComposer]); // eslint-disable-line react-hooks/exhaustive-deps -- only on remount

  const normalFeedRows = useMemo(() =>
              renderedMessages.map(msg => {
                const displayName = isOnPmTab && msg.userId && msg.userId === (user?.id ?? '')
                  ? 'You'
                  : resolveUsername(msg);
                const md = msg.metadata;
                // STATIC broadcast messages (wiki share) render as
                // INLINE content via the normal message path below — so the channel
                // tag + name match every other message. (Ephemeral/sender-only
                // responses use the boxed ChatEmbedCard instead.)
                let inlineContent: React.ReactNode = null;
                // ── Discord scheduled-event projection ────────────────────
                // Native Interested state lives on Discord. This projection is
                // intentionally informational: the only action opens Discord's
                // own event page, where Discord owns attendance changes.
                if (md && md.type === 'scheduled_event') {
                  const ev = md as ScheduledEventMetadata;
                  const eventAccent = scheduledEventAccent(ev.status);
                  const start = ev.startUtc ? new Date(ev.startUtc) : null;
                  const end = ev.endUtc ? new Date(ev.endUtc) : null;
                  const validStart = !!start && Number.isFinite(start.getTime());
                  const validEnd = !!end && Number.isFinite(end.getTime());
                  const formatEventTime = (date: Date | null, valid: boolean) => {
                    if (!date || !valid) return 'UTC time unavailable';
                    return date.toLocaleString(undefined, {
                      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
                    });
                  };
                  const when = validStart
                    ? `${formatEventTime(start, true)}${validEnd ? ` – ${formatEventTime(end, true)}` : ''}`
                    : 'UTC time unavailable';
                  const countdown = scheduledEventCountdown(ev.status, ev.startUtc);
                  const eventActionState = scheduledEventActionState(ev.status, ev.discordEventUrl, ev.isViewerInterested);
                  const openDiscord = eventActionState.canOpenDiscord ? () => openUrl(ev.discordEventUrl!) : undefined;
                  const openButton = openDiscord ? (
                    <button
                      type="button"
                      onClick={e => { e.stopPropagation(); openDiscord(); }}
                      style={{
                        minHeight: '22px', padding: '3px 8px', border: `1px solid ${hexAlpha(eventAccent, 0.65)}`,
                        background: hexAlpha(eventAccent, 0.14), color: eventAccent, cursor: 'pointer',
                        fontFamily: theme.fontFamily, fontSize: `${Math.max(9, fontSize - 2)}px`,
                        fontWeight: 700, letterSpacing: '0.04em', whiteSpace: 'nowrap',
                      }}
                    >OPEN DISCORD EVENT ↗</button>
                  ) : null;
                  const viewerStateLabel = eventActionState.viewerLabel === 'YOU ARE INTERESTED'
                    ? <span style={{ color: eventAccent, fontSize: `${Math.max(8, fontSize - 2)}px`, letterSpacing: '0.04em', whiteSpace: 'nowrap' }}>YOU ARE INTERESTED</span>
                    : eventActionState.viewerLabel === 'NOT INTERESTED'
                      ? <span style={{ color: hexAlpha(dimText, 0.85), fontSize: `${Math.max(8, fontSize - 2)}px`, letterSpacing: '0.04em', whiteSpace: 'nowrap' }}>NOT INTERESTED</span>
                    : eventActionState.viewerLabel === 'UNLINKED'
                      ? <span style={{ color: hexAlpha(dimText, 0.85), fontSize: `${Math.max(8, fontSize - 2)}px`, letterSpacing: '0.04em', whiteSpace: 'nowrap' }}>UNLINKED</span>
                      : null;
                  const eventActions = viewerStateLabel || openButton ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                      {viewerStateLabel}
                      {openButton}
                    </span>
                  ) : null;

                  if (isMainFeedView) {
                    inlineContent = (
                      <ChatInlineEmbed
                        accent={eventAccent}
                        icon="◈"
                        title={ev.name}
                        badge={`EVENT · ${ev.status.toUpperCase()}`}
                        meta={{ label: `${ev.interestedCount} interested` }}
                        action={eventActions}
                        fontSize={fontSize}
                        dimText={dimText}
                      >{ev.status === 'Upcoming' ? `starts ${when}` : ev.status}</ChatInlineEmbed>
                    );
                  } else {
                    const eventFields: { label: string; value: string }[] = [
                      { label: 'WHEN', value: when },
                      ...(ev.location ? [{ label: 'WHERE', value: ev.location }] : []),
                      { label: 'INTERESTED', value: String(Math.max(0, ev.interestedCount)) },
                      ...(countdown ? [{ label: 'STARTS IN', value: countdown }] : []),
                    ];
                    return (
                      <div key={msg.id} style={{ padding: '2px 8px' }}>
                        <ChatEmbedCard
                          accent={eventAccent}
                          icon="◈"
                          tag={`EVENT · ${ev.status.toUpperCase()}`}
                          title={ev.name}
                          titleGlow={glowEnabled && ev.status === 'Live'}
                          inlineMeta={<span style={{ color: hexAlpha(eventAccent, 0.78), fontSize: `${Math.max(8, fontSize - 2)}px` }}>ID {ev.eventCode}</span>}
                          actions={eventActions}
                          fields={eventFields}
                          footer={ev.descriptionSummary ? (
                            <span style={{ color: hexAlpha(dimText, 0.9), fontSize: `${Math.max(9, fontSize - 2)}px`, lineHeight: 1.3 }}>
                              {ev.descriptionSummary}
                            </span>
                          ) : undefined}
                          hexAlpha={hexAlpha}
                          fontFamily={theme.fontFamily}
                          fontSize={fontSize}
                          dimText={dimText}
                        />
                      </div>
                    );
                  }
                }
                // ── Wiki-share card ──────────────────────────────────────
                if (md && md.type === 'wiki_share') {
                  const ws_md = md as WikiShareMetadata;
                  const wikiName = ws_md.name || 'Wiki Entry';
                  const wikiKind = ws_md.kind || null;
                  const wikiTitle = ws_md.wikiTitle || '';
                  const openArticle = () => {
                    if (!wikiTitle) return;
                    openUrl(wikiArticleUrl(wikiTitle));
                  };
                  // Inline rich link: ◈ Name [KIND] · Fallout Wiki ↗
                  inlineContent = (
                    <ChatInlineEmbed
                      accent={primaryColor}
                      icon="◈"
                      title={wikiName}
                      onTitleClick={wikiTitle ? () => openWikiPanel(wikiTitle, true) : undefined}
                      titleGlow={!!wikiTitle && glowEnabled}
                      badge={wikiKind ? wikiKindLabel(wikiKind) : undefined}
                      meta={{ label: 'Fallout Wiki ↗', onClick: openArticle, title: 'Fallout Wiki (CC-BY-SA)' }}
                      fontSize={fontSize}
                      dimText={dimText}
                    />
                  );
                }
                // ── Card-share inline link ───────────────────────────────
                if (md && md.type === 'card_share') {
                  const cs = md as CardShareMetadata;
                  inlineContent = (
                    <ChatInlineEmbed
                      accent={cs.accent}
                      icon={cs.icon}
                      title={cs.label}
                      onTitleClick={() => openSharedCard(cs.command, msg.channelId)}
                      titleGlow={glowEnabled}
                      meta={cs.sourceUrl ? {
                        label: `${cs.sourceName} ↗`,
                        onClick: () => openUrl(cs.sourceUrl!),
                      } : undefined}
                      fontSize={fontSize}
                      dimText={dimText}
                    />
                  );
                }
                // ── Nuke-codes card ──────────────────────────────────────
                if (md && md.type === 'nuke_codes') {
                  const nc = md as NukeCodesMetadata;
                  const nukeAccent = '#FF6B4A';
                  const nukeFields = [
                    { label: 'ALPHA', value: nc.alpha, valueStyle: { fontFamily: '"Courier New", Courier, monospace' } },
                    { label: 'BRAVO', value: nc.bravo, valueStyle: { fontFamily: '"Courier New", Courier, monospace' } },
                    { label: 'CHARLIE', value: nc.charlie, valueStyle: { fontFamily: '"Courier New", Courier, monospace' } },
                    ...(nc.validUntil ? [{ label: 'VALID UNTIL', value: new Date(nc.validUntil).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }] : []),
                  ];
                  return (
                    <div key={msg.id} style={{ padding: '2px 8px' }}>
                      <ChatEmbedCard
                        accent={nukeAccent}
                        icon="☢"
                        tag="NUKE CODES"
                        title="Active Silo Codes"
                        onShareToChat={() => shareCardToChat({ command: '/nukecodes', label: 'Nuke Codes', accent: nukeAccent, icon: '☢' })}
                        shareDisabled={cardShareCooldown}
                        fields={nukeFields}
                        inlineMeta={
                          <span role="button" tabIndex={0} title="Source: NukaCrypt"
                            onClick={() => openUrl('https://nukacrypt.com')}
                            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') openUrl('https://nukacrypt.com'); }}
                            style={{ color: hexAlpha(nukeAccent, 0.85), textDecoration: 'underline', cursor: 'pointer' }}
                          >via NukaCrypt &#8599;</span>
                        }
                        hexAlpha={hexAlpha}
                        fontFamily={theme.fontFamily}
                        fontSize={fontSize}
                        dimText={dimText}
                      />
                    </div>
                  );
                }
                // ── Server-status card ──────────────────────────────────────
                if (md && md.type === 'server_status') {
                  const ss = md as ServerStatusMetadata;
                  const statusLower = ss.status.toLowerCase();
                  const isUp = statusLower.includes('up') || statusLower.includes('ok') || statusLower.includes('online');
                  const ssAccent = isUp ? '#55EFC4' : '#FF6B4A';
                  const ssFields = [
                    { label: 'STATUS', value: ss.status },
                    { label: 'CHECKED', value: new Date(ss.checkedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) },
                  ];
                  return (
                    <div key={msg.id} style={{ padding: '2px 8px' }}>
                      <ChatEmbedCard
                        accent={ssAccent}
                        icon="▣"
                        tag="SERVER STATUS"
                        title="Fallout 76 Servers"
                        onShareToChat={() => shareCardToChat({ command: '/serverstatus', label: 'Server Status', accent: ssAccent, icon: '▣' })}
                        shareDisabled={cardShareCooldown}
                        fields={ssFields}
                        inlineMeta={
                          <span role="button" tabIndex={0} title="Source: Bethesda server status"
                            onClick={() => openUrl('https://bethesda.net/en/status')}
                            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') openUrl('https://bethesda.net/en/status'); }}
                            style={{ color: hexAlpha(ssAccent, 0.85), textDecoration: 'underline', cursor: 'pointer' }}
                          >via Bethesda &#8599;</span>
                        }
                        hexAlpha={hexAlpha}
                        fontFamily={theme.fontFamily}
                        fontSize={fontSize}
                        dimText={dimText}
                      />
                    </div>
                  );
                }
                // ── CAMP item card ──────────────────────────────────────────
                if (md && md.type === 'camp_item') {
                  const ci = md as CampItemMetadata;
                  const campAccent = '#B57BFF';
                  const campFields: { label: string; value: string }[] = [
                    { label: 'CATEGORY', value: ci.category },
                    { label: 'SUB-CATEGORY', value: ci.subCategory },
                    { label: 'BUDGET', value: ci.budgetCost != null ? String(ci.budgetCost) : '—' },
                    { label: 'PLAN', value: ci.plan ?? 'No plan required' },
                    { label: 'SOURCE', value: ci.sourceLabel ?? '—' },
                    ...(ci.atomPrice != null ? [{ label: 'ATOMS', value: `${ci.atomPrice} · last known` }] : []),
                    ...(ci.atomBundle != null ? [{ label: 'BUNDLE', value: ci.atomBundle }] : []),
                  ];
                  const campImgNode = ci.imageUrl ? (
                    <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '6px' }}>
                      <img
                        src={resolveMediaUrl(ci.imageUrl)}
                        alt={ci.name}
                        title="Click to zoom"
                        style={{ display: 'block', maxWidth: '100%', maxHeight: '80px', objectFit: 'contain', background: 'transparent', cursor: 'zoom-in' }}
                        onClick={() => setChatLightboxSrc(resolveMediaUrl(ci.imageUrl!))}
                        // #313: the image loads async and grows the card AFTER the
                        // append already scrolled — re-pin if the user is still at
                        // the bottom so the (now taller) card lands fully in view.
                        onLoad={() => { if (stickToBottomRef.current) scrollToBottom(); }}
                        onError={e => { (e.currentTarget as HTMLImageElement).parentElement!.style.display = 'none'; }}
                      />
                    </div>
                  ) : null;
                  return (
                    <div key={msg.id} style={{ padding: '2px 8px' }}>
                      <ChatEmbedCard
                        accent={campAccent}
                        icon="⚒"
                        tag="CAMP ITEM"
                        title={ci.name}
                        onShareToChat={() => shareCardToChat({ command: `/camp ${ci.name}`, label: ci.name, accent: campAccent, icon: '⚒' })}
                        shareDisabled={cardShareCooldown}
                        fields={campFields}
                        footer={campImgNode ?? undefined}
                        inlineMeta={
                          <span role="button" tabIndex={0} title={`Source: ${ci.source}`}
                            onClick={() => openUrl(ci.sourceUrl)}
                            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') openUrl(ci.sourceUrl); }}
                            style={{ color: hexAlpha(campAccent, 0.85), textDecoration: 'underline', cursor: 'pointer' }}
                          >via 76 CAMP Database &#8599;</span>
                        }
                        hexAlpha={hexAlpha}
                        fontFamily={theme.fontFamily}
                        fontSize={fontSize}
                        dimText={dimText}
                      />
                    </div>
                  );
                }
                // ── Minerva card ─────────────────────────────────────────────
                if (md && md.type === 'minerva') {
                  const mv = md as unknown as MinervaMetadata;
                  const mvAccent = '#F1C40F';
                  const minervaSourceUrl = mv.sourceUrl || MINERVA_SOURCE_URL;
                  const minervaSourceName = mv.sourceName || 'Fallout Builds';
                  return (
                    <div key={msg.id} style={{ padding: '2px 8px' }}>
                      <MinervaCard
                        sale={mv}
                        sourceName={minervaSourceName}
                        onOpenSource={() => openUrl(minervaSourceUrl)}
                        onShareToChat={() => shareCardToChat({ command: '/minerva', label: "Minerva's Big Sale", accent: mvAccent, icon: '⛟' })}
                        shareDisabled={cardShareCooldown}
                        hexAlpha={hexAlpha}
                        fontFamily={theme.fontFamily}
                        fontSize={fontSize}
                        dimText={dimText}
                      />
                    </div>
                  );
                }
                // ── Giveaway helpers (shared by announcement + list cards) ────
                const sendGiveawayCmd = (verb: string, shortId: string) =>
                  sendOrQueueChat({ type: 'chat:send', payload: { content: `/giveaway ${verb} ${shortId}`, channelId: activeSubId, clientCreatedAt: new Date().toISOString() } });
                const giveawayBtnStyle = (color: string): React.CSSProperties => ({
                  padding: '2px 10px', background: hexAlpha(color, 0.18), color, borderRadius: '4px',
                  cursor: 'pointer', fontSize: `${fontSize - 1}px`, fontFamily: theme.fontFamily,
                  border: 'none', flexShrink: 0,
                });

                // ── Giveaway announcement card ──────────────────────────────
                if (md && md.type === 'giveaway') {
                  const gv = md as GiveawayMetadata;
                  const liveState = giveawayLiveStateRef.current.get(gv.giveawayId);
                  const liveEntryCount = liveState?.entryCount ?? gv.entryCount;
                  const liveStatus = liveState?.status ?? 'active';
                  const isActive = liveStatus === 'active';
                  const gvAccent = primaryColor;
                  const secsLeft = Math.max(0, Math.floor((new Date(gv.endsAt).getTime() - Date.now()) / 1000));
                  const timeLeftStr = isActive
                    ? (secsLeft >= 60 ? `${Math.ceil(secsLeft / 60)}m left` : `${secsLeft}s left`)
                    : liveStatus === 'cancelled' ? 'Cancelled' : 'Ended';
                  const isOwnGiveaway = !!(myUserIdRef.current && gv.createdByUserId && myUserIdRef.current === gv.createdByUserId);
                  const gvFields: { label: string; value: string }[] = [
                    { label: 'PRIZE', value: gv.itemName },
                    { label: 'STARTED BY', value: gv.creatorName },
                    { label: 'ENTRIES', value: String(liveEntryCount) },
                    { label: 'TIME', value: timeLeftStr },
                    { label: 'ID', value: gv.shortId },
                  ];
                  return (
                    <div key={msg.id} style={{ padding: '2px 8px' }}>
                      <ChatEmbedCard
                        accent={gvAccent}
                        icon="🎁"
                        tag="GIVEAWAY"
                        title={gv.itemName}
                        fields={gvFields}
                        hexAlpha={hexAlpha}
                        fontFamily={theme.fontFamily}
                        fontSize={fontSize}
                        dimText={dimText}
                        footer={isActive ? (
                          <div style={{ display: 'flex', gap: '6px', marginTop: '4px', justifyContent: isOwnGiveaway ? 'center' : 'flex-start' }}>
                            {isOwnGiveaway ? (
                              <span role="button" tabIndex={0}
                                style={giveawayBtnStyle('#FF6B4A')}
                                onClick={() => sendGiveawayCmd('stop', gv.shortId)}
                                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') sendGiveawayCmd('stop', gv.shortId); }}
                              >Cancel</span>
                            ) : (<>
                              <span role="button" tabIndex={0}
                                style={giveawayBtnStyle(gvAccent)}
                                onClick={() => sendGiveawayCmd('join', gv.shortId)}
                                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') sendGiveawayCmd('join', gv.shortId); }}
                              >Join</span>
                              <span role="button" tabIndex={0}
                                style={giveawayBtnStyle('#FF6B4A')}
                                onClick={() => sendGiveawayCmd('leave', gv.shortId)}
                                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') sendGiveawayCmd('leave', gv.shortId); }}
                              >Leave</span>
                            </>)}
                          </div>
                        ) : undefined}
                      />
                    </div>
                  );
                }
                // ── Giveaway winner/cancelled card ──────────────────────────
                if (md && md.type === 'giveaway_winner') {
                  const gw = md as GiveawayWinnerMetadata;
                  const gwAccent = gw.cancelled ? '#888' : gw.winnerName ? '#55EFC4' : '#888';
                  const gwTitle = gw.cancelled
                    ? `Cancelled: ${gw.itemName}`
                    : gw.winnerName
                      ? `Winner: ${gw.winnerName}`
                      : `No entries — ${gw.itemName}`;
                  const gwFields: { label: string; value: string }[] = [
                    { label: 'PRIZE', value: gw.itemName },
                    { label: 'ENTRIES', value: String(gw.entryCount) },
                    { label: 'ID', value: gw.shortId },
                  ];
                  return (
                    <div key={msg.id} style={{ padding: '2px 8px' }}>
                      <ChatEmbedCard
                        accent={gwAccent}
                        icon={gw.cancelled ? '❌' : gw.winnerName ? '🎉' : '🎁'}
                        tag={gw.cancelled ? 'GIVEAWAY CANCELLED' : 'GIVEAWAY WINNER'}
                        title={gwTitle}
                        fields={gwFields}
                        hexAlpha={hexAlpha}
                        fontFamily={theme.fontFamily}
                        fontSize={fontSize}
                        dimText={dimText}
                      />
                    </div>
                  );
                }
                // ── Giveaway list (active) card ─────────────────────────────
                if (md && md.type === 'giveaway_list') {
                  const gl = md as GiveawayListMetadata;
                  const glAccent = primaryColor;
                  if (gl.giveaways.length === 0) {
                    return (
                      <div key={msg.id} style={{ padding: '2px 8px' }}>
                        <ChatEmbedCard accent={glAccent} icon="🎁" tag="ACTIVE GIVEAWAYS" title="No active giveaways right now"
                          fields={[]} hexAlpha={hexAlpha} fontFamily={theme.fontFamily} fontSize={fontSize} dimText={dimText} />
                      </div>
                    );
                  }
                  const glFields = gl.giveaways.map(g => {
                    const liveState = giveawayLiveStateRef.current.get(g.giveawayId);
                    const entryCount = liveState?.entryCount ?? g.entryCount;
                    const secsLeft = Math.max(0, Math.floor((new Date(g.endsAt).getTime() - Date.now()) / 1000));
                    const timeLeft = secsLeft >= 60 ? `${Math.ceil(secsLeft / 60)}m left` : `${secsLeft}s left`;
                    const isOwnList = !!(myUserIdRef.current && g.createdByUserId && myUserIdRef.current === g.createdByUserId);
                    // Use shared giveawayBtnStyle but slightly smaller for the compact list row.
                    const rowBtnStyle = (color: string): React.CSSProperties => ({
                      ...giveawayBtnStyle(color),
                      padding: '1px 7px',
                      fontSize: `${Math.max(8, fontSize - 2)}px`,
                    });
                    return {
                      label: `[${g.shortId}] ${g.itemName}`,
                      value: (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', justifyContent: 'flex-end', width: '100%' }}>
                          <span style={{ color: dimText, fontSize: `${Math.max(8, fontSize - 2)}px`, marginRight: '4px' }}>
                            {entryCount} · {timeLeft} · {g.creatorName}
                          </span>
                          {isOwnList ? (
                            <button style={rowBtnStyle('#FF6B4A')} onClick={() => sendGiveawayCmd('stop', g.shortId)}>
                              Cancel
                            </button>
                          ) : (<>
                            <button style={rowBtnStyle(glAccent)} onClick={() => sendGiveawayCmd('join', g.shortId)}>
                              Join
                            </button>
                            <button style={rowBtnStyle('#FF6B4A')} onClick={() => sendGiveawayCmd('leave', g.shortId)}>
                              Leave
                            </button>
                          </>)}
                        </span>
                      ) as React.ReactNode,
                      valueStyle: { overflow: 'visible' } as React.CSSProperties,
                    };
                  });
                  return (
                    <div key={msg.id} style={{ padding: '2px 8px' }}>
                      <ChatEmbedCard accent={glAccent} icon="🎁" tag="ACTIVE GIVEAWAYS"
                        title={`${gl.giveaways.length} active`}
                        fields={glFields} hexAlpha={hexAlpha} fontFamily={theme.fontFamily} fontSize={fontSize} dimText={dimText} singleColumn />
                    </div>
                  );
                }
                // ── Giveaway history card ───────────────────────────────────
                if (md && md.type === 'giveaway_history') {
                  const gh = md as GiveawayHistoryMetadata;
                  const ghAccent = hexAlpha(primaryColor, 0.6);
                  if (gh.giveaways.length === 0) {
                    return (
                      <div key={msg.id} style={{ padding: '2px 8px' }}>
                        <ChatEmbedCard accent={ghAccent} icon="📋" tag="GIVEAWAY HISTORY" title="No completed giveaways yet"
                          fields={[]} hexAlpha={hexAlpha} fontFamily={theme.fontFamily} fontSize={fontSize} dimText={dimText} />
                      </div>
                    );
                  }
                  const ghFields = gh.giveaways.map(g => {
                    const icon = g.status === 'cancelled' ? '❌' : g.winnerName ? '🎉' : '🎁';
                    const result = g.winnerName ? `Winner: ${g.winnerName}` : (g.status === 'cancelled' ? 'Cancelled' : 'No entries');
                    return { label: `${icon} ${g.shortId}`, value: `${g.itemName} · ${result} · ${g.entryCount} entries · by ${g.creatorName}` };
                  });
                  return (
                    <div key={msg.id} style={{ padding: '2px 8px' }}>
                      <ChatEmbedCard accent={ghAccent} icon="📋" tag="GIVEAWAY HISTORY"
                        title={`Last ${gh.giveaways.length} giveaway${gh.giveaways.length === 1 ? '' : 's'}`}
                        fields={ghFields} hexAlpha={hexAlpha} fontFamily={theme.fontFamily} fontSize={fontSize} dimText={dimText} singleColumn />
                    </div>
                  );
                }
                // Parity with desktop overlay: Discord-relayed → purple [Discord];
                // server → amber [Server]; guild → [GuildName]; otherwise channel
                // name (Trading → "Trade"). System (bot) messages get no tag.
                const tag = channelTag(msg, flattenedChannels, knownGuildList, inactiveTab, activeSubId);
                const tagName = msg.channelId.startsWith('server:') ? serverRoomLabel(moderationEnabled, msg.channelId, bridgeState.status === 'ready' ? bridgeState.channelId : null, msg.serverDisplayId) : tag.label;
                const tagColor = tag.color;
                const contentColor = (() => {
                  const rc = msg.responseColor;
                  if (!rc) return textRgba;
                  if (rc === 'channel') return hexAlpha(tagColor, textAlpha);
                  if (rc === 'user') return hexAlpha(primaryColor, textAlpha);
                  return hexAlpha(rc, textAlpha);
                })();
                const mentionsMe = msgMentionsMe(msg);
                const channelTagEl = tagName && (() => {
                  // ALL feed tags are clickable: click a tag to jump to that
                  // guild chat (your own guild only) or channel. NO special
                  // "clickable" styling (no dotted underline/box) — just a pointer cursor.
                  const isGuildMsg = msg.source === 'guild';
                  const target = isPublicMode ? null
                    : isGuildMsg ? (myGuild && msg.channelId === myGuild.id ? msg.channelId : null)
                    : (msg.channelId && msg.channelId !== 'system' && !msg.channelId.startsWith('server:') ? msg.channelId : null);
                  const clickable = isMainFeedView && !!target;
                  return (
                    <span
                      style={{
                        display: 'inline-flex', alignItems: 'center', height: '1em', lineHeight: 1,
                        color: hexAlpha(tagColor, textAlpha), marginRight: `${scaleGap(4)}px`, fontWeight: 'normal',
                        borderRadius: '2px', padding: '0 1px',
                        // Base glow (scaled by text opacity) so the tag is as bright
                        // as the other text; the hover brightens it further.
                        textShadow: glowEnabled ? `0 0 3px ${hexAlpha(tagColor, 0.5 * textAlpha)}, ${textOutline}` : undefined,
                        transition: 'background 120ms ease, text-shadow 120ms ease',
                        ...(clickable ? { cursor: 'pointer' } : {}),
                      }}
                      title={clickable ? `Go to ${tagName}` : undefined}
                      onContextMenu={moderationEnabled && msg.channelId.startsWith('server:') ? e => {
                        e.preventDefault(); e.stopPropagation();
                        setServerMuteMenu({ channelId: msg.channelId, label: tagName, x: e.clientX, y: e.clientY });
                      } : undefined}
                      // Hover affordance (parity with the .username-chip hover): a
                      // tinted background + glow in the tag's OWN color so it reads
                      // as clickable without losing the channel/guild color.
                      onMouseEnter={clickable ? (e) => {
                        e.currentTarget.style.background = hexAlpha(tagColor, 0.16);
                        e.currentTarget.style.textShadow = `0 0 6px ${hexAlpha(tagColor, 0.55)}`;
                      } : undefined}
                      onMouseLeave={clickable ? (e) => {
                        e.currentTarget.style.background = 'transparent';
                        e.currentTarget.style.textShadow = glowEnabled ? `0 0 3px ${hexAlpha(tagColor, 0.5 * textAlpha)}, ${textOutline}` : textOutline;
                      } : undefined}
                      onClick={clickable ? (e) => {
                        e.stopPropagation();
                        if (isGuildMsg) { openGuildChat(); }
                        else { setActiveSubId(target!); }
                      } : undefined}
                    >
                      [{tagName}]
                    </span>
                  );
                })();
                const timestampEl = settings.showTimestamps && (() => {
                  // Optional per-message timestamp, rendered in the viewer's
                  // LOCAL time (right of the channel tag, before the name).
                  const ts = formatMessageTimestamp(msg.timestamp, settings.timestampFormat);
                  if (!ts) return null;
                  return (
                    <span style={{
                      color: hexAlpha(theme.textColor, 0.45 * textAlpha),
                      marginRight: `${scaleGap(4)}px`,
                      // A touch smaller than the message text; `em` keeps it
                      // proportional as the user changes the chat font size.
                      fontSize: '0.82em',
                      fontWeight: 'normal',
                      fontVariantNumeric: 'tabular-nums',
                      textShadow: glowEnabled ? textOutline : undefined,
                    }}>
                      {ts}
                    </span>
                  );
                })();
                return (
                  <div key={msg.id}
                    data-mention-msg={mentionsMe ? '1' : undefined}
                    data-msg-id={msg.id}
                    onMouseEnter={() => setHoveredMsg(msg.id)}
                    onMouseLeave={() => setHoveredMsg(null)}
                    onContextMenu={e => { e.preventDefault(); setCtxMenu({ x: e.clientX, y: e.clientY, msg }); }}
                    style={{
                      fontSize: `${fontSize}px`, lineHeight: `${lineH}px`,
                      wordBreak: 'break-word', padding: '1px 8px',
                      display: 'flex', alignItems: 'center', gap: `${scaleGap(4)}px`,
                      background: mentionsMe
                        ? hexAlpha(primaryColor, 0.07)
                        : (hoveredMsg === msg.id && isMod ? hexAlpha(primaryColor, 0.04) : 'transparent'),
                      borderLeft: mentionsMe ? `2px solid ${primaryColor}` : '2px solid transparent',
                  }}
                  >
                    <span
                      data-fcm-message-line="true"
                      style={{ display: 'block', minWidth: 0, lineHeight: 'inherit', wordBreak: 'break-word' }}
                    >
                      <span className="fcm-message-prefix">
                        {channelTagEl}
                        {timestampEl}
                        {(() => {
                        // `fcm-no-name-motion` collapses every animated effect to its
                        // static sibling (see nameEffects.css). Applied per-name rather
                        // than on a shared ancestor because the feed rows are the only
                        // element this component reliably owns on all three surfaces.
                        const motionOff = settings.disableNameMotion ? ' fcm-no-name-motion' : '';
                        const fx = nameCosmeticProps(msg, { primaryText, primaryColor, textAlpha, textOutline, glowEnabled, chromeBgAlpha }, displayName);
                        fx.className = fx.className ? fx.className + motionOff : fx.className;
                        // Render order: [GUILD] chip, supporter [tag], star, name.
                        const guildEl = <GuildChip tag={msg.guildTag} color={msg.guildColor} fallbackColor={primaryText} />;
                        const tagEl = msg.tag ? <span className="fcm-name-tag" style={{ color: msg.nameColor || primaryText }}>[{msg.tag}]</span> : null;
                        const badge = supporterBadge(msg.badges);
                        // The icon is intentionally before the name. Its CSS uses the
                        // same 4px trailing space as a custom tag, never a text pill.
                        const badgeEl = badge
                          ? <span className={`fcm-name-badge fcm-name-badge--${badge.tier}`} role="img" title={badge.label} aria-label={badge.label} data-fcm-supporter-star="true"
                              style={{ color: supporterStarColor(msg.badges, msg.starColor) ?? undefined }}>{SUPPORTER_STAR_GLYPH}</span>
                          : null;
                        const nameLabel = fx.className.includes('fcm-name-fx--shimmer')
                          ? <>{Array.from(displayName).map((character, index) => (
                              <span key={`${index}-${character}`} className="fcm-shimmer-letter"
                                style={{ ['--fcm-shimmer-index' as string]: index } as React.CSSProperties}>{character}</span>
                            ))}:{' '}</>
                          : <>{displayName}:{' '}</>;
                        // Tag and badge render BEFORE the name, which keeps the name
                        // element's text content exactly `${displayName}: ` as it has
                        // always been. The shimmer glyph spans are presentation-only
                        // and preserve that same text content for mentions and tests.
                        const nameEl = msg.userId && msg.userId !== 'system' ? (
                          isPublicMode ? (
                            <Link to={`/profile/${msg.userId}`} className={`username-chip ${fx.className}`} style={fx.style} data-fcm-name={fx.dataName}>
                              {nameLabel}
                            </Link>
                          ) : (
                            <span role="button" tabIndex={0} className={`username-chip username-chip--mention ${fx.className}`}
                              style={{ ...fx.style, cursor: 'pointer' }} data-fcm-name={fx.dataName}
                              onClick={() => insertMentionFromClick(displayName)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') insertMentionFromClick(displayName); }}>
                              {nameLabel}
                            </span>
                          )
                        ) : (
                          <span style={fx.style} className={fx.className} data-fcm-name={fx.dataName}>
                            {nameLabel}
                          </span>
                        );
                        // Keep the star and username in one middle-aligned identity
                        // run. The message body remains a sibling, so long names can
                        // still break at the identity boundary.
                          return <>
                            {guildEl}
                            {tagEl}
                            <span className="fcm-name-identity">{badgeEl}{nameEl}</span>
                          </>;
                        })()}
                      </span>
                      <span data-fcm-message-body="true" style={{
                        display: 'inline',
                        // The username is inside an inline-flex identity run, so its
                        // trailing text whitespace can collapse at this boundary.
                        // Keep the separator explicit on the body instead.
                        marginLeft: '0.25em',
                        color: contentColor,
                        fontWeight: 600,
                        lineHeight: 'inherit',
                        verticalAlign: 'middle',
                        textShadow: glowEnabled ? `0 0 2px ${hexAlpha(primaryColor, 0.3 * textAlpha)}, ${textOutline}` : textOutline,
                      }}>
                        {inlineContent ?? renderContent(msg.content, inGuildChat, msg.metadata)}
                        {msg.editedAt && <span style={{ color: hexAlpha(dimText, 0.8), fontSize: '0.82em', fontWeight: 'normal', marginLeft: '4px' }} title="Edited">(edited)</span>}
                      </span>
                    </span>
                  </div>
                );
              })
  , [renderedMessages, moderationEnabled, bridgeState, resolveUsername, renderContent, scaleGap, msgMentionsMe, shareCardToChat, flattenedChannels, knownGuildList, myGuild, inGuildChat, openGuildChat, inactiveTab, isMainFeedView, isPublicMode, activeMainId, activeSubId, hoveredMsg, isMod, primaryColor, primaryText, textAlpha, textRgba, glowEnabled, textOutline, theme, fontSize, lineH, settings, cardShareCooldown, dimText]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'row', alignItems: 'stretch' }}>
      <style style={{ display: 'none' }}>{`
        @keyframes fcm-tip-in { from { opacity: 0; transform: translate(-50%, -2px); } to { opacity: 1; transform: translate(-50%, 0); } }
        @keyframes fcm-unread-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .35; } }
        .fcm-channel-unread { animation: fcm-unread-pulse 1.6s ease-in-out infinite; }
        @media (prefers-reduced-motion: reduce) { .fcm-channel-unread { animation: none; } }
        .fcm-scrollbar::-webkit-scrollbar { width: 4px; }
        .fcm-scrollbar::-webkit-scrollbar-track { background: transparent; }
        .fcm-scrollbar::-webkit-scrollbar-thumb { background: ${hexAlpha(primaryColor, 0.25)}; }
        .fcm-rich-input::-webkit-scrollbar { width: 4px; }
        .fcm-rich-input::-webkit-scrollbar-track { background: transparent; }
        .fcm-rich-input::-webkit-scrollbar-thumb { background: ${hexAlpha(primaryColor, 0.25)}; }
        /* Rich input placeholder is now a sibling span controlled by React
           (inputText === '') so it never depends on :empty / :has DOM heuristics
           that break when Chromium/Electron inserts stray <div>/<br> nodes
           during multi-line wrapping. No CSS rule needed here. */
      `}</style>

      {/* ── Overlay container ── */}
      <div style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        // Chat-area background fill. Its alpha is driven by Background Opacity
        // (--fcm-chrome-bg-alpha → chromeBgAlpha → bgRgba), so 0 = transparent
        // (game shows through), 1 = opaque — same control as the main/sub tab
        // and input backgrounds.
        background: bgRgba,
        border: `1px solid ${borderRgba}`,
        fontFamily: theme.fontFamily,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        position: 'relative',
        // Game-style soft black halo behind ALL text in the overlay. text-shadow
        // inherits to every descendant text node, so tags, input, char-count,
        // footer hints, version, etc. all get the "pop" without per-element edits.
        // Elements that set their own textShadow (tabs, usernames, message body)
        // override this; ones left undefined inherit it. SVG icons don't honor
        // text-shadow, so the header buttons add a drop-shadow filter separately.
        textShadow: textOutline,
      }}>

        {/* ── Chat lightbox — absolutely fills this position:relative container ── */}
        {chatLightboxSrc && (
          <ImageLightbox
            src={chatLightboxSrc}
            accentColor={primaryColor}
            onClose={() => setChatLightboxSrc(null)}
          />
        )}

        {/* ── Top row: main channel tabs + status dot + buttons ── */}
        <div ref={tabRowRef} data-fcm-main-tab-row="" style={{
          display: 'flex', alignItems: 'center', flexWrap: 'nowrap', overflow: 'hidden',
          // 8px left inset in the shell so the active main tab's text "F" lands
          // at x=16 (8 row + 8 tab) — the SAME x as the sub-tab "G" below.
          padding: overlayShell ? '0 6px 0 8px' : '0 6px',
          // Trimmed in the shell (28→23) so the bottom-aligned main tab sits near
          // the top with only a thin gap above — cuts the dead black space above
          // the tab bar and lifts the tab + its text up a few px.
          height: overlayShell ? '23px' : '28px',
          background: 'transparent',
          flexShrink: 0, gap: '0',
          position: 'relative',
          // Frameless-window drag handle: grabbing EMPTY header space moves the
          // window; interactive children opt out with no-drag (set below).
          ...(overlayShell ? { WebkitAppRegion: 'drag' } as React.CSSProperties : {}),
        }}>
          {/* Main channel tabs. With the live data model there is a SINGLE main
              channel ("Fallout 76"), so this single active tab IS the title — no
              separate title element is added (that would duplicate it). The 4
              sub-channels (General/Trading/Events/Raids) render in the row below. */}
          {mainChannels.map(ch => renderMainTab(ch))}

          {/* Synthetic Guild main tab — always shown (only a 404 from a backend
              that predates guilds hides it). In public (logged-out) mode it only shows the
              read-only guild directory. */}
          {guildsAvailable !== false && (
            <GuildErrorBoundary fallback={null}>{renderGuildMainTab()}</GuildErrorBoundary>
          )}
          {!isPublicMode && renderPmMainTab()}

          {/* Push buttons to the right */}
          <div style={{ flex: 1 }} />

          {/* Copy flash indicator */}
          {copyFlash && (
            <span style={{
              fontSize: '8px', color: primaryColor, letterSpacing: '1px',
              marginRight: '6px', opacity: 0.9, flexShrink: 0,
            }}>✓ COPIED</span>
          )}

          {/* Offline outbox pending indicator — shown only when disconnected with queued messages */}
          {!connected && !isPublicMode && outboxCount > 0 && (
            <span style={{
              fontSize: '8px', color: '#FFB000', letterSpacing: '1px',
              marginRight: '4px', opacity: 0.9, flexShrink: 0,
            }}>{outboxCount} queued</span>
          )}

          {overlayShell && <OverlayHeaderControls key={`${user?.id ?? ''}/${bridgeState.status === 'ready' ? bridgeState.bindingId : ''}`}
            connected={connected} socket={wsRef.current} scope={user?.id ?? ''}
            bindingId={bridgeState.status === 'ready' ? bridgeState.bindingId : null}
            alwaysOnline={settings.alwaysShowOnlineStats === true} alwaysServer={settings.alwaysShowServerStats === true}
            color={primaryColor} background={hexToRgba(theme.backgroundColor, 1)} onRefresh={overlayShell.onRefresh}
            onSettings={() => overlayShell.onSettings?.()} onMinimize={overlayShell.onMinimize} />}
          {/* Website retains its existing status dot and settings controls. */}
          {!overlayShell && <span style={{
            width: '5px', height: '5px', borderRadius: '50%', marginRight: '4px',
            background: connected ? primaryColor : '#FFB000',
            boxShadow: connected ? `0 0 4px ${primaryColor}` : '0 0 4px #FFB000',
            flexShrink: 0,
          }} />}

          {/* Settings / minimize / close. The refresh/minimize/close icons only
              appear in the Electron desktop shell (overlayShell); the website
              shows just the settings cog as before. */}
          {([
            ...(!overlayShell ? [{ key: 'cog' as const, title: 'Settings', onClick: () => setSettingsOpen(s => !s) }] : []),
            ...(overlayShell?.onClose ? [{ key: 'close' as const, title: 'Close', onClick: () => overlayShell.onClose!() }] : []),
          ]).map(b => (
            <span key={b.key}
              onMouseEnter={() => {
                if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
                hoverTimerRef.current = window.setTimeout(() => setHoveredBtn(b.key), 800);
              }}
              onMouseLeave={() => {
                if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
                setHoveredBtn(null);
              }}
              onClick={b.onClick} style={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              width: '16px', height: '16px', marginLeft: '2px',
              cursor: 'pointer',
              color: b.key === 'close' && hoveredBtn === 'close' ? '#FF6644' : hexAlpha(primaryColor, textAlpha),
              userSelect: 'none',
              position: 'relative', flexShrink: 0,
              // SVG icons ignore text-shadow, so give them a lighter dark backing
              // via drop-shadow filters. Kept softer than the text halo — the small
              // icons looked over-darkened with the full stack.
              filter: `drop-shadow(0 0 1px rgba(0,0,0,${textOutlineA})) drop-shadow(0 1px 1px rgba(0,0,0,${textOutlineB}))`,
              // Header buttons fire their action, not a window drag.
              ...(overlayShell ? { WebkitAppRegion: 'no-drag' } as React.CSSProperties : {}),
            }}>
              {hoveredBtn === b.key && (
                <span style={{
                  position: 'absolute', top: '18px', left: '50%', transform: 'translateX(-50%)',
                  padding: '2px 6px', background: bgRgba,
                  border: `1px solid ${hexAlpha(primaryColor, 0.5)}`, color: primaryColor,
                  fontSize: '8px', letterSpacing: '1px', whiteSpace: 'nowrap',
                  animation: 'fcm-tip-in 0.3s ease-out', pointerEvents: 'none', zIndex: 10,
                }}>{b.title.toUpperCase()}</span>
              )}
              {b.key === 'cog' && (
                <svg width="12" height="12" viewBox="-8 -8 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
                  <circle cx="0" cy="0" r="4.2" />
                  <circle cx="0" cy="0" r="1.3" fill="currentColor" stroke="none" />
                  {[0,60,120,180,240,300].map(d => {
                    const a = d * Math.PI / 180;
                    const r1 = 4.2, r2 = 6.4;
                    return <line key={d} x1={Math.cos(a)*r1} y1={Math.sin(a)*r1} x2={Math.cos(a)*r2} y2={Math.sin(a)*r2} />;
                  })}
                </svg>
              )}
              {b.key === 'close' && (
                <svg width="12" height="12" viewBox="-8 -8 16 16" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
                  <line x1="-4.5" y1="-4.5" x2="4.5" y2="4.5" />
                  <line x1="4.5" y1="-4.5" x2="-4.5" y2="4.5" />
                </svg>
              )}
            </span>
          ))}

          {/* ── Active-tab "cutout" divider (desktop parity, ChatOverlayWindow.cs) ──
              A horizontal line at the BOTTOM of the main-tab row that spans the
              full width EXCEPT under the active main tab — drawn as two segments:
              [0 → activeTab.left] and [activeTab.right → full width]. The active
              tab's open bottom then "sits" on this line. Both shell + website. */}
          {tabCutout && (subChannels.length > 0 || isOnGuildTab || (!!overlayShell && activeMainId === PM_MAIN_ID)) && (
            <>
              <div data-fcm-main-divider="left" style={{
                position: 'absolute', left: 0, bottom: 0, height: '1px',
                width: `${Math.max(0, tabCutout.left)}px`,
                background: hexAlpha(primaryColor, 0.45), pointerEvents: 'none',
              }} />
              <div data-fcm-main-divider="right" style={{
                position: 'absolute', right: 0, bottom: 0, height: '1px',
                left: `${tabCutout.right}px`,
                background: hexAlpha(primaryColor, 0.45), pointerEvents: 'none',
              }} />
            </>
          )}
        </div>

        {/* ── Bottom row: sub-channel tabs OR guild sub-tabs ── */}
        {isOnGuildTab ? (
          /* Guild sub-tab row: CHAT / ROSTER / SETTINGS / DIRECTORY */
          <GuildErrorBoundary fallback={null}>
          <div data-fcm-subtab-row="guild" style={{
            display: 'flex', alignItems: 'center',
            // Match the FO76 sub-tab row: 15px web inset aligns the first label
            // under the main-tab "F". 16px in the shell.
            padding: overlayShell ? '0 6px 0 16px' : '0 6px 0 15px',
            height: '22px',
            boxSizing: 'border-box',
            background: chromeRgba,
            borderBottom: `1px solid ${hexAlpha(primaryColor, 0.45)}`,
            flexShrink: 0,
            overflow: 'hidden',
            ...(overlayShell ? { WebkitAppRegion: 'drag' } as React.CSSProperties : {}),
          }}>
            {guildTabs.map(view => {
              const active = effectiveGuildView === view;
              const unread = view === 'chat' && myGuild ? (unreadMentions[myGuild.id] || 0) : 0;
              const pending = view === 'directory' ? pendingGuildCount
                : view === 'roster' && guildPerms.canReviewApplications ? (guildMe?.pendingApplicationCount ?? 0) : 0;
              return (
                <span
                  key={view}
                  data-fcm-guild-subtab={view}
                  onClick={() => setGuildView(view)}
                  style={{
                    fontSize: overlayShell ? `${Math.max(8, fontSize - 1)}px` : `${fontSize}px`,
                    letterSpacing: tabLetterSpacing,
                    cursor: 'pointer',
                    color: active ? primaryColor : inactiveTab,
                    fontWeight: active ? 'bold' : 'normal',
                    textTransform: 'uppercase' as const,
                    marginRight: `${scaleGap(12)}px`,
                    paddingBottom: '1px',
                    userSelect: 'none',
                    whiteSpace: 'nowrap',
                    display: 'inline-flex', alignItems: 'center', flexShrink: view === 'chat' ? 1 : 0, minWidth: 0,
                    textShadow: active && glowEnabled ? `0 0 6px ${hexAlpha(primaryColor, 0.6 * textAlpha)}, ${textOutline}` : textOutline,
                    ...(overlayShell ? { WebkitAppRegion: 'no-drag' } as React.CSSProperties : {}),
                  }}
                >
                  {unread > 0 && <UnreadBadge n={unread} />}
                  {pending > 0 && <UnreadBadge n={pending} />}
                  {view === 'chat' && myGuild ? (
                    <>
                      <GuildChip tag={myGuild.tag} color={myGuild.color} fallbackColor={primaryColor} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{myGuild.name}</span>
                    </>
                  ) : view === 'chat' ? 'CHAT' : view === 'roster' ? 'ROSTER' : view === 'settings' ? 'SETTINGS' : 'DIRECTORY'}
                </span>
              );
            })}
          </div>
          </GuildErrorBoundary>
        ) : subChannels.length > 0 && (
          <div data-fcm-subtab-row="channels" style={{
            display: 'flex', alignItems: 'center', flexWrap: 'nowrap', overflow: 'hidden',
            ...(overlayShell ? { overflowX: 'auto' as const, scrollbarWidth: 'none' as const } : {}),
            // Sub-row inset mirrors the main-row's left inset + the 1px border,
            // so "G" (General) aligns with "F" (Fallout 76) above.
            // Shell: main-row=15px + border=1px → F at 16 → sub-row=16px.
            // Web:   main-row=14px + border=1px → F at 15 → sub-row=15px.
            // Box left is 1px shy of F (border width), which is within spec.
            padding: overlayShell ? '0 6px 0 16px' : '0 6px 0 15px',
            height: '22px',
            boxSizing: 'border-box',
            background: chromeRgba,
            // Full-width divider line UNDER the sub-tab row (both shell + website).
            // The main-tab row above has its own "cutout" divider; this is the
            // second, full line beneath the sub-tabs. The website divider was too
            // dim (borderRgba) — brighten it to a clearly-visible theme line.
            borderBottom: overlayShell ? `1px solid ${hexAlpha(primaryColor, 0.45)}` : `1px solid ${hexAlpha(primaryColor, 0.45)}`,
            flexShrink: 0,
            // The sub-tab row's empty space is also a window-drag handle.
            ...(overlayShell ? { WebkitAppRegion: 'drag' } as React.CSSProperties : {}),
          }}>
            {/* Collapsed typing indicator (#420). The normal indicator is a sibling
                BELOW the message list, so applyCollapsedHidden() hides it along with
                everything after the sub-tab row. Rendering a compact one INSIDE this
                row means it survives collapse with no change to the collapsed-height
                math — deliberately avoiding headerStripHeight(), which has a history
                of zoom double-apply bugs. Shell-only, opt-out via settings. */}
            {overlayShell && shellCollapsed && settings.showTypingWhenCollapsed && typingVisibleForScope && (
              <span
                data-fcm-collapsed-typing="1"
                title="Someone is typing"
                style={{
                  marginRight: '8px', flexShrink: 0, lineHeight: 1,
                  fontSize: '11px', color: hexAlpha(primaryColor, 0.85),
                  // Not a drag handle — the row itself is, and inheriting that here
                  // would make the indicator swallow drags oddly.
                  ...(overlayShell ? { WebkitAppRegion: 'no-drag' } as React.CSSProperties : {}),
                }}
              >
                ●●●
              </span>
            )}
            {subChannels.filter(sub => !hiddenChannelIds.has(sub.id)).map(sub => {
              const isActive = sub.id === activeSubId;
              const unread = unreadMentions[sub.id] || 0;
              const label = sub.name; // ALL-CAPS applied via textTransform below
              return (
                <span key={sub.id}
                  role={overlayShell ? 'button' : undefined} tabIndex={overlayShell ? 0 : undefined}
                  aria-label={overlayShell ? `${sub.name} channel` : undefined}
                  data-fcm-tab-key={overlayShell ? tabKey(sub.id) : undefined}
                  draggable={false}
                  onPointerDown={e => {
                    suppressTabClick.current = false;
                    if (e.button !== 0 || !preferenceScope || !tabLayout.ready) return;
                    e.preventDefault(); // Preserve composer focus/selection; never start a browser text drag.
                    e.currentTarget.setPointerCapture(e.pointerId);
                    pointerTabDrag.current = { source: tabKey(sub.id), target: tabKey(sub.id), parent: activeMainId, scope: preferenceScope, x: e.clientX, y: e.clientY, active: false };
                  }}
                  onPointerMove={e => {
                    const drag = pointerTabDrag.current;
                    if (!drag || drag.scope !== preferenceScope || drag.parent !== activeMainId) return;
                    if (!drag.active && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
                    drag.active = true; suppressTabClick.current = true;
                    const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-fcm-tab-key]');
                    const key = target?.dataset.fcmTabKey;
                    drag.target = key && subChannels.some(t => tabKey(t.id) === key) ? key : drag.source;
                    if (!tabDrag || tabDrag.target !== drag.target) setTabDrag({ ...drag });
                  }}
                  onPointerUp={e => {
                    const drag = pointerTabDrag.current;
                    pointerTabDrag.current = null; setTabDrag(null);
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
                    if (drag?.active && drag.scope === preferenceScope && drag.parent === activeMainId) tabLayout.update(moveTab(tabLayout.prefs, activeMainId, subChannels, drag.source, drag.target));
                  }}
                  onPointerCancel={() => { pointerTabDrag.current = null; setTabDrag(null); }}
                  onLostPointerCapture={() => { pointerTabDrag.current = null; setTabDrag(null); }}
                  onContextMenu={e => {
                    if (!preferenceScope || !tabLayout.ready) return;
                    e.preventDefault(); e.stopPropagation();
                    setSubtabMenu({ id: sub.id, scope: preferenceScope, x: e.clientX, y: e.clientY });
                  }}
                  onKeyDown={e => {
                    if (!overlayShell) return;
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setActiveSubId(sub.id); }
                    if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
                      e.preventDefault(); const r = e.currentTarget.getBoundingClientRect();
                      if (preferenceScope) setSubtabMenu({ id: sub.id, scope: preferenceScope, x: r.left, y: r.bottom });
                    }
                  }}
                  onClick={() => { if (!suppressTabClick.current) {
                    setActiveSubId(sub.id);
                    setUnreadChannels(prev => { const next = { ...prev }; delete next[sub.id]; return next; });
                  } }} style={{
                  // Sub-tab font is SMALLER than the main-tab title font
                  // (main = fontSize+1, sub = fontSize-1) in the shell.
                  fontSize: overlayShell ? `${Math.max(8, fontSize - 1)}px` : `${fontSize}px`,
                  letterSpacing: tabLetterSpacing,
                  cursor: 'pointer',
                  // Desktop parity: the ACTIVE sub-tab is full-brightness amber
                  // (#C8A840 = primaryColor) bold text — same amber as the active
                  // main tab; inactive sub-tabs are dimmed amber (inactiveTab).
                  color: isActive ? primaryText : inactiveTabText,
                  fontWeight: 'bold',
                  textTransform: 'uppercase' as const,
                  marginRight: `${scaleGap(12)}px`,
                  textShadow: isActive && glowEnabled ? `0 0 6px ${hexAlpha(primaryColor, 0.6 * textAlpha)}, ${textOutline}` : textOutline,
                  // No underline/box on EITHER shell or website — parity with
                  // ChatOverlayWindow.cs, which draws sub-tabs as text only. The
                  // active sub-tab is shown via brighter/bold amber text instead.
                  borderBottom: 'none',
                  paddingBottom: '1px',
                  userSelect: 'none',
                  whiteSpace: 'nowrap', flexShrink: 0,   // sub-tab label never wraps mid-word
                  display: 'inline-flex', alignItems: 'center',
                  boxShadow: tabDrag?.target === tabKey(sub.id) && tabDrag.source !== tabDrag.target
                    ? `${subChannels.findIndex(t => tabKey(t.id) === tabDrag.source) < subChannels.findIndex(t => tabKey(t.id) === tabDrag.target) ? 2 : -2}px 0 ${primaryColor}` : undefined,
                  touchAction: overlayShell ? 'none' : undefined,
                  // Clicking a sub-tab switches channel (not a drag).
                  ...(overlayShell ? { WebkitAppRegion: 'no-drag' } as React.CSSProperties : {}),
                }}>
                  {unread > 0 && <UnreadBadge n={unread} onClick={e => jumpToSubMention(e, sub.id)} />}
                  {overlayShell && settings.showUnreadDots !== false && sub.id !== activeSubId && unreadChannels[sub.id] && !mutedServerRooms.includes(sub.id) && <span
                    className="fcm-channel-unread" role="img" aria-label={`Unread messages in ${sub.name}`}
                    style={{ width: 6, height: 6, borderRadius: '50%', background: primaryColor, marginRight: 3, flexShrink: 0 }} />}
                  {giveawayActive && sub.id === '00000000-0000-0000-0000-000000000003' && (
                    <span title="Giveaway in progress!" style={{
                      fontSize: `${Math.max(7, fontSize - 2)}px`,
                      marginRight: '3px',
                      color: primaryColor,
                      opacity: 0.9,
                      textShadow: glowEnabled ? `0 0 4px ${hexAlpha(primaryColor, 0.7)}` : 'none',
                      lineHeight: 1,
                    }}>★</span>
                  )}
                  {label}
                </span>
              );
            })}
            {overlayShell && tabLayout.ready && <button aria-label="Channel layout settings" title="Channel layout settings" onClick={() => setSubtabSettings(true)} style={{ color: primaryColor, background: 'transparent', border: 0, WebkitAppRegion: 'no-drag', flexShrink: 0 } as React.CSSProperties}>⋯</button>}
          </div>
        )}

        {/* ── Report alerts (mod only) ── */}
        {moderationEnabled && isMainFeedView && moderatorUnavailable && <div role="status" style={{ padding: '2px 8px', color: primaryColor, fontSize: '.8em' }}>
          Server history unavailable. Use Refresh in the header menu to retry.
        </div>}
        {isMod && reportAlerts.length > 0 && (
          <div style={{ padding: '2px 8px', flexShrink: 0 }}>
            {reportAlerts.map((r, i) => (
              <div key={`${r.id}-${i}`} style={{
                padding: '2px 6px', fontSize: '8px', color: '#FF4444',
                border: '1px solid rgba(255,68,68,0.3)', marginBottom: '2px',
              }}>
                REPORT: {r.reason}
              </div>
            ))}
          </div>
        )}

        {/* Wiki lookup fills the feed area; the input box stays below it */}
        {wikiPanelOpen && (
          <WikiPanel
            // Remount on every new search term so the panel's mount-time
            // fetchBestMatch(initialTerm) actually re-runs. Without this, opening
            // /wiki <new term> while the panel is already open kept showing the
            // previously-loaded entry (the "loads the wrong/old article" bug).
            key={wikiPanelTerm}
            theme={theme}
            chromeBgAlpha={chromeBgAlpha}
            primaryColor={primaryColor}
            isPublicMode={isPublicMode}
            onClose={() => setWikiPanelOpen(false)}
            initialTerm={wikiPanelTerm}
            exactTitle={wikiPanelExact}
            onShareToChat={handleWikiShareToChat}
            myGuild={myGuild ? { id: myGuild.id, name: myGuild.name } : null}
          />
        )}

        {/* Guild message of the day, pinned above guild chat. */}
        {inGuildChat && myGuild && !wikiPanelOpen && (
          <GuildMotdBanner guild={myGuild} ui={guildUi} />
        )}

        {/* ── Messages area ── */}
        <div ref={messagesContRef} className="fcm-scrollbar" style={{
          flex: 1,
          display: wikiPanelOpen ? 'none' : undefined,
          // minHeight:0 is REQUIRED so this flex child can shrink below its
          // content height — otherwise it pushes the flexShrink:0 input row off
          // the bottom edge (regression seen with the empty contentEditable input,
          // which has no intrinsic min-height the way the old <textarea> did).
          minHeight: 0,
          overflow: 'hidden auto',
          padding: '4px 0',
          scrollbarWidth: 'thin',
          scrollbarColor: `${hexAlpha(primaryColor, 0.25)} transparent`,
        }}>
          {/* Auth-terminal notice — shown when ≥3 consecutive 401/403 ticket fetches
              occurred. Not shown in public mode (effect guard). Reuses the
              existing amber disconnected-indicator colour for consistency. */}
          {authTerminalState && !isPublicMode && (
            <div style={{
              padding: '4px 8px', fontSize: `${Math.max(10, fontSize - 2)}px`,
              color: '#FFB000', background: 'rgba(0,0,0,0.6)',
              borderBottom: '1px solid rgba(255,176,0,0.25)',
              fontFamily: theme.fontFamily,
              flexShrink: 0,
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            }}>
              <span>Authentication expired — please refresh or sign in again.</span>
            </div>
          )}

          {/* Transient "missed messages" notice after a silent reconnect. */}
          {showMissedMsgNotice && !isPublicMode && (
            <div style={{
              padding: '3px 8px', fontSize: `${Math.max(10, fontSize - 2)}px`,
              color: hexAlpha(primaryColor, 0.8), background: 'rgba(0,0,0,0.5)',
              borderBottom: `1px solid ${hexAlpha(primaryColor, 0.2)}`,
              fontFamily: theme.fontFamily,
              flexShrink: 0,
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            }}>
              <span>Reconnected — you may have missed messages while offline.</span>
              <span
                role="button"
                tabIndex={0}
                style={{ cursor: 'pointer', marginLeft: '8px', opacity: 0.7 }}
                onClick={() => setShowMissedMsgNotice(false)}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') setShowMissedMsgNotice(false); }}
                title="Dismiss"
              >✕</span>
            </div>
          )}

          {isOnGuildTab && effectiveGuildView !== 'chat' ? (
            <GuildErrorBoundary>
              <GuildPanel
                view={effectiveGuildView}
                ui={guildUi}
                isPublicMode={isPublicMode}
                me={isPublicMode ? null : guildMe ?? null}
                userId={user?.id ?? (myUserIdRef.current || null)}
                directory={guildDirectory?.guilds}
                directoryError={guildDirectoryError}
                onRetryDirectory={() => void refetchGuildDirectory()}
                search={guildSearch}
                onSearchChange={setGuildSearch}
                recruitmentFilter={guildRecruitmentFilter}
                onRecruitmentFilterChange={setGuildRecruitmentFilter}
                onChanged={invalidateGuildQueries}
                onOpenChat={openGuildChat}
                uploadEmblem={uploadGuildEmblem}
                resolveMediaUrl={resolveMediaUrl}
                onModalOpenChange={setGuildModalOpen}
              />
            </GuildErrorBoundary>
          ) : isOnPmTab && pmView === 'inbox' ? (
            renderPrivateInboxContent()
          ) : adminFeedActive ? (
            feedMessages.length === 0 ? (
              <div style={{
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                height: '100%', color: hexAlpha(theme.secondaryColor, 0.4),
                fontSize: `${fontSize}px`, fontFamily: theme.fontFamily,
              }}>
                No Server Transmissions Detected...
              </div>
            ) : (
              feedMessages.map(msg => {
                const feedTarget: ChatMessage = {
                  id: msg.id, content: msg.content, username: msg.username,
                  userId: msg.userId, channelId: `server:${msg.serverEndpoint}`,
                  source: 'server', timestamp: msg.createdAt,
                };
                const feedDisplayName = resolveUsername(feedTarget);
                const myEndpoint = membersData?.serverEndpoint ?? null;
                const isSameServer = myEndpoint && msg.serverEndpoint === myEndpoint;
                const endpointTagColor = isSameServer
                  ? hexAlpha(primaryColor, 0.7)
                  : '#FFB000';
                return (
                  <div key={msg.id}
                    onMouseEnter={() => setHoveredMsg(msg.id)}
                    onMouseLeave={() => setHoveredMsg(null)}
                    onContextMenu={e => { e.preventDefault(); setCtxMenu({ x: e.clientX, y: e.clientY, msg: feedTarget }); }}
                    style={{
                      fontSize: `${fontSize}px`, lineHeight: `${lineH}px`,
                      wordBreak: 'break-word', padding: '1px 8px',
                      display: 'flex', alignItems: 'center', gap: `${scaleGap(4)}px`,
                      background: hoveredMsg === msg.id ? hexAlpha(primaryColor, 0.04) : 'transparent',
                    }}
                  >
                    <span style={{ flex: 1, lineHeight: 'inherit' }}>
                      <span style={{
                        display: 'inline-flex', alignItems: 'center', height: '1em', lineHeight: 1,
                        verticalAlign: 'middle',
                        fontWeight: 'bold', color: endpointTagColor, fontSize: `${Math.max(7, fontSize - 2)}px`,
                      }}>
                        [{msg.serverEndpoint}]{' '}
                      </span>
                      {msg.userId && msg.userId !== 'system' ? (
                        isPublicMode ? (
                          <Link to={`/profile/${msg.userId}`} className="username-chip" style={{
                            fontWeight: 'bold', color: primaryText, textShadow: glowEnabled ? `0 0 3px ${hexAlpha(primaryColor, 0.5 * textAlpha)}, ${textOutline}` : textOutline,
                          }}>
                            {feedDisplayName}:{' '}
                          </Link>
                        ) : (
                          <span role="button" tabIndex={0} className="username-chip username-chip--mention" style={{
                            fontWeight: 'bold', color: primaryText, textShadow: glowEnabled ? `0 0 3px ${hexAlpha(primaryColor, 0.5 * textAlpha)}, ${textOutline}` : textOutline,
                            cursor: 'pointer',
                          }} onClick={() => insertMentionFromClick(feedDisplayName)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') insertMentionFromClick(feedDisplayName); }}>
                            {feedDisplayName}:{' '}
                          </span>
                        )
                      ) : (
                        <span style={{ fontWeight: 'bold', color: primaryText, textShadow: glowEnabled ? `0 0 3px ${hexAlpha(primaryColor, 0.5 * textAlpha)}, ${textOutline}` : textOutline }}>
                          {feedDisplayName}:{' '}
                        </span>
                      )}
                      <span style={{
                        color: textRgba,
                        fontWeight: 600,
                        verticalAlign: 'middle',
                        textShadow: glowEnabled ? `0 0 2px ${hexAlpha(primaryColor, 0.3 * textAlpha)}, ${textOutline}` : textOutline,
                      }}>
                        {renderContent(msg.content)}
                      </span>
                    </span>
                  </div>
                );
              })
            )
          ) : (
            <>
              {isOnPmTab && activePmConversation && (
                <div data-pm-conversation="true" style={{
                  padding: '4px 8px 6px',
                  borderBottom: `1px solid ${hexAlpha(primaryColor, 0.15)}`,
                  marginBottom: '4px',
                }}>
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => setPmView('inbox')}
                    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') setPmView('inbox'); }}
                    style={{
                      color: primaryColor,
                      cursor: 'pointer',
                      fontSize: `${Math.max(10, fontSize - 1)}px`,
                      fontWeight: 'bold',
                      marginBottom: '4px',
                      textShadow: textOutline,
                    }}
                  >
                    {'< BACK TO INBOX'}
                  </div>
                  <div style={{
                    color: hexAlpha(primaryColor, 0.92),
                    fontSize: `${Math.max(11, fontSize)}px`,
                    fontWeight: 'bold',
                    textShadow: textOutline,
                  }}>
                    {activePmConversation.otherDisplayName}
                  </div>
                </div>
              )}
              {visibleMessages.length === 0 ? (
                <div style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  height: '100%', color: hexAlpha(theme.secondaryColor, 0.4),
                  fontSize: `${fontSize}px`, fontFamily: theme.fontFamily,
                }}>
                  {isOnPmTab ? 'No Private Messages Yet...' : 'No Radio Signals Detected...'}
                </div>
              ) : (
                normalFeedRows
              )}
            </>
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* ── "Jump to mention" button — cross-channel only. Shows when an @mention
             arrived in a channel OTHER than the one currently in view. Clicking
             navigates to the most-mentioned channel and scrolls to the mention.
             Never shown for mentions in the active channel (the user can already
             see those). ── */}
        {!adminFeedActive && hasCrossChannelMention && (
          <div style={{ flexShrink: 0, display: 'flex', justifyContent: 'center', padding: '2px 0' }}>
            <button
              onClick={crossChannelJumpTarget
                ? (e => jumpToMainMention(e as React.MouseEvent, crossChannelJumpTarget))
                : jumpToMention}
              style={{
                background: hexToRgba(theme.chromeColor, Math.max(0.9, Math.min(1, 0.95 * chromeBgAlpha))),
                color: primaryColor,
                border: `1px solid ${hexAlpha(primaryColor, 0.8)}`,
                borderRadius: '4px',
                fontFamily: theme.fontFamily,
                fontSize: `${Math.max(8, fontSize - 1)}px`,
                padding: '1px 10px',
                cursor: 'pointer',
                letterSpacing: '0.04em',
                whiteSpace: 'nowrap',
                lineHeight: '14px',
              }}
            >
              Jump to mention
            </button>
          </div>
        )}

        {/* ── Typing indicator — in-flow flex child between messages and input ── */}
        {showComposer && (() => {
          if (isOnPmTab) return null;
          const activeScopeKey = inGuildChat && myGuild ? `guild:${myGuild.id}` : `ch:${activeSubId}`;
          const myId = user?.id ?? '';
          const now = Date.now();
          const names = Object.entries(typingUsers)
            .filter(([uid, v]) => uid !== myId && v.scopeKey === activeScopeKey && v.clearAt > now)
            .map(([, v]) => v.username);
          if (names.length === 0) return null;
          const label = names.length === 1
            ? `${names[0]} is typing`
            : names.length === 2
              ? `${names[0]} and ${names[1]} are typing`
              : 'Several people are typing';
          return (
            <div style={{
              flexShrink: 0,
              padding: '1px 8px 3px', fontSize: '10px', fontFamily: theme.fontFamily,
              color: hexAlpha(primaryColor, 0.78), letterSpacing: '0.04em',
              userSelect: 'none', display: 'flex', alignItems: 'center', gap: '4px',
              textShadow: textOutline,
            }}>
              <span>{label}</span>
              <span style={{ display: 'inline-flex', gap: '2px', alignItems: 'center' }}>
                <style style={{ display: 'none' }}>{`
                  @keyframes fcm-typing-dot {
                    0%, 80%, 100% { opacity: 0.2; transform: translateY(0); }
                    40% { opacity: 1; transform: translateY(-2px); }
                  }
                `}</style>
                {[0, 1, 2].map(i => (
                  <span key={i} style={{
                    display: 'inline-block', width: '3px', height: '3px', borderRadius: '50%',
                    background: primaryColor,
                    animation: `fcm-typing-dot 1.2s ease-in-out ${i * 0.2}s infinite`,
                  }} />
                ))}
              </span>
            </div>
          );
        })()}

        {/* ── Input area ── */}
        <div style={{
          flexShrink: 0,
          position: 'relative',
          display: adminFeedActive ? 'none' : undefined,
        }}>
          {/* @ mention popup — grows upward above the input */}
          {mentionOpen && mentionSuggestions.length > 0 && (
            <div style={{
              position: 'absolute',
              bottom: '100%',
              left: 0,
              right: 0,
              zIndex: 101,
              background: menuBgColor(theme, chromeBgAlpha, 1.3),
              border: `1px solid ${borderBright}`,
              borderBottom: 'none',
              fontFamily: theme.fontFamily,
              // Cap height so a long suggestion list scrolls internally instead
              // of growing off the top of a short window (no effect when short).
              maxHeight: '150px',
              overflowY: 'auto',
            }}>
              {mentionSuggestions.map((s, idx) => (
                <div
                  key={s.displayName}
                  onMouseDown={e => { e.preventDefault(); selectMention(s.displayName, s.discordId); }}
                  onMouseEnter={() => setMentionIdx(idx)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '3px 8px',
                    height: '24px',
                    cursor: 'pointer',
                    background: idx === mentionIdx ? hexAlpha(primaryColor, 0.12) : 'transparent',
                    borderLeft: idx === mentionIdx ? `2px solid ${primaryColor}` : '2px solid transparent',
                    boxSizing: 'border-box',
                  }}
                >
                  <span style={{ color: hexAlpha(primaryColor, 0.55), fontSize: `${fontSize - 1}px` }}>@</span>
                  <span style={{
                    color: primaryColor,
                    fontSize: `${fontSize - 1}px`,
                    fontWeight: 'bold',
                    textShadow: glowEnabled ? `0 0 4px ${hexAlpha(primaryColor, 0.5)}` : 'none',
                  }}>
                    {s.displayName}
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* Wiki autocomplete — separate from slash-command autocomplete, mutually exclusive */}
          {wikiAcOpen && (() => {
            const wikiTerm = inputText.startsWith('/wiki ') ? inputText.slice('/wiki '.length).trimStart() : '';
            const wikiHint = wikiTerm.length < 2;
            const keyHint = (
              <div style={{ padding: '4px 10px', fontSize: '9px', letterSpacing: '0.03em', color: hexAlpha(dimText, 0.7) }}>
                &#8593;&#8595; select &middot; Enter / Tab to open &middot; or click a result
              </div>
            );
            return (
            <div style={{
              position: 'absolute', bottom: '100%', left: 0, right: 0, zIndex: 101,
              background: menuBgColor(theme, chromeBgAlpha, 1.3),
              border: `1px solid ${borderBright}`, borderBottom: 'none',
              fontFamily: theme.fontFamily, maxHeight: '240px', overflowY: 'auto',
            }}>
              {/* Header: /wiki label + spinner while searching */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '5px 10px', fontSize: '10px', fontWeight: 'bold', letterSpacing: '0.1em', color: hexAlpha(primaryColor, 0.85), borderBottom: `1px solid ${hexAlpha(primaryColor, 0.12)}` }}>
                <span>/WIKI &mdash; FALLOUT 76 WIKI SEARCH</span>
                {wikiAcLoading && <SpinnerDot color={primaryColor} />}
              </div>

              {wikiHint && (
                <>
                  <div style={{ padding: '8px 10px 4px', fontSize: `${fontSize - 1}px`, color: dimText, lineHeight: 1.5 }}>
                    Start typing to search the Fallout&nbsp;76 wiki &mdash; weapons, armor, items, objects, creatures, locations, quest names, and more. The list updates as you type.
                  </div>
                  {keyHint}
                </>
              )}

              {!wikiHint && wikiAcLoading && wikiAcItems.length === 0 && (
                <div style={{ padding: '6px 10px', fontSize: '11px', color: dimText }}>Searching&hellip;</div>
              )}
              {!wikiHint && !wikiAcLoading && wikiAcItems.length === 0 && (
                <div style={{ padding: '6px 10px', fontSize: '11px', color: dimText }}>No results for &ldquo;{wikiTerm}&rdquo; &mdash; try another spelling.</div>
              )}
              {!wikiHint && wikiAcItems.map((item, idx) => (
                <div
                  key={item.id}
                  onMouseDown={e => { e.preventDefault(); selectWikiAcItem(item); }}
                  onMouseEnter={() => setWikiAcIndex(idx)}
                  style={{
                    display: 'flex', alignItems: 'center', gap: '8px', padding: '3px 8px',
                    cursor: 'pointer', height: '28px',
                    background: idx === wikiAcIndex ? hexAlpha(primaryColor, 0.12) : 'transparent',
                    borderLeft: idx === wikiAcIndex ? `2px solid ${primaryColor}` : '2px solid transparent',
                    boxSizing: 'border-box',
                  }}
                >
                  {/* Thumbnail — image with per-category glyph fallback */}
                  <div style={{ width: '28px', height: '24px', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'transparent' }}>
                    <WikiAcThumb url={item.thumbnailUrl} kind={item.kind} primaryColor={primaryColor} />
                  </div>
                  <span style={{ flex: 1, minWidth: 0, fontSize: `${fontSize - 1}px`, color: theme.textColor, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.name}</span>
                  {item.kind && (
                    <span style={{ flexShrink: 0, fontSize: '8px', letterSpacing: '0.06em', padding: '1px 4px', border: `1px solid ${primaryColor}`, color: primaryColor }}>{wikiKindLabel(item.kind)}</span>
                  )}
                </div>
              ))}
              {!wikiHint && wikiAcItems.length > 0 && keyHint}
            </div>
            );
          })()}

          {/* CAMP autocomplete — separate from wiki/slash-command autocompletes */}
          {campAcOpen && (() => {
            const campTerm = inputText.startsWith('/camp ') ? inputText.slice('/camp '.length).trimStart() : '';
            const campHint = campTerm.length < 2;
            const keyHint = (
              <div style={{ padding: '4px 10px', fontSize: '9px', letterSpacing: '0.03em', color: hexAlpha(dimText, 0.7) }}>
                &#8593;&#8595; select &middot; Enter / Tab to fill &middot; or click a result
              </div>
            );
            return (
            <div style={{
              position: 'absolute', bottom: '100%', left: 0, right: 0, zIndex: 101,
              background: menuBgColor(theme, chromeBgAlpha, 1.3),
              border: `1px solid ${borderBright}`, borderBottom: 'none',
              fontFamily: theme.fontFamily, maxHeight: '240px', overflowY: 'auto',
            }}>
              {/* Header: /camp label + spinner while searching */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '5px 10px', fontSize: '10px', fontWeight: 'bold', letterSpacing: '0.1em', color: hexAlpha(primaryColor, 0.85), borderBottom: `1px solid ${hexAlpha(primaryColor, 0.12)}` }}>
                <span>/CAMP &mdash; 76 CAMP DATABASE SEARCH</span>
                {campAcLoading && <SpinnerDot color={primaryColor} />}
              </div>

              {campHint && (
                <>
                  <div style={{ padding: '8px 10px 4px', fontSize: `${fontSize - 1}px`, color: dimText, lineHeight: 1.5 }}>
                    Start typing to search CAMP items &mdash; structures, furniture, crafting stations, generators, and more. The list updates as you type.
                  </div>
                  {keyHint}
                </>
              )}

              {!campHint && campAcLoading && campAcItems.length === 0 && (
                <div style={{ padding: '6px 10px', fontSize: '11px', color: dimText }}>Searching&hellip;</div>
              )}
              {!campHint && !campAcLoading && campAcItems.length === 0 && (
                <div style={{ padding: '6px 10px', fontSize: '11px', color: dimText }}>No results for &ldquo;{campTerm}&rdquo; &mdash; try another spelling.</div>
              )}
              {!campHint && campAcItems.map((item, idx) => (
                <div
                  key={`${item.name}-${idx}`}
                  onMouseDown={e => { e.preventDefault(); selectCampAcItem(item); }}
                  onMouseEnter={() => setCampAcIndex(idx)}
                  style={{
                    display: 'flex', alignItems: 'center', gap: '8px', padding: '3px 8px',
                    cursor: 'pointer', height: '28px',
                    background: idx === campAcIndex ? hexAlpha(primaryColor, 0.12) : 'transparent',
                    borderLeft: idx === campAcIndex ? `2px solid ${primaryColor}` : '2px solid transparent',
                    boxSizing: 'border-box',
                  }}
                >
                  {/* Thumbnail — image with per-category icon fallback */}
                  <div style={{ width: '28px', height: '24px', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'transparent' }}>
                    <CampAcThumb url={item.imageUrl} category={item.category} primaryColor={primaryColor} />
                  </div>
                  <span style={{ flex: 1, minWidth: 0, fontSize: `${fontSize - 1}px`, color: theme.textColor, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.name}</span>
                  <span style={{ flexShrink: 0, fontSize: '9px', color: hexAlpha(dimText, 0.8), whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '120px' }}>{item.category} &rsaquo; {item.subCategory}</span>
                </div>
              ))}
              {!campHint && campAcItems.length > 0 && keyHint}
            </div>
            );
          })()}

          {/* Autocomplete popup — grows upward above the input */}
          {acOpen && acSuggestions.length > 0 && (
            <div style={{
              position: 'absolute',
              bottom: '100%',
              left: 0,
              right: 0,
              zIndex: 100,
              background: menuBgColor(theme, chromeBgAlpha, 1.3),
              border: `1px solid ${borderBright}`,
              borderBottom: 'none',
              fontFamily: theme.fontFamily,
              maxHeight: '150px',
              overflowY: 'auto',
            }}>
              {acSuggestions.map((cmd, idx) => (
                <div
                  key={cmd.trigger}
                  onMouseDown={e => { e.preventDefault(); selectAcSuggestion(cmd); }}
                  onMouseEnter={() => setAcIndex(idx)}
                  style={{
                    display: 'flex',
                    alignItems: 'baseline',
                    gap: '8px',
                    padding: '3px 8px',
                    height: '24px',
                    cursor: 'pointer',
                    background: idx === acIndex ? hexAlpha(primaryColor, 0.12) : 'transparent',
                    borderLeft: idx === acIndex ? `2px solid ${primaryColor}` : '2px solid transparent',
                    boxSizing: 'border-box',
                  }}
                >
                  <span style={{
                    fontWeight: 'bold',
                    color: primaryColor,
                    fontSize: `${fontSize - 1}px`,
                    flexShrink: 0,
                    textShadow: glowEnabled ? `0 0 4px ${hexAlpha(primaryColor, 0.5)}` : 'none',
                  }}>
                    {cmd.trigger}
                  </span>
                  <span style={{
                    color: dimText,
                    fontSize: `${fontSize - 2}px`,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}>
                    {cmd.description}
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* Hide input in public/logged-out mode (read-only) and the guild directory/roster/settings views */}
          {showComposer && <div style={{
            background: inputBgRgba, paddingTop: '6px', paddingBottom: '8px',
            borderTop: `1px solid ${borderRgba}`,
          }}>
          {muteState && (
            <div style={{
              padding: '4px 10px', fontSize: `${fontSize}px`, fontFamily: theme.fontFamily,
              color: hexAlpha('#FFB000', 0.95), background: 'rgba(255,176,0,0.08)',
              borderBottom: `1px solid ${hexAlpha('#FFB000', 0.4)}`,
            }}>
              🔇 You are muted{muteState.until ? ` until ${new Date(muteState.until).toLocaleString()}` : ''}
              {muteState.category || muteState.reason ? ' — ' : ''}
              {muteState.category ? `${muteState.category}: ` : ''}{muteState.reason ?? ''}
            </div>
          )}
          {editingMessage && (
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '3px 10px', fontSize: `${Math.max(9, fontSize - 1)}px`,
              color: hexAlpha(primaryColor, 0.9), borderBottom: `1px solid ${hexAlpha(primaryColor, 0.25)}`,
            }}>
              <span>EDITING MESSAGE{editPending ? ' — SAVING…' : ''}</span>
              <button
                type="button"
                onMouseDown={e => { e.preventDefault(); cancelEditingMessage(); }}
                disabled={editPending}
                style={{ background: 'transparent', border: 'none', color: primaryColor, cursor: editPending ? 'not-allowed' : 'pointer', fontFamily: theme.fontFamily, fontSize: `${Math.max(9, fontSize - 1)}px`, fontWeight: 'bold' }}
              >CANCEL</button>
            </div>
          )}
          {/* alignItems: 'center' vertically centers emoji/GIF buttons and char counter with the input caret. */}
          <div style={{ display: 'flex', alignItems: 'center', padding: '0 6px', opacity: muteState ? 0.4 : 1 }}>
            <span style={{
              color: hexAlpha(primaryColor, 0.85 * textAlpha),
              fontSize: `${fontSize + 2}px`,
              fontFamily: theme.fontFamily,
              fontWeight: 'bold',
              marginRight: '4px',
              lineHeight: '18px',
              alignSelf: 'center',
            }}>
              &gt;
            </span>
            {/* Overlay path: rich contentEditable input with inline custom emoji images.
                Website path: plain textarea. Both paths share the same onKeyDown handler. */}
            {overlayShell ? (
              <div style={{ position: 'relative', flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                {/* Placeholder rendered as a positioned overlay, NOT as ::before content.
                    Visibility is driven purely by React state (inputText === '') so it
                    is immune to stray <br>/<div> nodes Chromium inserts during
                    multi-line wrapping. pointer-events:none means it never blocks
                    clicks or the caret. */}
                {inputText === '' && !muteState && (
                  <span style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    color: hexAlpha(primaryColor, 0.78 * textAlpha),
                    opacity: 1,
                    pointerEvents: 'none',
                    userSelect: 'none',
                    fontFamily: theme.fontFamily,
                    fontSize: `${fontSize}px`,
                    lineHeight: '18px',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    zIndex: 0,
                  }}>
                    {inputPlaceholder}
                  </span>
                )}
              <div
                ref={richInputRef}
                contentEditable={muteState || editPending ? 'false' : 'true'}
                suppressContentEditableWarning
                // data-placeholder removed — placeholder is now a sibling span
                onInput={e => {
                  const el = e.currentTarget as HTMLDivElement;
                  const raw = serializeRichInput(el);
                  const clamped = raw.slice(0, composerMaxLength);
                  if (raw.length > composerMaxLength) {
                    // Trim and re-render so the visual matches the clamped value
                    el.innerHTML = buildRichHtml(clamped);
                    // Move caret to end
                    const r = document.createRange();
                    r.selectNodeContents(el);
                    r.collapse(false);
                    const s = window.getSelection();
                    if (s) { s.removeAllRanges(); s.addRange(r); }
                  }
                  // When the field is semantically empty, purge any stray nodes
                  // (lone <br>, empty <div>, etc.) that Chromium/Electron inserts
                  // after multi-line wrapping + backspace. Without this the :empty
                  // CSS selector never fires, the placeholder re-appears as if it
                  // were real content, and backspace can't reach the start of the
                  // field because there are phantom block elements in the way.
                  if (clamped === '' && el.innerHTML !== '') {
                    el.innerHTML = '';
                  }
                  // First-char artifact: typing the FIRST character into an empty
                  // contentEditable can make Chromium/Electron wrap it in stray
                  // empty blocks / <br>s, producing a LEADING or trailing newline
                  // that pushes the text onto a second line. On the empty→non-empty
                  // transition, strip leading/trailing newlines and rebuild the
                  // field as plain text so it sits on line 1. (A leading/trailing
                  // newline is never part of the sent message.)
                  let finalText = clamped;
                  if (inputText === '' && clamped !== '') {
                    const cleaned = clamped.replace(/^\n+/, '').replace(/\n+$/, '');
                    if (cleaned !== clamped || /<div|<br/i.test(el.innerHTML)) {
                      finalText = cleaned;
                      el.innerHTML = buildRichHtml(cleaned);
                      const r = document.createRange();
                      r.selectNodeContents(el);
                      r.collapse(false);
                      const sel = window.getSelection();
                      if (sel) { sel.removeAllRanges(); sel.addRange(r); }
                    }
                  }
                  const selection = getRichSelectionOffsets(el);
                  richSelectionRef.current = selection ?? { start: finalText.length, end: finalText.length };
                  setInputText(finalText);
                  const cursor = finalText.length;
                  const mention = getMentionAt(finalText, cursor);
                  setMentionMeta(mention);
                  if (mention) fetchMentionSuggestions(mention.query);
                  else { setMentionOpen(false); setMentionSuggestions([]); }
                  if (clamped.trim() && !editingMessage) sendTyping();
                }}
                onFocus={e => { syncRichSelectionRef(e.currentTarget); }}
                onMouseUp={e => { syncRichSelectionRef(e.currentTarget); }}
                onKeyUp={e => { syncRichSelectionRef(e.currentTarget); }}
                onKeyDown={e => {
                  // Mention popover takes priority over slash-command
                  if (mentionOpen && mentionSuggestions.length > 0) {
                    if (e.key === 'ArrowDown') { e.preventDefault(); setMentionIdx(i => (i + 1) % mentionSuggestions.length); return; }
                    if (e.key === 'ArrowUp') { e.preventDefault(); setMentionIdx(i => (i - 1 + mentionSuggestions.length) % mentionSuggestions.length); return; }
                    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); const s = mentionSuggestions[mentionIdx]; selectMention(s.displayName, s.discordId); return; }
                    if (e.key === 'Tab') { e.preventDefault(); const s = mentionSuggestions[mentionIdx]; selectMention(s.displayName, s.discordId); return; }
                    if (e.key === 'Escape') { e.preventDefault(); setMentionOpen(false); return; }
                  }
                  if (wikiAcOpen && wikiAcItems.length > 0) {
                    if (e.key === 'ArrowDown') { e.preventDefault(); setWikiAcIndex(i => (i + 1) % wikiAcItems.length); return; }
                    if (e.key === 'ArrowUp') { e.preventDefault(); setWikiAcIndex(i => (i - 1 + wikiAcItems.length) % wikiAcItems.length); return; }
                    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); selectWikiAcItem(wikiAcItems[wikiAcIndex]); return; }
                    if (e.key === 'Tab') { e.preventDefault(); selectWikiAcItem(wikiAcItems[wikiAcIndex]); return; }
                    if (e.key === 'Escape') { e.preventDefault(); setWikiAcOpen(false); return; }
                  }
                  if (campAcOpen && campAcItems.length > 0) {
                    if (e.key === 'ArrowDown') { e.preventDefault(); setCampAcIndex(i => (i + 1) % campAcItems.length); return; }
                    if (e.key === 'ArrowUp') { e.preventDefault(); setCampAcIndex(i => (i - 1 + campAcItems.length) % campAcItems.length); return; }
                    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); selectCampAcItem(campAcItems[campAcIndex]); return; }
                    if (e.key === 'Tab') { e.preventDefault(); selectCampAcItem(campAcItems[campAcIndex]); return; }
                    if (e.key === 'Escape') { e.preventDefault(); setCampAcOpen(false); return; }
                  }
                  if (acOpen && acSuggestions.length > 0) {
                    if (e.key === 'ArrowDown') { e.preventDefault(); setAcIndex(i => (i + 1) % acSuggestions.length); return; }
                    if (e.key === 'ArrowUp') { e.preventDefault(); setAcIndex(i => (i - 1 + acSuggestions.length) % acSuggestions.length); return; }
                    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); selectAcSuggestion(acSuggestions[acIndex]); return; }
                    if (e.key === 'Tab') { e.preventDefault(); selectAcSuggestion(acSuggestions[acIndex]); return; }
                    if (e.key === 'Escape') { e.preventDefault(); setAcOpen(false); return; }
                  }
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                    // New messages clear immediately; edits stay visible while the
                    // server validates and acknowledges the change.
                    if (!editingMessage && richInputRef.current) richInputRef.current.innerHTML = '';
                    requestAnimationFrame(() => {
                      if (richInputRef.current) richInputRef.current.focus();
                      else inputRef.current?.focus();
                    });
                  }
                  // Clamp paste to 255 chars
                  if ((e.ctrlKey || e.metaKey) && e.key === 'v') {
                    // Allow default paste; clamp is done in onInput
                  }
                }}
                onContextMenu={overlayShell ? (e) => {
                  e.preventDefault();
                  (window as any).relayBridge?.showInputContextMenu?.(e.clientX, e.clientY);
                } : undefined}
                onPaste={e => {
                  // Strip HTML from paste — only plain text (with tokens) allowed.
                  e.preventDefault();
                  const text = e.clipboardData.getData('text/plain');
                  const el = e.currentTarget as HTMLDivElement;
                  const curText = serializeRichInput(el);
                  const sel = window.getSelection();
                  let start = curText.length, end = curText.length;
                  if (sel && sel.rangeCount > 0) {
                    // Approximate caret offset (text-node based)
                    const r = sel.getRangeAt(0);
                    const before = document.createRange();
                    before.selectNodeContents(el);
                    before.setEnd(r.startContainer, r.startOffset);
                    start = serializeRichInput({ childNodes: before.cloneContents().childNodes } as unknown as HTMLDivElement).length;
                    end = start;
                  }
                  const next = (curText.slice(0, start) + text + curText.slice(end)).slice(0, composerMaxLength);
                  el.innerHTML = buildRichHtml(next);
                  setInputText(next);
                  // Move caret to after inserted text
                  requestAnimationFrame(() => {
                    if (!richInputRef.current) return;
                    const r2 = document.createRange();
                    r2.selectNodeContents(richInputRef.current);
                    r2.collapse(false);
                    const s = window.getSelection();
                    if (s) { s.removeAllRanges(); s.addRange(r2); }
                  });
                }}
                className="fcm-rich-input"
                style={{
                  flex: 1,
                  minWidth: 0,
                  display: 'block',
                  background: 'transparent',
                  border: 'none',
                  color: hexAlpha(inputRelayColor ?? theme.inputTextColor, textAlpha),
                  fontFamily: theme.fontFamily,
                  fontSize: `${fontSize}px`,
                  lineHeight: '18px',
                  outline: 'none',
                  // Guarantee one full line of height even when empty (an empty
                  // contentEditable has no line box and would collapse to 0px).
                  minHeight: '18px',
                  maxHeight: '90px',
                  overflowY: 'auto',
                  wordBreak: 'break-word',
                  whiteSpace: 'pre-wrap',
                  boxSizing: 'border-box',
                  cursor: muteState ? 'not-allowed' : 'text',
                  position: 'relative',
                  zIndex: 1,
                } as React.CSSProperties}
              />
              </div>
            ) : (
            <textarea
              ref={inputRef}
              disabled={!!muteState || editPending}
              value={inputText}
              onChange={e => {
                const newVal = e.target.value;
                setInputText(newVal);
                const cursor = e.target.selectionStart ?? newVal.length;
                const mention = getMentionAt(newVal, cursor);
                setMentionMeta(mention);
                if (mention) fetchMentionSuggestions(mention.query);
                else { setMentionOpen(false); setMentionSuggestions([]); }
                if (newVal.trim()) sendTyping();
              }}
              onKeyDown={e => {
                // Mention popover takes priority over slash-command
                if (mentionOpen && mentionSuggestions.length > 0) {
                  if (e.key === 'ArrowDown') { e.preventDefault(); setMentionIdx(i => (i + 1) % mentionSuggestions.length); return; }
                  if (e.key === 'ArrowUp') { e.preventDefault(); setMentionIdx(i => (i - 1 + mentionSuggestions.length) % mentionSuggestions.length); return; }
                  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); const s = mentionSuggestions[mentionIdx]; selectMention(s.displayName, s.discordId); return; }
                  if (e.key === 'Tab') { e.preventDefault(); const s = mentionSuggestions[mentionIdx]; selectMention(s.displayName, s.discordId); return; }
                  if (e.key === 'Escape') { e.preventDefault(); setMentionOpen(false); return; }
                }
                if (wikiAcOpen && wikiAcItems.length > 0) {
                  if (e.key === 'ArrowDown') { e.preventDefault(); setWikiAcIndex(i => (i + 1) % wikiAcItems.length); return; }
                  if (e.key === 'ArrowUp') { e.preventDefault(); setWikiAcIndex(i => (i - 1 + wikiAcItems.length) % wikiAcItems.length); return; }
                  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); selectWikiAcItem(wikiAcItems[wikiAcIndex]); return; }
                  if (e.key === 'Tab') { e.preventDefault(); selectWikiAcItem(wikiAcItems[wikiAcIndex]); return; }
                  if (e.key === 'Escape') { e.preventDefault(); setWikiAcOpen(false); return; }
                }
                if (campAcOpen && campAcItems.length > 0) {
                  if (e.key === 'ArrowDown') { e.preventDefault(); setCampAcIndex(i => (i + 1) % campAcItems.length); return; }
                  if (e.key === 'ArrowUp') { e.preventDefault(); setCampAcIndex(i => (i - 1 + campAcItems.length) % campAcItems.length); return; }
                  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); selectCampAcItem(campAcItems[campAcIndex]); return; }
                  if (e.key === 'Tab') { e.preventDefault(); selectCampAcItem(campAcItems[campAcIndex]); return; }
                  if (e.key === 'Escape') { e.preventDefault(); setCampAcOpen(false); return; }
                }
                if (acOpen && acSuggestions.length > 0) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setAcIndex(i => (i + 1) % acSuggestions.length);
                    return;
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setAcIndex(i => (i - 1 + acSuggestions.length) % acSuggestions.length);
                    return;
                  }
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    selectAcSuggestion(acSuggestions[acIndex]);
                    return;
                  }
                  if (e.key === 'Tab') {
                    e.preventDefault();
                    selectAcSuggestion(acSuggestions[acIndex]);
                    return;
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setAcOpen(false);
                    return;
                  }
                }
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              maxLength={composerMaxLength}
              rows={1}
              placeholder={inputPlaceholder}
              style={{
                flex: 1,
                background: 'transparent',
                border: 'none',
                color: hexAlpha(inputRelayColor ?? theme.inputTextColor, textAlpha),
                fontFamily: theme.fontFamily,
                fontSize: `${fontSize}px`,
                lineHeight: '18px',
                outline: 'none',
                resize: 'none',
                minHeight: '18px',
                maxHeight: '90px',
                padding: 0,
                overflowY: 'hidden',
                wordBreak: 'break-word',
              }}
              onContextMenu={overlayShell ? (e) => {
                e.preventDefault();
                (window as any).relayBridge?.showInputContextMenu?.(e.clientX, e.clientY);
              } : undefined}
            />
            )}
            {/* Emoji + GIF picker buttons — gated by per-channel flags */}
            {activeChannelAllowsEmojis && (
              <span
                ref={emojiTriggerRef}
                title="Emoji picker"
                onMouseDown={e => {
                  e.preventDefault();
                  // Capture viewport-relative position of the trigger so the
                  // picker can use position:fixed, escaping overflow:hidden ancestors.
                  const rect = emojiTriggerRef.current?.getBoundingClientRect();
                  // Initial anchor (zoom-corrected); the RAF clamp loop refines it
                  // next frame so it stays fully inside the window.
                  if (rect) setPickerAnchor(computePickerAnchor(rect, 340, 360, 8));
                  setOpenPicker(p => p === 'emoji' ? null : 'emoji');
                }}
                style={{
                  fontSize: '14px', lineHeight: '18px',
                  marginLeft: '4px',
                  cursor: 'pointer',
                  userSelect: 'none',
                  color: hexAlpha(primaryColor, openPicker === 'emoji' ? 1.0 : 0.8),
                  opacity: openPicker === 'emoji' ? 1 : 0.8,
                  width: 24, height: 24,
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  flexShrink: 0,
                  // Frameless-window safety: never let this button fall inside a
                  // drag region (a drag region swallows clicks before JS sees them).
                  ...(overlayShell ? { WebkitAppRegion: 'no-drag' } as React.CSSProperties : {}),
                }}
              >
                ☢
              </span>
            )}
            {inGuildChat && (
              <span
                ref={gifTriggerRef}
                title="GIF picker (guild chat)"
                onMouseDown={e => {
                  e.preventDefault();
                  // Capture anchor from the GIF trigger (mirrors emoji trigger logic,
                  // zoom-corrected) so the GIF picker opens bottom-right above the
                  // button, not centered.
                  const rect = gifTriggerRef.current?.getBoundingClientRect();
                  if (rect) setPickerAnchor(computePickerAnchor(rect, 340, 360, 8));
                  setOpenPicker(p => p === 'gif' ? null : 'gif');
                }}
                style={{
                  fontSize: '10px', lineHeight: '18px', fontWeight: 'bold',
                  letterSpacing: '0.05em',
                  marginLeft: '2px',
                  cursor: 'pointer',
                  userSelect: 'none',
                  color: hexAlpha(primaryColor, openPicker === 'gif' ? 1.0 : 0.8),
                  width: 24, height: 24,
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  flexShrink: 0,
                  fontFamily: theme.fontFamily,
                  // Frameless-window safety: never let this button fall inside a
                  // drag region (a drag region swallows clicks before JS sees them).
                  ...(overlayShell ? { WebkitAppRegion: 'no-drag' } as React.CSSProperties : {}),
                }}
              >
                GIF
              </span>
            )}
            {(
              <span style={{
                fontSize: '10px',
                fontFamily: theme.fontFamily,
                marginLeft: '6px',
                // Match the emoji button's centered flex box (height 24 + inline-flex
                // center) so the counter's visual center lines up with the ☢ glyph
                // and the input caret, instead of sitting on a text baseline.
                height: '24px',
                display: 'inline-flex',
                alignItems: 'center',
                lineHeight: 1,
                flexShrink: 0,
                color: inputText.length >= 241 ? '#FF4444' : inputText.length >= 200 ? '#FFB000' : hexAlpha(primaryColor, 0.8),
                textShadow: textOutline,
              }}>
                {inputText.length}/255
              </span>
            )}
          </div>
          {/* Picker popovers — rendered inside the relative-positioned Input area container */}
          {openPicker === 'emoji' && activeChannelAllowsEmojis && renderPicker(
            <EmojiPicker
              primaryColor={primaryColor}
              chromeColor={theme.chromeColor}
              inputBgColor={theme.inputBgColor}
              fontFamily={theme.fontFamily}
              fontSize={fontSize}
              hexAlpha={hexAlpha}
              hexToRgba={hexToRgba}
              glowEnabled={glowEnabled}
              onInsert={token => { overlayShell ? richInsertAtCaret(token) : insertAtCaret(token); }}
              onClose={() => setOpenPicker(null)}
              // position:fixed escapes overflow:hidden on the overlay container so
              // the picker is never clipped regardless of chat window height.
              // maxHeight caps an oversized picker so it scrolls internally
              // rather than running off the top edge of a short window.
              style={pickerStyle}
            />
          )}
          {openPicker === 'gif' && inGuildChat && renderPicker(
            <GifPicker
              primaryColor={primaryColor}
              chromeColor={theme.chromeColor}
              inputBgColor={theme.inputBgColor}
              fontFamily={theme.fontFamily}
              fontSize={fontSize}
              hexAlpha={hexAlpha}
              hexToRgba={hexToRgba}
              glowEnabled={glowEnabled}
              onInsert={gifUrl => {
                // GIFs in guild chat are sent directly as a guild:send message
                // (the URL renders inline via classifyMedia). Never insert into
                // the text input — that would require the user to manually send.
                setOpenPicker(null);
                sendGuildMessage(gifUrl);
              }}
              onClose={() => setOpenPicker(null)}
              // Same in-frame clamp as the emoji picker (additive, optional prop).
              style={pickerStyle}
            />
          )}
          {/* Footer hint bar */}
          {settings.showHints && (
            <div style={{
              padding: '2px 8px',
              fontFamily: theme.fontFamily,
              fontSize: '10px',
              color: hexAlpha(primaryColor, 0.95),
              letterSpacing: '0.04em',
              userSelect: 'none',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}>
              <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0, flex: 1 }}>{overlayShell && shellKeybinds ? (() => {
                const f = (a?: string) => (a || '')
                  .replace('CommandOrControl', 'Ctrl').replace('CmdOrCtrl', 'Ctrl')
                  .replace('PageUp', 'PgUp').replace('PageDown', 'PgDn')
                  .replace('Insert', 'Ins').replace('Delete', 'Del');
                const k = shellKeybinds as Record<string, string | undefined>;
                const parts: string[] = [];
                if (k['focus'])  parts.push(`${f(k['focus'])} chat`);
                if (k['toggle']) parts.push(`${f(k['toggle'])} hide`);
                const prev = f(k['prevChannel']); const next = f(k['nextChannel']);
                if (prev && next)  parts.push(`${prev}/${next} cycle`);
                else if (prev)     parts.push(`${prev} prev ch`);
                else if (next)     parts.push(`${next} next ch`);
                if (k['settings']) parts.push(`${f(k['settings'])} settings`);
                parts.push('/help');
                return parts.join(' · ');
              })() : 'Enter send · /help'}</span>
              <span style={{ color: hexAlpha(primaryColor, 0.8), textShadow: textOutline, flexShrink: 0, marginLeft: '6px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                {updateAvailableVersion && (
                  <span title={`Update available: v${updateAvailableVersion}`} style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#e74c3c', boxShadow: '0 0 4px rgba(231,76,60,0.8)', flexShrink: 0, display: 'inline-block' }} />
                )}
                v{displayVersion}{isDevEnv ? ' [DEV]' : ''}
              </span>
            </div>
          )}
          </div> /* end input container */}
        </div>


        {/* Scanline effect */}
        {showScanlines && (
          <div style={{
            position: 'absolute', inset: 0, pointerEvents: 'none',
            background: 'repeating-linear-gradient(0deg, transparent, transparent 1px, rgba(0,0,0,0.06) 1px, rgba(0,0,0,0.06) 2px)',
          }} />
        )}

        {/* Mute modal — moderator picks duration + reason; ban form is a separate page. */}
        {muteModalFor && createPortal(
          <MuteModal
            target={muteModalFor}
            onClose={() => setMuteModalFor(null)}
            primaryColor={primaryColor}
            chromeColor={theme.chromeColor}
            fontFamily={theme.fontFamily}
          />,
          document.body,
        )}

        {/* Kick modal — requires a non-empty reason (server rejects empty). */}
        {kickModalFor && createPortal(
          <KickModal
            target={kickModalFor}
            onClose={() => setKickModalFor(null)}
            primaryColor={primaryColor}
            chromeColor={theme.chromeColor}
            fontFamily={theme.fontFamily}
          />,
          document.body,
        )}

        {/* Admin-only: user profile card with alias history. */}
        {isAdmin && profileModalFor && createPortal(
          <UserProfileModal
            target={profileModalFor}
            onClose={() => setProfileModalFor(null)}
            primaryColor={primaryColor}
            chromeColor={theme.chromeColor}
            fontFamily={theme.fontFamily}
          />,
          document.body,
        )}

        {/* Self-notice — your own kick/ban arrived just before WS close; toast-style. */}
        {lastNotice && createPortal(
          <div style={{ position: 'fixed', top: '20px', right: '20px', maxWidth: '380px', zIndex: 10001, background: '#2b1212', border: '1px solid #FF6060', color: '#FFB0B0', fontFamily: theme.fontFamily, padding: '14px 18px', boxShadow: '0 4px 16px rgba(0,0,0,0.6)' }}>
            <div style={{ fontWeight: 'bold', fontSize: '14px', marginBottom: '4px' }}>
              {lastNotice.kind === 'kicked'
                ? `You were kicked${lastNotice.durationSeconds ? ` for ${Math.round(lastNotice.durationSeconds / 60)} min` : ''}`
                : lastNotice.permanent
                  ? 'You were permanently banned'
                  : `You were banned${lastNotice.until ? ` until ${new Date(lastNotice.until).toLocaleString()}` : ''}`
              }
            </div>
            <div style={{ fontSize: '12px' }}>
              {lastNotice.category ? `${lastNotice.category}: ` : ''}{lastNotice.reason || '(no reason given)'}
            </div>
            <div style={{ fontSize: '11px', marginTop: '8px', opacity: 0.7 }}>This notice stays until you reload.</div>
          </div>,
          document.body,
        )}

        {/* Context menu — portalled to document.body to escape any overflow/stacking context */}
        {ctxMenu && createPortal(
          <div ref={ctxMenuRef} style={{
            position: 'fixed',
            left: ctxMenu.x,
            top: ctxMenu.y,
            zIndex: 9999,
            background: menuBgColor(theme, chromeBgAlpha, 1.4),
            border: `1px solid ${borderBright}`,
            fontFamily: theme.fontFamily,
            fontSize: `${fontSize}px`,
            minWidth: '140px',
            display: 'flex',
            flexDirection: 'column',
          }}>
            {[
              ...(!isPublicMode && canEditOwnMessage(ctxMenu.msg, user?.id, isPublicMode)
                ? [{ label: 'Edit message', action: () => startEditingMessage(ctxMenu.msg) }]
                : []),
              // Reply — auth only (writes to the input; public mode is read-only).
              ...(!isPublicMode && ctxMenu.msg.source !== 'bot' && ctxMenu.msg.source !== 'system' && ctxMenu.msg.username
                ? [{ label: 'Reply', action: () => {
                    const mention = `@${ctxMenu.msg.username} `;
                    setInputText(prev => (prev.startsWith(mention) ? prev : mention + prev));
                    setTimeout(() => inputRef.current?.focus(), 0);
                  }}]
                : []),
              ...(!isPublicMode && ctxMenu.msg.userId && ctxMenu.msg.userId !== 'system'
                  && ctxMenu.msg.source !== 'bot' && ctxMenu.msg.source !== 'system'
                  && ctxMenu.msg.userId !== (user?.id ?? '')
                ? [{ label: 'Message', action: () => { openPrivateConversation(ctxMenu.msg.userId!); } }]
                : []),
              // Copy items are harmless and available to everyone (incl. public mode).
              { label: copyFlash === 'msg' ? '✓ COPIED' : 'Copy Message', action: () => copyToClipboard(ctxMenu.msg.content, 'msg') },
              { label: copyFlash === 'usr' ? '✓ COPIED' : 'Copy Username', action: () => copyToClipboard(ctxMenu.msg.username, 'usr') },
              // Report — auth only.
              ...(!isPublicMode && ctxMenu.msg.source !== 'bot' && ctxMenu.msg.source !== 'system'
                ? [{ label: `Report ${ctxMenu.msg.username}`, action: () => {
                    setInputText(`/report player ${ctxMenu.msg.username} `);
                    setTimeout(() => inputRef.current?.focus(), 0);
                  }}]
                : []),
              // Block — auth only, on a real user message that isn't you.
              ...(!isPublicMode && ctxMenu.msg.userId && ctxMenu.msg.userId !== 'system'
                  && ctxMenu.msg.source !== 'bot' && ctxMenu.msg.source !== 'system'
                  && ctxMenu.msg.userId !== (user?.id ?? '')
                ? [{ label: `Block ${ctxMenu.msg.username}`, action: () => { blockUser(ctxMenu.msg.userId!); } }]
                : []),
              // Guild-feed visibility is a personal moderator preference. It
              // only affects the aggregate General/feed view.
              ...(!isPublicMode && isMod && ctxMenu.msg.source === 'guild' && ctxMenu.msg.channelId
                ? (() => {
                    const guildName = knownGuilds.get(ctxMenu.msg.channelId)?.name || 'This guild';
                    const muted = settings.mutedGuildIds.includes(ctxMenu.msg.channelId);
                    return [{
                      label: muted ? `Show ${guildName} in General` : `Mute ${guildName} in General`,
                      action: () => toggleGuildFeedMute(ctxMenu.msg.channelId, guildName),
                    }];
                  })()
                : []),
              // Mod actions — only for mod/admin viewers, only on a real user message.
              ...(!isPublicMode && isMod && ctxMenu.msg.userId && ctxMenu.msg.userId !== 'system'
                  && ctxMenu.msg.source !== 'bot' && ctxMenu.msg.source !== 'system'
                ? [
                    { label: `Kick ${ctxMenu.msg.username} (5 min)…`, action: () => {
                      setKickModalFor({ userId: ctxMenu.msg.userId!, username: ctxMenu.msg.username });
                    }},
                    { label: `Mute ${ctxMenu.msg.username}…`, action: () => {
                      setMuteModalFor({ userId: ctxMenu.msg.userId!, username: ctxMenu.msg.username });
                    }},
                    { label: `Ban ${ctxMenu.msg.username}…`, action: () => {
                      openUrl(banFormUrl(ctxMenu.msg.userId!, ctxMenu.msg.username));
                    }},
                    { label: 'Delete message', action: () => {
                      setModModal({ action: 'delete', target: ctxMenu.msg });
                    }},
                  ]
                : []),
              ...(hudMuteTargetPath ? [hudMuteMenuItem(hudMuteTargetPath, accountHudMute, ctxMenu.msg.username)] : []),
              ...(canChangeGlobalHudMute ? [hudMuteMenuItem(GLOBAL_HUD_MUTE_PATH, globalHudMute, 'everyone')] : []),
              // Admin-only: view user profile with alias history.
              ...(!isPublicMode && isAdmin && ctxMenu.msg.userId && ctxMenu.msg.userId !== 'system'
                  && ctxMenu.msg.source !== 'bot' && ctxMenu.msg.source !== 'system'
                ? [{ label: `View Profile`, action: () => {
                    setProfileModalFor({ userId: ctxMenu.msg.userId!, username: ctxMenu.msg.username });
                  }}]
                : []),
              // Guild invite — Officers and the Guild Master, for a user who is
              // not already in this guild (their tag would match ours).
              ...(!isPublicMode && myGuild && guildPerms.canInvite && ctxMenu.msg.userId && ctxMenu.msg.userId !== 'system'
                  && ctxMenu.msg.source !== 'bot' && ctxMenu.msg.source !== 'system'
                  && ctxMenu.msg.userId !== (user?.id ?? '')
                  && !(myGuild.tag && ctxMenu.msg.guildTag === myGuild.tag)
                ? [{ label: `Invite to ${myGuild.name}`, action: () => { void inviteToGuild(ctxMenu.msg.userId!, ctxMenu.msg.username); } }]
                : []),
            ].map((item: { label: string; action: () => void; disabled?: boolean }) => (
              <div
                key={item.label}
                aria-disabled={item.disabled}
                onMouseDown={e => {
                  e.stopPropagation();
                  if (item.disabled) return;
                  item.action();
                  setCtxMenu(null);
                }}
                onMouseEnter={e => {
                  e.currentTarget.style.background = hexAlpha(primaryColor, 0.12);
                }}
                style={{
                  padding: '5px 10px',
                  cursor: item.disabled ? 'default' : 'pointer',
                  opacity: item.disabled ? 0.5 : 1,
                  color: primaryColor,
                  letterSpacing: '0.04em',
                }}
                onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
              >
                {item.label}
              </div>
            ))}
          </div>,
          document.body
        )}

      </div>

      {/* ── Server member list panel ── */}
      {legacyServerRosterActive && !adminFeedActive && (
        <div style={{
          width: '180px',
          flexShrink: 0,
          minHeight: 0,
          background: bgRgba,
          border: `1px solid ${borderRgba}`,
          borderLeft: 'none',
          fontFamily: theme.fontFamily,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          position: 'relative',
        }}>
          <div style={{
            height: '22px',
            background: chromeRgba,
            display: 'flex', alignItems: 'center', padding: '0 6px',
            borderBottom: `1px solid ${borderRgba}`, flexShrink: 0,
          }}>
            <span style={{ fontSize: '8px', color: hexAlpha(theme.secondaryColor, 0.7), letterSpacing: '1px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {'\u2588'} {allPlayers !== null
                ? `${allPlayers.length}/24 PLAYERS · ${totalChatMod} CHATMOD`
                : `${totalChatMod} CHATMOD ON SERVER`}
            </span>
          </div>

          <div className="fcm-scrollbar" style={{ flex: 1, overflowY: 'auto', scrollbarWidth: 'thin' }}>
            {serverMembers.length === 0 ? (
              <div style={{
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                height: '100%', padding: '8px',
                color: hexAlpha(theme.secondaryColor, 0.38), fontSize: '8px', textAlign: 'center',
              }}>
                No players detected
              </div>
            ) : (
              serverMembers.map(member => (
                <div key={member.id} style={{
                  display: 'flex', alignItems: 'center', gap: '6px',
                  padding: '4px 6px',
                  borderBottom: `1px solid ${hexAlpha(primaryColor, 0.08)}`,
                }}>
                  <div style={{
                    width: '20px', height: '20px', borderRadius: '50%', flexShrink: 0,
                    background: hexAlpha(primaryColor, 0.1),
                    border: `1px solid ${hexAlpha(primaryColor, 0.3)}`,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: '8px', color: primaryColor, fontWeight: 'bold',
                  }}>
                    {(member.username || '?')[0].toUpperCase()}
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{
                      fontSize: '8px', color: primaryColor, fontWeight: 'bold',
                      whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                    }}>
                      {member.username}
                    </div>
                    {member.discordUsername && (
                      <div style={{
                        fontSize: '7px', color: dimText,
                        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                      }}>
                        {member.discordUsername}
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          <div style={{
            height: '16px', padding: '0 6px', display: 'flex', alignItems: 'center',
            borderTop: `1px solid ${borderRgba}`, flexShrink: 0,
            fontSize: '7px', color: hexAlpha(theme.secondaryColor, 0.35), letterSpacing: '0.5px',
          }}>
            updates every 10s
          </div>

          {showScanlines && (
            <div style={{
              position: 'absolute', inset: 0, pointerEvents: 'none',
              background: 'repeating-linear-gradient(0deg, transparent, transparent 1px, rgba(0,0,0,0.06) 1px, rgba(0,0,0,0.06) 2px)',
            }} />
          )}
        </div>
      )}

      {/* ── Transient action toast (non-focus-stealing; replaces native alert) ── */}
      {actionToast && createPortal(
        <GuildErrorBoundary fallback={null}>
          <div style={{
            position: 'fixed', bottom: '20px', left: '50%', transform: 'translateX(-50%)',
            zIndex: 10003, pointerEvents: 'none',
            background: menuBgColor(theme, chromeBgAlpha, 1.5),
            border: `1px solid ${actionToast.kind === 'err' ? hexAlpha('#ff5a5a', 0.7) : hexAlpha(primaryColor, 0.5)}`,
            color: actionToast.kind === 'err' ? '#ff8a8a' : primaryColor,
            fontFamily: theme.fontFamily, fontSize: '11px', letterSpacing: '0.04em',
            padding: '8px 14px', maxWidth: '320px', textAlign: 'center',
            boxShadow: `0 0 16px ${hexAlpha(primaryColor, 0.08)}`,
          }}>{actionToast.text}</div>
        </GuildErrorBoundary>,
        document.body
      )}

      {/* ── Guild invite toasts (non-focus-stealing) ── */}
      {!isPublicMode && guildInviteToasts.length > 0 && createPortal(
        <GuildErrorBoundary fallback={null}>
        <div style={{
          position: 'fixed', bottom: '20px', right: '20px',
          display: 'flex', flexDirection: 'column', gap: '8px',
          zIndex: 10002,
          // CRITICAL: container must never capture mouse — only buttons inside do.
          pointerEvents: 'none',
        }}>
          {guildInviteToasts.map(inv => (
            <div key={inv.id} data-testid="guild-invite-toast" style={{
              background: menuBgColor(theme, chromeBgAlpha, 1.5),
              border: `1px solid ${hexAlpha(primaryColor, 0.5)}`,
              color: primaryColor,
              fontFamily: theme.fontFamily,
              padding: '10px 12px',
              maxWidth: '280px',
              boxShadow: `0 0 16px ${hexAlpha(primaryColor, 0.08)}`,
              pointerEvents: 'none', // container stays click-through
            }}>
              <div style={{ fontSize: '11px', fontWeight: 'bold', marginBottom: '4px', letterSpacing: '0.08em' }}>
                GUILD INVITE
              </div>
              <div style={{ fontSize: '10px', marginBottom: '8px', opacity: 0.85 }}>
                <strong>{inv.inviterName}</strong> invited you to{' '}
                <GuildChip tag={inv.guildTag} color={inv.guildColor} fallbackColor={primaryColor} />
                <strong>{inv.guildName}</strong>
              </div>
              <div style={{ display: 'flex', gap: '6px', pointerEvents: 'none' }}>
                <button
                  onClick={() => void respondToGuildInvite(inv, 'accept')}
                  style={{
                    pointerEvents: 'auto', // ONLY buttons are interactive
                    padding: '3px 10px', fontSize: '10px', fontWeight: 'bold',
                    background: hexAlpha(primaryColor, 0.2),
                    border: `1px solid ${hexAlpha(primaryColor, 0.6)}`,
                    color: primaryColor, cursor: 'pointer', fontFamily: theme.fontFamily,
                  }}
                >ACCEPT</button>
                <button
                  onClick={() => void respondToGuildInvite(inv, 'decline')}
                  style={{
                    pointerEvents: 'auto',
                    padding: '3px 10px', fontSize: '10px',
                    background: 'transparent',
                    border: `1px solid ${hexAlpha(primaryColor, 0.3)}`,
                    color: hexAlpha(primaryColor, 0.6), cursor: 'pointer', fontFamily: theme.fontFamily,
                  }}
                >DECLINE</button>
              </div>
            </div>
          ))}
        </div>
        </GuildErrorBoundary>,
        document.body
      )}

      {moderationEnabled && serverMuteMenu && createPortal(
        <div onClick={() => setServerMuteMenu(null)} onContextMenu={e => { e.preventDefault(); setServerMuteMenu(null); }} style={{ position: 'fixed', inset: 0, zIndex: 100002 }}>
          <div role="menu" aria-label={serverMuteMenu.label} onClick={e => e.stopPropagation()} onKeyDown={e => { if (e.key === 'Escape') setServerMuteMenu(null); }}
            style={{ position: 'absolute', left: Math.max(0, Math.min(serverMuteMenu.x, window.innerWidth - 210)), top: Math.max(0, Math.min(serverMuteMenu.y, window.innerHeight - 70)), background: theme.inputBgColor, color: primaryColor, border: `1px solid ${primaryColor}`, padding: 8 }}>
            <button autoFocus role="menuitem" onClick={() => toggleServerMute(serverMuteMenu.channelId)}>{mutedServerRooms.includes(serverMuteMenu.channelId) ? 'Unmute this server' : 'Mute this server'}</button>
          </div>
        </div>, document.body)}
      {overlayShell && preferenceScope && subtabMenu?.scope === preferenceScope && createPortal(
        <div onPointerDown={() => setSubtabMenu(null)} style={{ position: 'fixed', inset: 0, zIndex: 100000 }}>
          <div role="menu" aria-label="Channel actions" onPointerDown={e => e.stopPropagation()}
            onKeyDown={e => {
              if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
              e.preventDefault();
              const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
              const index = items.findIndex(item => item === document.activeElement);
              const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
              items[next]?.focus();
            }}
            style={{ position: 'absolute', left: Math.max(0, Math.min(subtabMenu.x, window.innerWidth - 210)), top: Math.max(0, Math.min(subtabMenu.y, window.innerHeight - 220)), background: '#151515', color: primaryColor, border: `1px solid ${primaryColor}`, padding: 8, display: 'grid', gap: 5, width: 190 }}>
            {(() => {
              const tab = preferenceTabs.find(t => t.id === subtabMenu.id);
              if (!tab) return null;
              const parent = mainChannels.find(c => c.children?.some(t => t.id === tab.id));
              const siblings = parent?.children ?? [];
              const visible = siblings.filter(t => !tabLayout.prefs.hidden.includes(tabKey(t.id)));
              const index = visible.findIndex(t => t.id === tab.id);
              return <>
                {moderationEnabled && tab.id.startsWith('server:') && <button role="menuitem" onClick={() => { toggleServerMute(tab.id); setSubtabMenu(null); }}>{mutedServerRooms.includes(tab.id) ? 'Unmute this server' : 'Mute this server'}</button>}
                <button role="menuitem" autoFocus onClick={() => { tabLayout.update(hideTab(tabLayout.prefs, tab, preferenceTabs)); setSubtabMenu(null); }}>Hide channel</button>
                <button role="menuitem" onClick={() => { tabLayout.update({ ...tabLayout.prefs, defaultKey: tabKey(tab.id) }); setSubtabMenu(null); }}>Set as default</button>
                {([-1, 1] as const).map(direction => <button role="menuitem" key={direction} disabled={!visible[index + direction]} onClick={() => {
                  const target = visible[index + direction];
                  if (parent && target) tabLayout.update(moveTab(tabLayout.prefs, parent.id, siblings, tabKey(tab.id), tabKey(target.id)));
                  setSubtabMenu(null);
                }}>Move {direction < 0 ? 'left' : 'right'}</button>)}
                <button role="menuitem" onClick={() => { setSubtabMenu(null); setSubtabSettings(true); }}>Channel layout settings</button>
              </>;
            })()}
          </div>
        </div>, document.body)}
      {overlayShell && preferenceScope && subtabSettings && createPortal(
        <div onClick={() => setSubtabSettings(false)} style={{ position: 'fixed', inset: 0, zIndex: 100001, background: '#0008', display: 'grid', placeItems: 'center' }}>
          <section role="dialog" aria-modal="true" aria-label="Channel layout" onClick={e => e.stopPropagation()} style={{ background: '#151515', color: primaryColor, padding: 16, maxHeight: '80vh', overflowY: 'auto', width: 'min(360px, 90vw)', border: `1px solid ${primaryColor}` }}>
            <h3>Channel layout</h3>
            {moderationEnabled && mutedServerRooms.length > 0 && <fieldset><legend>Muted Server rooms</legend>
              {mutedServerRooms.map(id => <div key={id}><span>{serverRoomLabel(true, id, bridgeState.status === 'ready' ? bridgeState.channelId : null, roomMutes.labels[id] ?? [...moderatorRows, ...moderatorHistoryPage].find(row => row.channelId === id)?.serverDisplayId)}</span> <button onClick={() => toggleServerMute(id)}>Unmute</button></div>)}
            </fieldset>}
            <p>Hidden channels are excluded from the combined feed. Layout is saved for this account on this device.</p>
            <p>Default: {tabLayout.prefs.defaultKey === 'server' ? 'Server (when available)' : preferenceTabs.find(t => tabKey(t.id) === tabLayout.prefs.defaultKey)?.name ?? 'General / first visible channel'}</p>
            <label>Default channel <select aria-label="Default channel" value={tabLayout.prefs.defaultKey ?? ''} onChange={e => {
              const key = e.target.value;
              tabLayout.update({ ...tabLayout.prefs, defaultKey: key || null, hidden: tabLayout.prefs.hidden.filter(k => k !== key) });
            }}>
              <option value="">General / first visible channel</option>
              {preferenceTabs.filter(t => tabKey(t.id) !== 'server').map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
              <option value="server">Server (when available)</option>
            </select></label>
            <fieldset><legend>Visible channels</legend>
              {[...preferenceTabs.filter(t => tabKey(t.id) !== 'server'), { id: 'server:preference', name: 'Server' }].map(tab => {
                const key = tabKey(tab.id);
                return <label key={key} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 32 }}><input type="checkbox" style={{ margin: 0, flexShrink: 0, width: 16, height: 16 }} checked={!tabLayout.prefs.hidden.includes(key)} onChange={e => {
                  tabLayout.update(e.target.checked ? { ...tabLayout.prefs, hidden: tabLayout.prefs.hidden.filter(k => k !== key) } : hideTab(tabLayout.prefs, tab, preferenceTabs));
                }} />{tab.name}</label>;
              })}
            </fieldset>
            {tabLayout.prefs.hidden.filter(key => key !== 'server' && !preferenceTabs.some(t => tabKey(t.id) === key)).map(key => <div key={key}><button onClick={() => tabLayout.update({ ...tabLayout.prefs, hidden: tabLayout.prefs.hidden.filter(k => k !== key) })}>Restore unavailable channel</button></div>)}
            <button onClick={() => { setActiveSubId(activeMainId); setSubtabSettings(false); }}>Open combined feed</button>
            <button onClick={() => tabLayout.update(emptyTabPreferences())}>Reset layout and defaults</button>
            <button autoFocus onClick={() => setSubtabSettings(false)}>Close</button>
          </section>
        </div>, document.body)}
      {/* ── Wiki panel ── */}
      {/* ── Settings modal — portalled to body so position:fixed escapes overflow:hidden ── */}
      {settingsOpen && createPortal(
        <SettingsModal
          settings={settings}
          theme={theme}
          onChange={patchSettings}
          onClose={() => setSettingsOpen(false)}
          selfAvatarUrl={user?.avatarUrl ?? null}
          selfName={user?.fo76Name || user?.discordDisplayName || user?.username}
          onBlockChange={refreshBlocked}
          hideShellSliders={!!overlayShell}
          chromeBgAlpha={chromeBgAlpha}
          isMod={isMod && !isPublicMode}
          guilds={knownGuildList}
        />,
        document.body
      )}

      {/* ── Standalone Blocked-Users modal (overlay shell-settings entry) ── */}
      {blockManagerOpen && createPortal(
        <BlockManagerModal
          theme={theme}
          onClose={() => setBlockManagerOpen(false)}
          onBlockChange={refreshBlocked}
          chromeBgAlpha={chromeBgAlpha}
        />,
        document.body
      )}

      {/* ── Moderation modal ── */}
      {modModal && (
        <ModerationModal
          action={modModal.action}
          target={modModal.target}
          onConfirm={executeModAction}
          onCancel={() => { setModModal(null); setModError(null); }}
          loading={modLoading}
          error={modError}
          primaryColor={primaryColor}
          theme={theme}
        />
      )}

      {/* ── In-app image lightbox ── */}
      {lightboxUrl && createPortal(
        <div
          onMouseDown={() => setLightboxUrl(null)}
          onKeyDown={e => { if (e.key === 'Escape') setLightboxUrl(null); }}
          tabIndex={-1}
          style={{
            position: 'fixed', inset: 0, zIndex: 20000,
            background: 'rgba(0,0,0,0.88)',
            // Electron body{display:inline} quirk — need explicit display:flex here.
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            cursor: 'zoom-out',
          }}
        >
          <img
            src={lightboxUrl}
            alt=""
            onMouseDown={e => e.stopPropagation()}
            style={{
              maxWidth: '90vw', maxHeight: '90vh',
              objectFit: 'contain',
              border: `1px solid ${hexAlpha(primaryColor, 0.3)}`,
              boxShadow: `0 0 40px rgba(0,0,0,0.8)`,
              cursor: 'default',
              display: 'block',
            }}
          />
          <button
            onMouseDown={e => { e.stopPropagation(); setLightboxUrl(null); }}
            style={{
              position: 'absolute', top: '16px', right: '20px',
              minHeight: 0, boxSizing: 'border-box',
              background: 'rgba(0,0,0,0.6)', border: `1px solid ${hexAlpha(primaryColor, 0.5)}`,
              color: primaryColor, fontSize: '18px', lineHeight: 1,
              width: '32px', height: '32px',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              cursor: 'pointer', fontFamily: theme.fontFamily,
            }}
          >✕</button>
        </div>,
        document.body
      )}
    </div>
  );
}

// ── Tiny inline mod button ──────────────────────────────────────────────────
function ModBtn({ label, color, onClick }: { label: string; color: string; onClick: () => void }) {
  return (
    <button onClick={onClick} style={{
      padding: '0 3px', fontSize: '7px', lineHeight: '14px', fontWeight: 'bold',
      background: 'transparent', border: `1px solid ${color}40`, color,
      cursor: 'pointer', fontFamily: 'inherit',
    }}>
      {label}
    </button>
  );
}

// ── Moderation modal ────────────────────────────────────────────────────────
function ModerationModal({ action, target, onConfirm, onCancel, loading, error, primaryColor, theme }: {
  action: string; target: ChatMessage;
  onConfirm: (body: any) => void; onCancel: () => void;
  loading: boolean; error: string | null;
  primaryColor: string; theme: WebTheme;
}) {
  const [reason, setReason] = useState('');
  const [duration, setDuration] = useState(60);
  const bgRgba = hexToRgba(theme.backgroundColor, Math.min(1, theme.bgAlpha * 1.6));
  const border = hexAlpha(primaryColor, 0.3);

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100,
    }} onClick={onCancel}>
      <div onClick={e => e.stopPropagation()} style={{
        background: bgRgba, border: `1px solid ${border}`,
        padding: '16px', minWidth: '300px', fontFamily: theme.fontFamily,
      }}>
        <div style={{ fontSize: '13px', color: primaryColor, marginBottom: '12px', fontWeight: 'bold' }}>
          {action.toUpperCase()} — {target.username}
        </div>
        <div style={{ fontSize: '10px', color: hexAlpha(theme.secondaryColor, 0.6), marginBottom: '8px' }}>
          "{target.content}"
        </div>

        {action === 'mute' && (
          <div style={{ marginBottom: '8px' }}>
            <label style={{ fontSize: '10px', color: primaryColor, display: 'block', marginBottom: '4px' }}>Duration</label>
            <select value={duration} onChange={e => setDuration(Number(e.target.value))} style={{
              background: hexToRgba(theme.inputBgColor, theme.inputAlpha),
              color: theme.textColor, border: `1px solid ${border}`,
              padding: '4px', fontSize: '10px', width: '100%', fontFamily: theme.fontFamily,
            }}>
              {MUTE_DURATIONS.map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
            </select>
          </div>
        )}

        {(action === 'mute' || action === 'ban') && (
          <div style={{ marginBottom: '8px' }}>
            <label style={{ fontSize: '10px', color: primaryColor, display: 'block', marginBottom: '4px' }}>Reason</label>
            <input value={reason} onChange={e => setReason(e.target.value)}
              placeholder="Optional reason..."
              style={{
                background: hexToRgba(theme.inputBgColor, theme.inputAlpha),
                color: theme.textColor, border: `1px solid ${border}`,
                padding: '4px 8px', fontSize: '10px', width: '100%',
                fontFamily: theme.fontFamily, outline: 'none', boxSizing: 'border-box',
              }}
            />
          </div>
        )}

        {error && <div style={{ color: '#FF4444', fontSize: '10px', marginBottom: '8px' }}>{error}</div>}

        <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
          <button onClick={onCancel} style={{
            background: 'transparent', border: `1px solid ${border}`,
            color: hexAlpha(theme.secondaryColor, 0.7), padding: '5px 14px',
            fontSize: '10px', cursor: 'pointer', fontFamily: theme.fontFamily,
          }}>CANCEL</button>
          <button
            onClick={() => onConfirm({ reason, duration })}
            disabled={loading}
            style={{
              background: hexAlpha(primaryColor, 0.15), border: `1px solid ${hexAlpha(primaryColor, 0.5)}`,
              color: primaryColor, padding: '5px 14px', fontSize: '10px',
              cursor: loading ? 'not-allowed' : 'pointer', fontFamily: theme.fontFamily,
            }}
          >
            {loading ? '...' : 'CONFIRM'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Mute modal — moderator picks duration + category + reason. POSTs
// /api/moderation/mutes. Discord timeout is propagated server-side
// when the target has a linked Discord ID (capped at 28d).
// ─────────────────────────────────────────────────────────────────────────────
const MUTE_PRESETS: Array<{ label: string; minutes: number }> = [
  { label: '1h',  minutes: 60 },
  { label: '6h',  minutes: 360 },
  { label: '24h', minutes: 1440 },
  { label: '3d',  minutes: 4320 },
  { label: '7d',  minutes: 10080 },
  { label: '30d', minutes: 43200 },
];
const MUTE_CATEGORIES = ['Harassment', 'HateSpeech', 'Spam', 'Cheating', 'NSFW', 'Threats', 'Doxxing', 'Other'];

function MuteModal({
  target, onClose, primaryColor, chromeColor, fontFamily,
}: {
  target: { userId: string; username: string };
  onClose: () => void;
  primaryColor: string;
  chromeColor: string;
  fontFamily: string;
}) {
  const [minutes, setMinutes] = React.useState<number>(60);
  const [category, setCategory] = React.useState<string>('Spam');
  const [reason, setReason] = React.useState<string>('');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);

  async function submit() {
    if (!reason.trim()) { setErr('Reason required.'); return; }
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch('/api/moderation/mutes', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: target.userId, durationMinutes: minutes, category, reason }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.detail || `HTTP ${res.status}`);
      }
      onClose();
    } catch (e: any) {
      setErr(e.message);
    } finally { setBusy(false); }
  }

  return (
    <div onMouseDown={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div onMouseDown={e => e.stopPropagation()} style={{ background: chromeColor, border: `1px solid ${primaryColor}`, fontFamily, color: primaryColor, padding: '16px', minWidth: '340px', maxWidth: '90vw' }}>
        <div style={{ fontSize: '14px', fontWeight: 'bold', marginBottom: '12px' }}>Mute {target.username}</div>
        <div style={{ marginBottom: '12px' }}>
          <div style={{ fontSize: '10px', letterSpacing: '0.08em', opacity: 0.7, marginBottom: '4px' }}>DURATION</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginBottom: '6px' }}>
            {MUTE_PRESETS.map(p => (
              <button key={p.label} onClick={() => setMinutes(p.minutes)} style={{
                padding: '3px 10px', fontSize: '12px', fontFamily,
                border: `1px solid ${primaryColor}`, background: minutes === p.minutes ? primaryColor : 'transparent', color: minutes === p.minutes ? chromeColor : primaryColor,
                cursor: 'pointer',
              }}>{p.label}</button>
            ))}
          </div>
          <input type="number" min="1" max="43200" value={minutes} onChange={e => setMinutes(parseInt(e.target.value, 10) || 0)} style={{ width: '100px', background: 'transparent', color: primaryColor, border: `1px solid ${primaryColor}`, padding: '2px 4px', fontFamily }} /> <span style={{ fontSize: '11px', opacity: 0.7 }}>minutes (max 43200 = 30 days)</span>
        </div>
        <div style={{ marginBottom: '12px' }}>
          <div style={{ fontSize: '10px', letterSpacing: '0.08em', opacity: 0.7, marginBottom: '4px' }}>CATEGORY</div>
          <select value={category} onChange={e => setCategory(e.target.value)} style={{ width: '100%', background: 'transparent', color: primaryColor, border: `1px solid ${primaryColor}`, padding: '2px 4px', fontFamily }}>
            {MUTE_CATEGORIES.map(c => <option key={c} value={c} style={{ background: chromeColor }}>{c}</option>)}
          </select>
        </div>
        <div style={{ marginBottom: '12px' }}>
          <div style={{ fontSize: '10px', letterSpacing: '0.08em', opacity: 0.7, marginBottom: '4px' }}>REASON (required, public in #general)</div>
          <textarea value={reason} onChange={e => setReason(e.target.value)} rows={2} style={{ width: '100%', background: 'transparent', color: primaryColor, border: `1px solid ${primaryColor}`, padding: '2px 4px', fontFamily, resize: 'vertical' }} maxLength={500} />
        </div>
        {minutes > 28 * 1440 && <div style={{ fontSize: '11px', opacity: 0.7, marginBottom: '8px' }}>Note: Discord timeout caps at 28d. Overlay mute continues for the full duration.</div>}
        {err && <div style={{ color: '#FF6060', fontSize: '12px', marginBottom: '8px' }}>{err}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
          <button onClick={onClose} disabled={busy} style={{ padding: '4px 12px', background: 'transparent', color: primaryColor, border: `1px solid ${primaryColor}`, fontFamily, cursor: 'pointer' }}>CANCEL</button>
          <button onClick={submit} disabled={busy || !reason.trim()} style={{ padding: '4px 12px', background: primaryColor, color: chromeColor, border: `1px solid ${primaryColor}`, fontFamily, cursor: 'pointer', fontWeight: 'bold' }}>{busy ? 'MUTING…' : 'CONFIRM MUTE'}</button>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Kick modal — short required reason. Backend rejects empty reason. Always
// 5-minute cooldown; the bot disconnects the WS and the next reconnect bounces
// for 5 min with KICK_COOLDOWN:<seconds> in the close-reason.
// ─────────────────────────────────────────────────────────────────────────────
function KickModal({
  target, onClose, primaryColor, chromeColor, fontFamily,
}: {
  target: { userId: string; username: string };
  onClose: () => void;
  primaryColor: string;
  chromeColor: string;
  fontFamily: string;
}) {
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);

  async function submit() {
    if (!reason.trim()) { setErr('Reason required.'); return; }
    setBusy(true); setErr(null);
    try {
      const res = await fetch('/api/moderation/kicks', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: target.userId, reason }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.detail || `HTTP ${res.status}`);
      }
      onClose();
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  }

  return (
    <div onMouseDown={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div onMouseDown={e => e.stopPropagation()} style={{ background: chromeColor, border: `1px solid ${primaryColor}`, fontFamily, color: primaryColor, padding: '16px', minWidth: '340px', maxWidth: '90vw' }}>
        <div style={{ fontSize: '14px', fontWeight: 'bold', marginBottom: '4px' }}>Kick {target.username}</div>
        <div style={{ fontSize: '11px', opacity: 0.7, marginBottom: '12px' }}>5-minute reconnect cooldown · public in #general</div>
        <div style={{ fontSize: '10px', letterSpacing: '0.08em', opacity: 0.7, marginBottom: '4px' }}>REASON (required)</div>
        <textarea value={reason} onChange={e => setReason(e.target.value)} rows={2} maxLength={300} autoFocus
          style={{ width: '100%', background: 'transparent', color: primaryColor, border: `1px solid ${primaryColor}`, padding: '2px 4px', fontFamily, resize: 'vertical' }} />
        {err && <div style={{ color: '#FF6060', fontSize: '12px', marginTop: '6px' }}>{err}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px' }}>
          <button onClick={onClose} disabled={busy} style={{ padding: '4px 12px', background: 'transparent', color: primaryColor, border: `1px solid ${primaryColor}`, fontFamily, cursor: 'pointer' }}>CANCEL</button>
          <button onClick={submit} disabled={busy || !reason.trim()} style={{ padding: '4px 12px', background: primaryColor, color: chromeColor, border: `1px solid ${primaryColor}`, fontFamily, cursor: 'pointer', fontWeight: 'bold' }}>{busy ? 'KICKING…' : 'CONFIRM KICK'}</button>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// UserProfileModal — admin-only. Shows a user's current display name and their
// previous aliases fetched from GET /api/users/:userId/aliases.
// ─────────────────────────────────────────────────────────────────────────────
function UserProfileModal({
  target, onClose, primaryColor, chromeColor, fontFamily,
}: {
  target: { userId: string; username: string };
  onClose: () => void;
  primaryColor: string;
  chromeColor: string;
  fontFamily: string;
}) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['user-aliases', target.userId],
    queryFn: () => api.get<{ aliases: { alias: string; createdAt: string }[] }>(
      `/api/users/${encodeURIComponent(target.userId)}/aliases`
    ),
    staleTime: 60_000,
  });

  const aliases = data?.aliases ?? [];

  return (
    <div onMouseDown={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div onMouseDown={e => e.stopPropagation()} style={{ background: chromeColor, border: `1px solid ${primaryColor}`, fontFamily, color: primaryColor, padding: '16px', minWidth: '300px', maxWidth: '90vw' }}>
        <div style={{ fontSize: '10px', letterSpacing: '0.12em', opacity: 0.6, marginBottom: '4px' }}>USER PROFILE</div>
        <div style={{ fontSize: '15px', fontWeight: 'bold', marginBottom: '14px', borderBottom: `1px solid ${primaryColor}`, paddingBottom: '8px' }}>
          {target.username}
        </div>
        <div style={{ fontSize: '10px', letterSpacing: '0.08em', opacity: 0.7, marginBottom: '6px' }}>PREVIOUS ALIASES</div>
        {isLoading && (
          <div style={{ fontSize: '12px', opacity: 0.6, marginBottom: '10px' }}>Loading…</div>
        )}
        {isError && (
          <div style={{ fontSize: '12px', color: '#FF6060', marginBottom: '10px' }}>Failed to load aliases.</div>
        )}
        {!isLoading && !isError && aliases.length === 0 && (
          <div style={{ fontSize: '12px', opacity: 0.6, marginBottom: '10px' }}>No previous aliases.</div>
        )}
        {!isLoading && !isError && aliases.length > 0 && (
          <ul style={{ margin: '0 0 12px 0', padding: '0', listStyle: 'none' }}>
            {aliases.map((a, i) => (
              <li key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: '16px', fontSize: '12px', padding: '3px 0', borderBottom: `1px solid ${primaryColor}22` }}>
                <span>{a.alias}</span>
                <span style={{ opacity: 0.5, fontSize: '11px', whiteSpace: 'nowrap' }}>
                  {new Date(a.createdAt).toLocaleDateString()}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button onClick={onClose} style={{ padding: '4px 12px', background: 'transparent', color: primaryColor, border: `1px solid ${primaryColor}`, fontFamily, cursor: 'pointer' }}>CLOSE</button>
        </div>
      </div>
    </div>
  );
}
