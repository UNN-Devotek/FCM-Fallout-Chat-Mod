import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  findTheme,
  getOverlayShell,
  isProdRelayHost,
  resolveAvatarUrl,
  resolveMediaUrl,
  banFormUrl,
  hexToRgba,
  hexAlpha,
  menuBgColor,
  loadSettings,
  saveSettings,
  truncateUrl,
  classifyMedia,
  splitParts,
  discordEmojiAssetUrls,
  splitMentions,
  contentMentionsName,
  contentMatchesKeyword,
  shouldPlayNotifySound,
  NOTIFY_SOUND_MIN_GAP_MS,
  messageTriggersNotify,
  hudOpenUrlFromFrame,
  backoffDelay,
  nextTicketRetryDelay,
  isAuthTerminal,
  channelTag,
  isPrivilegedRole,
  isGuildMutedForModerator,
  shouldShowInMainFeed,
  formatMessageTimestamp,
  hiddenChannelIdSet,
  mergeHistoryMessages,
  computeMainTabCutout,
  shouldForceReconnectOnVisible,
  buildRichHtmlImpl,
  escapeHtmlAttr,
  serializeRichContent,
  getRichSelectionOffsets,
  placeRichCaretAtOffset,
  insertTokenIntoText,
  resolveExternalSetCaret,
  isNearBottom,
  STICK_TO_BOTTOM_THRESHOLD,
  buildMentionInsert,
  BUILTIN_FORMS,
  canEditOwnMessage,
  resolveSharedCardChannelId,
} from '../ChatOverlay';

describe('hudOpenUrlFromFrame', () => {
  it('accepts HTTP links only for the Electron overlay shell', () => {
    const frame = { type: 'hud:open-url', payload: { url: 'https://example.com/path' } };
    expect(hudOpenUrlFromFrame(frame, true)).toBe('https://example.com/path');
    expect(hudOpenUrlFromFrame(frame, false)).toBeNull();
    expect(hudOpenUrlFromFrame({ type: 'hud:open-url', payload: { url: 'javascript:alert(1)' } }, true)).toBeNull();
    expect(hudOpenUrlFromFrame({ type: 'hud:open-url', payload: { url: 'https://user:pass@example.com' } }, true)).toBeNull();
  });
});

describe('resolveSharedCardChannelId', () => {
  it('reopens a shared card in the channel that owns the clicked message', () => {
    expect(resolveSharedCardChannelId('child-channel', 'parent-feed')).toBe('child-channel');
  });

  it('falls back to the active channel when a legacy card has no message channel', () => {
    expect(resolveSharedCardChannelId('', 'active-channel')).toBe('active-channel');
  });
});

describe('canEditOwnMessage', () => {
  const own = { id: 'message-1', userId: 'user-1', source: 'game' };

  it('allows an authenticated owner to edit ordinary, guild-routed, and private messages', () => {
    expect(canEditOwnMessage(own, 'user-1')).toBe(true);
    expect(canEditOwnMessage({ ...own, source: 'guild' }, 'user-1')).toBe(true);
    expect(canEditOwnMessage({ ...own, source: 'pm' }, 'user-1')).toBe(true);
  });

  it('rejects other users, read-only mode, and system-authored messages', () => {
    expect(canEditOwnMessage(own, 'user-2')).toBe(false);
    expect(canEditOwnMessage(own, null)).toBe(false);
    expect(canEditOwnMessage(own, 'user-1', true)).toBe(false);
    for (const source of ['bot', 'system', 'server']) {
      expect(canEditOwnMessage({ ...own, source }, 'user-1')).toBe(false);
    }
  });
});

// ── isProdRelayHost (drives the footer [DEV] indicator) ──────────────────────
describe('isProdRelayHost', () => {
  it('treats the prod host (and www) as prod — no [DEV]', () => {
    expect(isProdRelayHost('falloutchatmod.com')).toBe(true);
    expect(isProdRelayHost('www.falloutchatmod.com')).toBe(true);
    expect(isProdRelayHost('FalloutChatMod.com')).toBe(true);      // case-insensitive
    expect(isProdRelayHost('falloutchatmod.com:443')).toBe(true);  // port ignored
  });

  it('treats dev / staging / localhost as NON-prod — shows [DEV]', () => {
    expect(isProdRelayHost('dev.falloutchatmod.com')).toBe(false);
    expect(isProdRelayHost('staging.falloutchatmod.com')).toBe(false);
    expect(isProdRelayHost('localhost:7177')).toBe(false);
    expect(isProdRelayHost('127.0.0.1:7177')).toBe(false);
  });

  it('treats unknown/empty host as non-prod-positive=false (caller guards on presence)', () => {
    expect(isProdRelayHost('')).toBe(false);
    expect(isProdRelayHost(null)).toBe(false);
    expect(isProdRelayHost(undefined)).toBe(false);
  });
});

describe('slash-command built-ins', () => {
  it('includes /online in the built-in autocomplete command list', () => {
    expect(BUILTIN_FORMS.some((cmd) => cmd.trigger === '/online')).toBe(true);
  });
});

describe('Discord custom emoji assets', () => {
  it('uses Discord media as a fallback when the primary CDN is unavailable', () => {
    expect(discordEmojiAssetUrls('1509634313631699034', false)).toEqual({
      primary: 'https://cdn.discordapp.com/emojis/1509634313631699034.png',
      fallback: 'https://media.discordapp.net/emojis/1509634313631699034.png',
    });
  });

  it('preserves the animated WebP form on both CDN hosts', () => {
    expect(discordEmojiAssetUrls('1509628309871526022', true)).toEqual({
      primary: 'https://cdn.discordapp.com/emojis/1509628309871526022.webp?animated=true',
      fallback: 'https://media.discordapp.net/emojis/1509628309871526022.webp?animated=true',
    });
  });
});

// ── findTheme ───────────────────────────────────────────────────────────────
describe('findTheme', () => {
  it('returns the matching theme by id', () => {
    expect(findTheme('vault-tec-green').displayName).toBe('Vault-Tec Green');
    expect(findTheme('amber').id).toBe('amber');
  });

  it('falls back to the first theme for an unknown id', () => {
    expect(findTheme('does-not-exist').id).toBe('fo76-wasteland');
    expect(findTheme('').id).toBe('fo76-wasteland');
  });
});

// ── getOverlayShell ─────────────────────────────────────────────────────────
describe('getOverlayShell', () => {
  afterEach(() => {
    delete (window as unknown as { __FCM_OVERLAY_SHELL__?: unknown }).__FCM_OVERLAY_SHELL__;
  });

  it('returns null when the global is not set', () => {
    expect(getOverlayShell()).toBeNull();
  });

  it('returns the shell object when present', () => {
    const shell = { title: 'X', relayBase: 'https://relay.example.com' };
    (window as unknown as { __FCM_OVERLAY_SHELL__?: unknown }).__FCM_OVERLAY_SHELL__ = shell;
    expect(getOverlayShell()).toBe(shell);
  });
});

// ── resolveAvatarUrl ────────────────────────────────────────────────────────
describe('resolveAvatarUrl', () => {
  afterEach(() => {
    delete (window as unknown as { __FCM_OVERLAY_SHELL__?: unknown }).__FCM_OVERLAY_SHELL__;
  });

  it('returns null for null/undefined/empty', () => {
    expect(resolveAvatarUrl(null)).toBeNull();
    expect(resolveAvatarUrl(undefined)).toBeNull();
    expect(resolveAvatarUrl('')).toBeNull();
  });

  it('returns absolute URLs unchanged', () => {
    expect(resolveAvatarUrl('https://cdn.discord.com/a.png')).toBe('https://cdn.discord.com/a.png');
    expect(resolveAvatarUrl('HTTP://x.com/a.png')).toBe('HTTP://x.com/a.png');
  });

  it('returns relative path as-is on the website (no shell)', () => {
    expect(resolveAvatarUrl('/avatars/123')).toBe('/avatars/123');
  });

  it('prefixes relayBase without doubling the slash when shell present', () => {
    (window as unknown as { __FCM_OVERLAY_SHELL__?: unknown }).__FCM_OVERLAY_SHELL__ = {
      title: 'x', relayBase: 'https://relay.example.com/',
    };
    expect(resolveAvatarUrl('/avatars/123')).toBe('https://relay.example.com/avatars/123');
  });

  it('inserts a slash when path does not start with one', () => {
    (window as unknown as { __FCM_OVERLAY_SHELL__?: unknown }).__FCM_OVERLAY_SHELL__ = {
      title: 'x', relayBase: 'https://relay.example.com',
    };
    expect(resolveAvatarUrl('avatars/123')).toBe('https://relay.example.com/avatars/123');
  });

  it('returns relative as-is when shell present but no relayBase', () => {
    (window as unknown as { __FCM_OVERLAY_SHELL__?: unknown }).__FCM_OVERLAY_SHELL__ = { title: 'x' };
    expect(resolveAvatarUrl('/avatars/123')).toBe('/avatars/123');
  });
});

// ── resolveMediaUrl ─────────────────────────────────────────────────────────
describe('resolveMediaUrl', () => {
  afterEach(() => {
    delete (window as unknown as { __FCM_OVERLAY_SHELL__?: unknown }).__FCM_OVERLAY_SHELL__;
  });

  it('returns empty/absolute unchanged', () => {
    expect(resolveMediaUrl('')).toBe('');
    expect(resolveMediaUrl('https://x.com/p.png')).toBe('https://x.com/p.png');
  });

  it('returns relative path as-is without shell', () => {
    expect(resolveMediaUrl('/guild-emblems/9')).toBe('/guild-emblems/9');
  });

  it('prefixes relayBase when shell present', () => {
    (window as unknown as { __FCM_OVERLAY_SHELL__?: unknown }).__FCM_OVERLAY_SHELL__ = {
      title: 'x', relayBase: 'https://relay.example.com/',
    };
    expect(resolveMediaUrl('/guild-emblems/9')).toBe('https://relay.example.com/guild-emblems/9');
  });
});

// ── banFormUrl ──────────────────────────────────────────────────────────────
describe('banFormUrl', () => {
  afterEach(() => {
    delete (window as unknown as { __FCM_OVERLAY_SHELL__?: unknown }).__FCM_OVERLAY_SHELL__;
  });

  it('points the packaged overlay at the website ban form, not a file:// path', () => {
    (window as unknown as { __FCM_OVERLAY_SHELL__?: unknown }).__FCM_OVERLAY_SHELL__ = {
      title: 'x', relayBase: 'https://falloutchatmod.com',
    };
    expect(banFormUrl('86ea1899-fed2-45bf-b3c6-734d125f4d69', 'godagarah & co'))
      .toBe('https://falloutchatmod.com/moderation/bans/new?userId=86ea1899-fed2-45bf-b3c6-734d125f4d69&username=godagarah+%26+co');
  });

  it('stays same-origin on the website', () => {
    expect(banFormUrl('u1', 'Name')).toBe('/moderation/bans/new?userId=u1&username=Name');
  });
});

// ── hexToRgba / hexAlpha ────────────────────────────────────────────────────
describe('hexToRgba', () => {
  it('parses #RRGGBB and applies alpha', () => {
    expect(hexToRgba('#FF8000', 0.5)).toBe('rgba(255, 128, 0, 0.5)');
    expect(hexToRgba('#000000', 1)).toBe('rgba(0, 0, 0, 1)');
  });

  it('tolerates hex without a leading #', () => {
    expect(hexToRgba('18FF62', 0.25)).toBe('rgba(24, 255, 98, 0.25)');
  });

  it('rounds alpha to 3 decimal places', () => {
    expect(hexToRgba('#000000', 0.9411)).toBe('rgba(0, 0, 0, 0.941)');
    expect(hexToRgba('#000000', 0.3145)).toBe('rgba(0, 0, 0, 0.315)');
    expect(hexToRgba('#000000', 1 / 3)).toBe('rgba(0, 0, 0, 0.333)');
  });

  it('hexAlpha delegates to hexToRgba', () => {
    expect(hexAlpha('#FF8000', 0.5)).toBe(hexToRgba('#FF8000', 0.5));
  });
});

// ── menuBgColor ─────────────────────────────────────────────────────────────
describe('menuBgColor', () => {
  const theme = findTheme('fo76-wasteland'); // chromeColor #0C0A08, chromeAlpha 0.98

  it('floors the alpha at 0.9 when computed value would be lower', () => {
    // 0.98 * 1.4 * 0.1 = 0.1372 → floored to 0.9
    expect(menuBgColor(theme, 0.1)).toBe('rgba(12, 10, 8, 0.9)');
  });

  it('caps the alpha at 1 when computed value would exceed it', () => {
    // 0.98 * 1.4 * 1 = 1.372 → capped to 1
    expect(menuBgColor(theme, 1)).toBe('rgba(12, 10, 8, 1)');
  });

  it('uses the computed alpha when between 0.9 and 1', () => {
    // 0.98 * 1.4 * 0.7 = 0.9604 → kept
    expect(menuBgColor(theme, 0.7)).toBe('rgba(12, 10, 8, 0.96)');
  });

  it('honors a custom multiplier', () => {
    // 0.98 * 1 * 1 = 0.98 (between floor and cap)
    expect(menuBgColor(theme, 1, 1)).toBe('rgba(12, 10, 8, 0.98)');
  });
});

// ── loadSettings / saveSettings ─────────────────────────────────────────────
describe('loadSettings / saveSettings', () => {
  beforeEach(() => {
    // jsdom on an opaque origin (about:blank) doesn't expose a working
    // localStorage, so install a minimal in-memory mock for these tests.
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); },
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() { return store.size; },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns defaults when nothing stored', () => {
    const s = loadSettings();
    expect(s).toEqual({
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
    });
  });

  it('round-trips saved settings', () => {
    const custom = {
      themeId: 'amber',
      windowOpacity: 0.5,
      textOpacity: 0.8,
      showHints: false,
      fontSize: 18,
      showTimestamps: true,
      disableNameMotion: false,
      timestampFormat: '24h' as const,
      channelFilters: ['Trading'],
      mutedGuildIds: ['guild-1'],
      notifyKeywords: ['fixer'],
      showTypingWhenCollapsed: false,
      notifySoundEnabled: true,
      notifySoundVolume: 0.8,
    };
    saveSettings(custom);
    expect(loadSettings()).toEqual(custom);
  });

  it('drops the retired mutedPartyIds setting on load (parties -> guilds)', () => {
    localStorage.setItem('fcm_web_overlay_settings', JSON.stringify({ themeId: 'amber', mutedPartyIds: ['party-1'] }));
    const s = loadSettings() as unknown as Record<string, unknown>;
    expect(s).not.toHaveProperty('mutedPartyIds');
    expect(s.mutedGuildIds).toEqual([]);
    expect(s.themeId).toBe('amber');
  });

  it('merges partial stored settings over defaults', () => {
    localStorage.setItem('fcm_web_overlay_settings', JSON.stringify({ themeId: 'amber' }));
    const s = loadSettings();
    expect(s.themeId).toBe('amber');
    expect(s.fontSize).toBe(14); // default preserved
    expect(s.showHints).toBe(true);
  });

  it('falls back to defaults on corrupt JSON', () => {
    localStorage.setItem('fcm_web_overlay_settings', '{not valid json');
    expect(loadSettings().themeId).toBe('fo76-wasteland');
  });
});

// ── truncateUrl ─────────────────────────────────────────────────────────────
describe('truncateUrl', () => {
  it('strips www and shows host only when there is no path', () => {
    expect(truncateUrl('https://www.youtube.com')).toBe('youtube.com');
    expect(truncateUrl('https://example.com/')).toBe('example.com');
  });

  it('appends an ellipsis path marker when a path/query/hash exists', () => {
    expect(truncateUrl('https://youtube.com/watch?v=abc')).toBe('youtube.com/…');
    expect(truncateUrl('https://example.com/page')).toBe('example.com/…');
    expect(truncateUrl('https://example.com/?q=1')).toBe('example.com/…');
  });

  it('strips trailing punctuation before parsing', () => {
    expect(truncateUrl('https://example.com).')).toBe('example.com');
  });

  it('truncates display strings longer than 32 chars', () => {
    const r = truncateUrl('https://averyveryveryveryverylonghostname.example.com/path');
    expect(r.length).toBe(32);
    expect(r.endsWith('…')).toBe(true);
  });

  it('falls back to the raw (trimmed) string when not a valid URL', () => {
    expect(truncateUrl('not a url')).toBe('not a url');
    const long = 'x'.repeat(50);
    expect(truncateUrl(long)).toBe('x'.repeat(31) + '…');
  });
});

// ── classifyMedia ───────────────────────────────────────────────────────────
describe('classifyMedia', () => {
  it('classifies direct image extensions', () => {
    for (const ext of ['gif', 'png', 'jpg', 'jpeg', 'webp', 'apng', 'avif', 'bmp']) {
      expect(classifyMedia(`https://x.com/a.${ext}`)).toBe('image');
    }
  });

  it('classifies video extensions', () => {
    for (const ext of ['mp4', 'webm', 'mov']) {
      expect(classifyMedia(`https://x.com/a.${ext}`)).toBe('video');
    }
  });

  it('matches extensions with query/hash suffixes', () => {
    expect(classifyMedia('https://x.com/a.png?width=100')).toBe('image');
    expect(classifyMedia('https://x.com/a.mp4#t=1')).toBe('video');
  });

  it('host-based fallback for Tenor/Discord CDN with a path', () => {
    expect(classifyMedia('https://media.tenor.com/abc/view')).toBe('image');
    expect(classifyMedia('https://media1.tenor.com/abc/view')).toBe('image');
    expect(classifyMedia('https://c.tenor.com/abc/view')).toBe('image');
    expect(classifyMedia('https://media.discordapp.net/attachments/1/2')).toBe('image');
  });

  it('host fallback requires a path longer than "/"', () => {
    expect(classifyMedia('https://media.tenor.com/')).toBeNull();
    expect(classifyMedia('https://media.tenor.com')).toBeNull();
  });

  it('returns null for plain non-media links', () => {
    expect(classifyMedia('https://example.com/page')).toBeNull();
    expect(classifyMedia('not a url at all')).toBeNull();
  });
});

// ── splitParts / splitMentions ──────────────────────────────────────────────
describe('splitParts', () => {
  it('uses Discord-ID entities for multi-word user mentions and clickable channels', () => {
    expect(splitParts('Ask @Vault Dweller in #events', [
      { type: 'user', discordId: '123456789012345678', label: 'Vault Dweller' },
      { type: 'channel', discordId: '234567890123456789', label: 'events', url: 'https://discord.com/channels/1/234567890123456789' },
    ])).toEqual([
      { text: 'Ask ', kind: 'plain' },
      { text: '@Vault Dweller', kind: 'mention', url: undefined, emojiName: undefined, discordId: '123456789012345678' },
      { text: ' in ', kind: 'plain' },
      { text: '#events', kind: 'channel', url: 'https://discord.com/channels/1/234567890123456789', emojiName: undefined, discordId: '234567890123456789' },
    ]);
  });

  it('renders a normalized Discord role as a readable mention', () => {
    expect(splitParts('Ping @Raids Notifications', [
      { type: 'role', discordId: '1549290715882725476', label: 'Raids Notifications' },
    ])).toEqual([
      { text: 'Ping ', kind: 'plain' },
      { text: '@Raids Notifications', kind: 'mention', url: undefined, emojiName: undefined, discordId: '1549290715882725476' },
    ]);
  });

  it('returns a single plain part for plain text', () => {
    expect(splitParts('hello world')).toEqual([{ text: 'hello world', kind: 'plain' }]);
  });

  it('splits a mention out of surrounding text', () => {
    const parts = splitParts('hi @bob there');
    // Span parts carry url/emojiName (undefined for mentions).
    expect(parts).toEqual([
      { text: 'hi ', kind: 'plain' },
      { text: '@bob', kind: 'mention', url: undefined, emojiName: undefined },
      { text: ' there', kind: 'plain' },
    ]);
  });

  it('extracts urls with the url kind and href', () => {
    const parts = splitParts('see https://x.com/y now');
    const url = parts.find(p => p.kind === 'url');
    expect(url?.text).toBe('https://x.com/y');
    expect(url?.url).toBe('https://x.com/y');
  });

  it('parses static and animated custom emoji', () => {
    const parts = splitParts('<:smile:1234567890123456> <a:wave:6543210987654321>');
    const emojis = parts.filter(p => p.kind === 'emoji');
    expect(emojis).toHaveLength(2);
    expect(emojis[0].emojiName).toBe('smile');
    expect(emojis[0].url).toBe('https://cdn.discordapp.com/emojis/1234567890123456.png');
    expect(emojis[0].fallbackUrl).toBe('https://media.discordapp.net/emojis/1234567890123456.png');
    expect(emojis[1].emojiName).toBe('wave');
    expect(emojis[1].url).toBe('https://cdn.discordapp.com/emojis/6543210987654321.webp?animated=true');
    expect(emojis[1].fallbackUrl).toBe('https://media.discordapp.net/emojis/6543210987654321.webp?animated=true');
  });

  it('orders multiple spans by start position', () => {
    const parts = splitParts('@ab then https://x.com/z end');
    expect(parts.map(p => p.kind)).toEqual(['mention', 'plain', 'url', 'plain']);
  });

  it('splitMentions maps to {text, mention} shape', () => {
    expect(splitMentions('hi @bob')).toEqual([
      { text: 'hi ', mention: false },
      { text: '@bob', mention: true },
    ]);
  });
});

// ── contentMentionsName ─────────────────────────────────────────────────────
describe('contentMentionsName', () => {
  it('matches an @mention case-insensitively', () => {
    expect(contentMentionsName('hey @Bob', 'bob')).toBe(true);
    expect(contentMentionsName('hey @bob', 'BOB')).toBe(true);
  });

  it('respects word boundaries (no match on a longer name)', () => {
    expect(contentMentionsName('hey @bobby', 'bob')).toBe(false);
  });

  it('matches at end of string', () => {
    expect(contentMentionsName('ping @bob', 'bob')).toBe(true);
  });

  it('matches when followed by punctuation', () => {
    expect(contentMentionsName('ping @bob!', 'bob')).toBe(true);
    expect(contentMentionsName('ping @bob, you there', 'bob')).toBe(true);
  });

  it('returns false for empty content or short names', () => {
    expect(contentMentionsName('', 'bob')).toBe(false);
    expect(contentMentionsName('@a hi', 'a')).toBe(false); // name length < 2
  });

  it('returns false when the name appears without the @', () => {
    expect(contentMentionsName('bob says hi', 'bob')).toBe(false);
  });
});

// ── backoffDelay ────────────────────────────────────────────────────────────
describe('backoffDelay', () => {
  it('applies full jitter: delay = rand × window', () => {
    expect(backoffDelay(0, () => 1)).toBe(1000); // 1 * min(16000, 1000)
    expect(backoffDelay(3, () => 1)).toBe(8000); // 1 * min(16000, 8000)
    expect(backoffDelay(0, () => 0)).toBe(0);
  });

  it('caps the window at 16000ms for large attempts', () => {
    expect(backoffDelay(10, () => 1)).toBe(16000); // 1000*2^10 = 1024000 → capped
    expect(backoffDelay(100, () => 1)).toBe(16000);
  });

  it('scales by the injected RNG value', () => {
    expect(backoffDelay(2, () => 0.5)).toBe(2000); // 0.5 * 4000
  });

  it('defaults to Math.random producing a value within [0, window)', () => {
    for (let i = 0; i < 50; i++) {
      const d = backoffDelay(2);
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThan(4000);
    }
  });
});

// ── channelTag ──────────────────────────────────────────────────────────────
describe('channelTag', () => {
  const channels = [
    { id: 'c-gen', name: 'General', color: '#C8A840' },
    { id: 'c-trade', name: 'Trading', color: '#4A9FE0' },
    { id: 'c-nocolor', name: 'Events', color: '   ' },
  ];
  const guilds = [
    { id: 'g-1', name: 'Raid Squad', color: '#33CC99' },
    { id: 'g-2', name: 'No Color', color: '' },
  ];
  const DEF = '#deadbe';

  it('returns no label for system (bot) messages', () => {
    expect(channelTag({ source: 'bot', channelId: 'c-gen' }, channels, guilds, DEF))
      .toEqual({ label: null, color: DEF });
  });

  it('renames Trading to Trade and uses the channel color', () => {
    expect(channelTag({ source: 'game', channelId: 'c-trade' }, channels, guilds, DEF))
      .toEqual({ label: 'Trade', color: '#4A9FE0' });
  });

  it('uses the channel name verbatim for non-Trading channels', () => {
    expect(channelTag({ source: 'game', channelId: 'c-gen' }, channels, guilds, DEF))
      .toEqual({ label: 'General', color: '#C8A840' });
  });

  it('keeps the default color when channel color is blank', () => {
    expect(channelTag({ source: 'game', channelId: 'c-nocolor' }, channels, guilds, DEF))
      .toEqual({ label: 'Events', color: DEF });
  });

  it('tags discord-relayed messages purple when viewed in their own channel', () => {
    expect(channelTag({ source: 'discord', channelId: 'c-gen' }, channels, guilds, DEF, 'c-gen'))
      .toEqual({ label: 'Discord', color: '#B57AFF' });
  });

  it('tags discord-relayed messages purple when no activeChannelId is provided', () => {
    expect(channelTag({ source: 'discord', channelId: 'c-gen' }, channels, guilds, DEF))
      .toEqual({ label: 'Discord', color: '#B57AFF' });
  });

  it('shows source channel tag in feed view when message is from a different channel', () => {
    // Viewing the main feed (activeChannelId = main), but message is from Trading sub-channel
    expect(channelTag({ source: 'discord', channelId: 'c-trade' }, channels, guilds, DEF, 'c-gen'))
      .toEqual({ label: 'Trade', color: '#4A9FE0' });
  });

  it('shows source channel name with fallback color when that channel has no color (feed view)', () => {
    expect(channelTag({ source: 'discord', channelId: 'c-nocolor' }, channels, guilds, DEF, 'c-gen'))
      .toEqual({ label: 'Events', color: DEF });
  });

  it('tags server messages by source', () => {
    expect(channelTag({ source: 'server', channelId: 'c-gen' }, channels, guilds, DEF))
      .toEqual({ label: 'Server', color: '#FFB000' });
  });

  it('tags server messages by server: channelId prefix', () => {
    expect(channelTag({ source: 'game', channelId: 'server:east' }, channels, guilds, DEF))
      .toEqual({ label: 'Server', color: '#FFB000' });
  });

  it('tags guild messages with the guild name and color', () => {
    expect(channelTag({ source: 'guild', channelId: 'g-1' }, channels, guilds, DEF))
      .toEqual({ label: 'Raid Squad', color: '#33CC99' });
  });

  it('keeps default color when guild color is blank', () => {
    expect(channelTag({ source: 'guild', channelId: 'g-2' }, channels, guilds, DEF))
      .toEqual({ label: 'No Color', color: DEF });
  });

  it('falls back to "Guild" when no guild matches', () => {
    expect(channelTag({ source: 'guild', channelId: 'g-unknown' }, channels, guilds, DEF))
      .toEqual({ label: 'Guild', color: DEF });
  });

  it('returns null label when no channel matches', () => {
    expect(channelTag({ source: 'game', channelId: 'c-unknown' }, channels, guilds, DEF))
      .toEqual({ label: null, color: DEF });
  });
});

// ── isPrivilegedRole ────────────────────────────────────────────────────────
describe('isPrivilegedRole', () => {
  it('returns true for owner', () => {
    expect(isPrivilegedRole('owner')).toBe(true);
  });

  it('returns true for admin', () => {
    expect(isPrivilegedRole('admin')).toBe(true);
  });

  it('returns true for moderator', () => {
    expect(isPrivilegedRole('moderator')).toBe(true);
  });

  it('returns false for supporter', () => {
    expect(isPrivilegedRole('supporter')).toBe(false);
  });

  it('returns false for user', () => {
    expect(isPrivilegedRole('user')).toBe(false);
  });

  it('returns false for empty string', () => {
    expect(isPrivilegedRole('')).toBe(false);
  });

  it('returns false for garbage values', () => {
    expect(isPrivilegedRole('ADMIN')).toBe(false);
    expect(isPrivilegedRole('supermod')).toBe(false);
  });
});

// ── shouldShowInMainFeed (re-exported from guilds/guildHelpers) ──────────────
describe('shouldShowInMainFeed', () => {
  const baseCtx = {
    feedParentId: 'ch-main',
    childIds: ['ch-trading', 'ch-events'],
    myGuildId: 'g-mine' as string | null,
    isMod: false,
    isPublicMode: false,
  };

  it('includes feedParent id regardless of role', () => {
    expect(shouldShowInMainFeed({ channelId: 'ch-main' }, baseCtx)).toBe(true);
  });

  it('includes child channel id regardless of role', () => {
    expect(shouldShowInMainFeed({ channelId: 'ch-trading' }, baseCtx)).toBe(true);
    expect(shouldShowInMainFeed({ channelId: 'ch-events' }, baseCtx)).toBe(true);
  });

  it("includes the member's own guild messages", () => {
    expect(shouldShowInMainFeed({ channelId: 'g-mine', source: 'guild' }, baseCtx)).toBe(true);
  });

  it('excludes unrelated non-guild channel for non-mod', () => {
    expect(shouldShowInMainFeed({ channelId: 'ch-foreign', source: 'game' }, baseCtx)).toBe(false);
  });

  it('includes foreign guild message for isMod && !isPublicMode (observer copy)', () => {
    const ctx = { ...baseCtx, isMod: true, isPublicMode: false };
    expect(shouldShowInMainFeed({ channelId: 'g-foreign', source: 'guild' }, ctx)).toBe(true);
  });

  it('excludes a muted own guild from the aggregate feed for a moderator', () => {
    const ctx = { ...baseCtx, isMod: true, isPublicMode: false, mutedGuildIds: ['g-mine'] };
    expect(shouldShowInMainFeed({ channelId: 'g-mine', source: 'guild' }, ctx)).toBe(false);
  });

  it('excludes a muted foreign guild from the aggregate feed for a moderator', () => {
    const ctx = { ...baseCtx, isMod: true, isPublicMode: false, mutedGuildIds: ['g-foreign'] };
    expect(shouldShowInMainFeed({ channelId: 'g-foreign', source: 'guild' }, ctx)).toBe(false);
  });

  it('ignores guild mutes outside the privileged authenticated view', () => {
    const ctx = { ...baseCtx, isMod: false, isPublicMode: false, mutedGuildIds: ['g-mine'] };
    expect(shouldShowInMainFeed({ channelId: 'g-mine', source: 'guild' }, ctx)).toBe(true);
  });

  it('never shows guild messages in public mode', () => {
    const ctx = { ...baseCtx, isMod: true, isPublicMode: true };
    expect(shouldShowInMainFeed({ channelId: 'g-foreign', source: 'guild' }, ctx)).toBe(false);
    expect(shouldShowInMainFeed({ channelId: 'g-mine', source: 'guild' }, ctx)).toBe(false);
  });

  it('excludes foreign guild message for !isMod', () => {
    const ctx = { ...baseCtx, isMod: false, isPublicMode: false };
    expect(shouldShowInMainFeed({ channelId: 'g-foreign', source: 'guild' }, ctx)).toBe(false);
  });

  it('excludes foreign non-guild channel message for mod', () => {
    const ctx = { ...baseCtx, isMod: true, isPublicMode: false };
    expect(shouldShowInMainFeed({ channelId: 'ch-foreign', source: 'game' }, ctx)).toBe(false);
    expect(shouldShowInMainFeed({ channelId: 'ch-foreign' }, ctx)).toBe(false);
  });

  it('does not treat a non-guild message as guild chat just because its id matches', () => {
    expect(shouldShowInMainFeed({ channelId: 'g-mine', source: 'game' }, baseCtx)).toBe(false);
  });
});

describe('isGuildMutedForModerator', () => {
  it('only matches guild messages for authenticated privileged viewers', () => {
    expect(isGuildMutedForModerator(
      { channelId: 'g-1', source: 'guild' },
      { isMod: true, isPublicMode: false, mutedGuildIds: ['g-1'] },
    )).toBe(true);
    expect(isGuildMutedForModerator(
      { channelId: 'g-1', source: 'guild' },
      { isMod: true, isPublicMode: false, mutedGuildIds: new Set(['g-1']) },
    )).toBe(true);
    expect(isGuildMutedForModerator(
      { channelId: 'g-1', source: 'game' },
      { isMod: true, isPublicMode: false, mutedGuildIds: ['g-1'] },
    )).toBe(false);
  });

  it('is inert for public mode and regular users', () => {
    expect(isGuildMutedForModerator(
      { channelId: 'g-1', source: 'guild' },
      { isMod: true, isPublicMode: true, mutedGuildIds: ['g-1'] },
    )).toBe(false);
    expect(isGuildMutedForModerator(
      { channelId: 'g-1', source: 'guild' },
      { isMod: false, isPublicMode: false, mutedGuildIds: ['g-1'] },
    )).toBe(false);
  });
});

// ── nextTicketRetryDelay ─────────────────────────────────────────────────────
describe('nextTicketRetryDelay', () => {
  it('delegates to the full-jitter backoff (same formula as backoffDelay)', () => {
    // With rand=()=>1, delay = 1 * min(16000, 1000 * 2^attempt)
    expect(nextTicketRetryDelay(0, () => 1)).toBe(1000);
    expect(nextTicketRetryDelay(3, () => 1)).toBe(8000);
    expect(nextTicketRetryDelay(10, () => 1)).toBe(16000);
  });

  it('returns 0 when rand returns 0', () => {
    expect(nextTicketRetryDelay(5, () => 0)).toBe(0);
  });

  it('produces a value in [0, min(16000, 1000*2^attempt)) with Math.random', () => {
    for (let attempt = 0; attempt < 6; attempt++) {
      const d = nextTicketRetryDelay(attempt);
      const cap = Math.min(16000, 1000 * 2 ** attempt);
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThan(cap + 1); // +1 tolerance for float rounding at rand=1
    }
  });
});

// ── isAuthTerminal ───────────────────────────────────────────────────────────
describe('isAuthTerminal', () => {
  it('returns false for 0, 1, 2 consecutive auth failures', () => {
    expect(isAuthTerminal(0)).toBe(false);
    expect(isAuthTerminal(1)).toBe(false);
    expect(isAuthTerminal(2)).toBe(false);
  });

  it('returns true at exactly 3 consecutive auth failures', () => {
    expect(isAuthTerminal(3)).toBe(true);
  });

  it('returns true for counts above 3', () => {
    expect(isAuthTerminal(4)).toBe(true);
    expect(isAuthTerminal(100)).toBe(true);
  });
});

describe('formatMessageTimestamp', () => {
  // Pin locale + timeZone so output is deterministic across machines;
  // production omits both → viewer-local time.
  const iso = '2026-06-12T19:07:00.000Z';
  const opts = { locale: 'en-US', timeZone: 'UTC' } as const;

  it('formats 12-hour with AM/PM', () => {
    expect(formatMessageTimestamp(iso, '12h', opts)).toBe('7:07 PM');
  });

  it('formats 24-hour zero-padded', () => {
    expect(formatMessageTimestamp(iso, '24h', opts)).toBe('19:07');
  });

  it('renders the SAME instant in different zones as different local times', () => {
    const ny = formatMessageTimestamp(iso, '24h', { locale: 'en-US', timeZone: 'America/New_York' });
    const utc = formatMessageTimestamp(iso, '24h', opts);
    expect(ny).not.toBe(utc);          // proves it's viewer-local, not fixed
    expect(ny).toBe('15:07');          // EDT = UTC-4
  });

  it('returns empty string for missing / unparseable input', () => {
    expect(formatMessageTimestamp(null, '12h', opts)).toBe('');
    expect(formatMessageTimestamp(undefined, '12h', opts)).toBe('');
    expect(formatMessageTimestamp('', '12h', opts)).toBe('');
    expect(formatMessageTimestamp('not-a-date', '12h', opts)).toBe('');
  });

  it('accepts epoch millis and Date instances', () => {
    expect(formatMessageTimestamp(Date.parse(iso), '24h', opts)).toBe('19:07');
    expect(formatMessageTimestamp(new Date(iso), '24h', opts)).toBe('19:07');
  });
});

describe('hiddenChannelIdSet', () => {
  const channels = [
    { id: 'c-gen', name: 'General' },
    { id: 'c-trade', name: 'Trading' },
    { id: 'c-events', name: 'Events' },
  ];

  it('maps hidden channel NAMES to their ids (case-insensitive)', () => {
    const s = hiddenChannelIdSet(['Trading', 'events'], channels);
    expect([...s].sort()).toEqual(['c-events', 'c-trade']);
  });

  it('returns an empty set for no filters', () => {
    expect(hiddenChannelIdSet([], channels).size).toBe(0);
    expect(hiddenChannelIdSet(undefined, channels).size).toBe(0);
  });

  it('ignores names that match no channel', () => {
    expect([...hiddenChannelIdSet(['Nope', 'Trading'], channels)]).toEqual(['c-trade']);
  });

  it('trims and skips blank filter entries', () => {
    expect([...hiddenChannelIdSet(['  Trading  ', '   '], channels)]).toEqual(['c-trade']);
  });
});

// ── mergeHistoryMessages (refocus flash fix) ─────────────────────────────────
describe('mergeHistoryMessages', () => {
  const m = (id: string, ts: string) => ({ id, timestamp: ts });

  it('rejects duplicates within the same history batch without collapsing distinct IDs', () => {
    const repeated = m('a', '2026-01-01T00:00:00Z');
    expect(mergeHistoryMessages([], [repeated, repeated, { ...repeated, id: 'b' }], 300).map(row => row.id)).toEqual(['a', 'b']);
  });

  it('returns the SAME array ref when nothing is new (the flash fix)', () => {
    const prev = [m('a', '2026-01-01T00:00:00Z'), m('b', '2026-01-01T00:00:01Z')];
    const incoming = [m('a', '2026-01-01T00:00:00Z'), m('b', '2026-01-01T00:00:01Z')];
    const out = mergeHistoryMessages(prev, incoming, 300);
    expect(out).toBe(prev); // reference identity — no re-render / scroll-jump
  });

  it('returns the same ref when incoming is empty', () => {
    const prev = [m('a', '2026-01-01T00:00:00Z')];
    expect(mergeHistoryMessages(prev, [], 300)).toBe(prev);
  });

  it('merges and de-dupes new messages, sorted ascending by timestamp', () => {
    const prev = [m('b', '2026-01-01T00:00:02Z')];
    const incoming = [m('a', '2026-01-01T00:00:01Z'), m('b', '2026-01-01T00:00:02Z'), m('c', '2026-01-01T00:00:03Z')];
    const out = mergeHistoryMessages(prev, incoming, 300);
    expect(out).not.toBe(prev);
    expect(out.map(x => x.id)).toEqual(['a', 'b', 'c']);
  });

  it('caps to the last N by keeping the most recent', () => {
    const prev: { id: string; timestamp: string }[] = [];
    const incoming = [m('a', '2026-01-01T00:00:01Z'), m('b', '2026-01-01T00:00:02Z'), m('c', '2026-01-01T00:00:03Z')];
    const out = mergeHistoryMessages(prev, incoming, 2);
    expect(out.map(x => x.id)).toEqual(['b', 'c']);
  });
});

// ── computeMainTabCutout (tab underline / zoom fix) ──────────────────────────
describe('computeMainTabCutout', () => {
  it('returns layout-px span [offsetLeft, offsetLeft+offsetWidth]', () => {
    expect(computeMainTabCutout(8, 104)).toEqual({ left: 8, right: 112 });
  });
  it('clamps negatives to 0', () => {
    expect(computeMainTabCutout(-5, 100)).toEqual({ left: 0, right: 95 });
    expect(computeMainTabCutout(-50, 10)).toEqual({ left: 0, right: 0 });
  });
  it('is zoom-agnostic: same layout offsets regardless of any ancestor zoom', () => {
    // offsetLeft/offsetWidth are layout px (unscaled), so the cutout span is the
    // same whatever the CSS zoom — which is the whole point of the fix.
    expect(computeMainTabCutout(8, 104)).toEqual({ left: 8, right: 112 });
  });
});

// ── shouldForceReconnectOnVisible (becoming-visible bump guard) ──────────────
describe('shouldForceReconnectOnVisible', () => {
  it('kicks when visible + disconnected + game running (gate stayed true)', () => {
    expect(shouldForceReconnectOnVisible({ isVisible: true, connected: false, wsGameActive: true })).toBe(true);
  });
  it('does NOT kick when game is NOT running (gate flips and re-runs the effect itself)', () => {
    expect(shouldForceReconnectOnVisible({ isVisible: true, connected: false, wsGameActive: false })).toBe(false);
  });
  it('does NOT kick when already connected', () => {
    expect(shouldForceReconnectOnVisible({ isVisible: true, connected: true, wsGameActive: true })).toBe(false);
  });
  it('does NOT kick on becoming hidden', () => {
    expect(shouldForceReconnectOnVisible({ isVisible: false, connected: false, wsGameActive: true })).toBe(false);
  });
});

// ── escapeHtmlAttr (rich-input attribute sanitizer) ─────────────────────────
describe('escapeHtmlAttr', () => {
  it('escapes the five attribute-breaking characters', () => {
    expect(escapeHtmlAttr(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
  });
  it('escapes & first so existing entities are not double-decoded into new ones', () => {
    expect(escapeHtmlAttr('&lt;')).toBe('&amp;lt;');
  });
  it('leaves ordinary text untouched', () => {
    expect(escapeHtmlAttr('https://cdn.discordapp.com/emojis/123.png')).toBe('https://cdn.discordapp.com/emojis/123.png');
  });
});

// ── buildMentionInsert (click-to-mention text transform) ─────────────────────
describe('buildMentionInsert', () => {
  it('appends @name to an empty input', () => {
    expect(buildMentionInsert('', 'Bob', 0, 0)).toBe('@Bob ');
  });

  it('appends @name with no extra space when input already ends with a space', () => {
    expect(buildMentionInsert('hello ', 'Bob', 6, 6)).toBe('hello @Bob ');
  });

  it('inserts a spacer when the character before cursor is not a space', () => {
    expect(buildMentionInsert('hello', 'Bob', 5, 5)).toBe('hello @Bob ');
  });

  it('inserts at cursor position mid-string, spacer + original space = two spaces before tail', () => {
    // cursor is between 'foo' (no trailing space) and ' bar' (leading space) →
    // spacer is added, mention trailing space + original leading space both preserved
    expect(buildMentionInsert('foo bar', 'Bob', 3, 3)).toBe('foo @Bob  bar');
  });

  it('replaces the selected range with the mention', () => {
    expect(buildMentionInsert('foo SELECTED bar', 'Bob', 4, 12)).toBe('foo @Bob  bar');
  });

  it('preserves special characters in display names exactly', () => {
    expect(buildMentionInsert('', 'Ñoño★', 0, 0)).toBe('@Ñoño★ ');
  });

  it('caps the result at maxLen', () => {
    const long = 'x'.repeat(250);
    const result = buildMentionInsert(long, 'Bob', 250, 250, 255);
    expect(result.length).toBe(255);
  });

  it('does not add a spacer when the input is empty (cursor at 0)', () => {
    const result = buildMentionInsert('', 'Alice', 0, 0);
    expect(result.startsWith('@')).toBe(true);
    expect(result).not.toContain('  ');
  });
});

describe('buildRichHtmlImpl', () => {
  it('HTML-escapes free text so no tag can be injected', () => {
    expect(buildRichHtmlImpl('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('escapes an <img onerror> injection attempt to inert text', () => {
    const out = buildRichHtmlImpl('<img src=x onerror=alert(1)>');
    // No live tag is produced — the angle brackets are escaped, so the browser
    // renders it as visible text rather than an element with an event handler.
    expect(out).not.toContain('<img');
    expect(out).not.toContain('<');
    expect(out).toBe('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('converts newlines to <br>', () => {
    expect(buildRichHtmlImpl('a\nb')).toBe('a<br>b');
  });

  it('renders a valid custom emoji token as an <img> from the Discord CDN', () => {
    const out = buildRichHtmlImpl('<:vault:1234567890123456>');
    expect(out).toContain('<img src="https://cdn.discordapp.com/emojis/1234567890123456.png"');
    expect(out).toContain('alt=":vault:"');
    expect(out).toContain('data-token="&lt;:vault:1234567890123456&gt;"');
  });

  it('renders an animated custom emoji token with the animated webp URL', () => {
    const out = buildRichHtmlImpl('<a:wave:1234567890123456>');
    expect(out).toContain('https://cdn.discordapp.com/emojis/1234567890123456.webp?animated=true');
  });

  it('does NOT treat a malformed/oversized emoji token as an emoji (stays escaped text)', () => {
    // id too short → not matched by \d{16,22}; must be rendered as escaped text, not an <img>.
    const out = buildRichHtmlImpl('<:x:1>');
    expect(out).not.toContain('<img');
    expect(out).toBe('&lt;:x:1&gt;');
  });

  it('escapes surrounding text while still rendering an inline emoji', () => {
    const out = buildRichHtmlImpl('<b>hi</b> <:vault:1234567890123456> <i>bye</i>');
    expect(out.startsWith('&lt;b&gt;hi&lt;/b&gt; ')).toBe(true);
    expect(out).toContain('<img src="https://cdn.discordapp.com/emojis/1234567890123456.png"');
    expect(out).toContain('&lt;i&gt;bye&lt;/i&gt;');
  });
});

// ── isNearBottom (#313: /camp & /nukecodes cards must scroll into view) ───────
// The auto-scroll effect decides whether to keep the feed pinned to the latest
// message from the user's tracked stick-to-bottom intent. That intent is sampled
// via isNearBottom from REAL scroll events — never recomputed right after a tall
// card is appended, because by then scrollHeight has grown but scrollTop hasn't,
// so the reading looks like "scrolled up" (the original #313 bug).
describe('insertTokenIntoText', () => {
  it('inserts sequential emoji picks after the advanced caret', () => {
    const first = insertTokenIntoText('', 0, 0, '😀');
    expect(first.text).toBe('😀');
    expect(first.caretOffset).toBe('😀'.length);

    const second = insertTokenIntoText(first.text, first.caretOffset, first.caretOffset, '😂');
    expect(second.text).toBe('😀😂');
    expect(second.caretOffset).toBe('😀😂'.length);
  });

  it('replaces the selected range before advancing the caret', () => {
    const next = insertTokenIntoText('hello world', 0, 5, 'bye');
    expect(next.text).toBe('bye world');
    expect(next.caretOffset).toBe(3);
  });
});

describe('resolveExternalSetCaret', () => {
  it('collapses the caret to the end when forceToEnd is set (slash-command completion)', () => {
    // type "/min" (caret at 4) -> complete to "/minerva " (len 9). Without the
    // flag the saved offset (4) would land mid-command "/min|erva".
    expect(resolveExternalSetCaret(9, 4, true)).toBe(9);
  });

  it('restores the saved offset (clamped) for ordinary external sets', () => {
    expect(resolveExternalSetCaret(11, 5, false)).toBe(5);
  });

  it('clamps a stale saved offset to the new text length', () => {
    expect(resolveExternalSetCaret(3, 8, false)).toBe(3);
  });

  it('never returns a negative offset', () => {
    expect(resolveExternalSetCaret(5, -2, false)).toBe(0);
  });
});

describe('rich composer caret helpers', () => {
  it('serializes custom emoji images back to their token text', () => {
    const el = document.createElement('div');
    el.innerHTML = buildRichHtmlImpl('😀 <:vault:1234567890123456>');

    expect(serializeRichContent(el)).toBe('😀 <:vault:1234567890123456>');
  });

  it('restores a caret offset after rebuilding rich composer HTML', () => {
    const el = document.createElement('div');
    el.contentEditable = 'true';
    el.innerHTML = buildRichHtmlImpl('😀😂');
    document.body.appendChild(el);

    placeRichCaretAtOffset(el, '😀'.length);
    expect(getRichSelectionOffsets(el)).toEqual({
      start: '😀'.length,
      end: '😀'.length,
    });
  });
});

describe('isNearBottom (#313 stick-to-bottom intent)', () => {
  it('is true when the viewport is exactly at the bottom', () => {
    // scrollHeight 1000, scrolled fully (1000 - 200 clientHeight = 800), distance 0.
    expect(isNearBottom(1000, 800, 200)).toBe(true);
  });

  it('is true within the threshold of the bottom', () => {
    // distance = 1000 - 760 - 200 = 40 (≤ 80).
    expect(isNearBottom(1000, 760, 200)).toBe(true);
  });

  it('is false once the user has scrolled up past the threshold to read history', () => {
    // distance = 2000 - 500 - 200 = 1300 — a deliberate scroll-up; must NOT yank.
    expect(isNearBottom(2000, 500, 200)).toBe(false);
  });

  it('treats a tall freshly-appended card as the bug it is — sampling AFTER the append is wrong', () => {
    // The user is pinned at the bottom: scrollHeight 1000, scrollTop 800, clientHeight 200.
    expect(isNearBottom(1000, 800, 200)).toBe(true);
    // A ~300px /camp card is appended. The browser hasn't moved scrollTop yet, but
    // scrollHeight already grew to 1300. Re-measuring NOW yields distance 300, which
    // isNearBottom would (correctly, for this position) call "not at bottom" — this is
    // precisely why intent must be sampled during scroll, not recomputed post-append.
    expect(isNearBottom(1300, 800, 200)).toBe(false);
    // Intent captured BEFORE the append (the values the scroll listener recorded) stays
    // true, so the effect keeps pinning and the tall card scrolls fully into view.
  });

  it('honours a custom threshold', () => {
    expect(isNearBottom(1000, 700, 200, 120)).toBe(true);  // distance 100 ≤ 120
    expect(isNearBottom(1000, 700, 200, 50)).toBe(false);  // distance 100 > 50
  });

  it('exposes a sane default threshold', () => {
    expect(STICK_TO_BOTTOM_THRESHOLD).toBe(80);
  });
});

// ── contentMatchesKeyword / messageTriggersNotify (#422) ─────────────────────
//
// Keyword triggers reuse the whole existing @mention pipeline (highlight, unread
// badge, jump-to-mention, overlay pop-from-tray). The ONLY new logic is the
// matcher, because contentMentionsName hard-codes an '@' prefix and can never
// match a bare word.
describe('contentMatchesKeyword', () => {
  it('matches a bare keyword anywhere in the message', () => {
    expect(contentMatchesKeyword('anyone selling a fixer?', 'fixer')).toBe(true);
  });

  it('is case-insensitive both ways', () => {
    expect(contentMatchesKeyword('WTS FIXER', 'fixer')).toBe(true);
    expect(contentMatchesKeyword('wts fixer', 'FIXER')).toBe(true);
  });

  // The whole point of the boundary rule: "ore" must not fire on "before".
  it('does NOT match mid-word (no false positive on a substring)', () => {
    expect(contentMatchesKeyword('this happened before the raid', 'ore')).toBe(false);
    expect(contentMatchesKeyword('scoreboard update', 'core')).toBe(false);
  });

  // Trailing letters ARE allowed, so a watch on "nuke" still catches the plural.
  it('matches a trailing inflection (nuke -> nukes/nuked)', () => {
    expect(contentMatchesKeyword('two nukes incoming', 'nuke')).toBe(true);
    expect(contentMatchesKeyword('they nuked whitespring', 'nuke')).toBe(true);
  });

  it('matches after punctuation and at the start of the message', () => {
    expect(contentMatchesKeyword('raid! nuke?', 'nuke')).toBe(true);
    expect(contentMatchesKeyword('nuke launched', 'nuke')).toBe(true);
  });

  it('ignores keywords shorter than 2 characters (too noisy)', () => {
    expect(contentMatchesKeyword('a quick message', 'a')).toBe(false);
    expect(contentMatchesKeyword('', 'nuke')).toBe(false);
  });

  it('trims surrounding whitespace on the keyword', () => {
    expect(contentMatchesKeyword('selling a fixer', '  fixer  ')).toBe(true);
  });
});

describe('messageTriggersNotify', () => {
  it('matches an ID-backed Discord mention even when the display label changed', () => {
    expect(messageTriggersNotify('@Old Name hello', [], [], [
      { type: 'user', discordId: '123456789012345678', label: 'Old Name' },
    ], '123456789012345678')).toBe(true);
    expect(messageTriggersNotify('@Old Name hello', [], [], [
      { type: 'user', discordId: '123456789012345678', label: 'Old Name' },
    ], '999999999999999999')).toBe(false);
  });

  it('still triggers on an @mention of one of my names', () => {
    expect(messageTriggersNotify('hey @devotek look', ['devotek'], [])).toBe(true);
  });

  it('triggers on a configured keyword with no @ anywhere', () => {
    expect(messageTriggersNotify('WTS fixer 5k', [], ['fixer'])).toBe(true);
  });

  it('does not trigger on unrelated chatter', () => {
    expect(messageTriggersNotify('good morning wasteland', ['devotek'], ['fixer'])).toBe(false);
  });

  // @mentions of the viewer must keep working even with an empty keyword list —
  // the keyword feature must never be able to disable mention notifications.
  it('mentions work with an empty keyword list', () => {
    expect(messageTriggersNotify('@devotek ping', ['devotek'], [])).toBe(true);
  });

  it('matches any one of several keywords', () => {
    expect(messageTriggersNotify('raid starting', [], ['nuke', 'raid', 'fixer'])).toBe(true);
  });
});

// ── shouldPlayNotifySound (#437) ─────────────────────────────────────────────
// A busy Trading channel with a common keyword can trigger many times a second.
// Without a floor the overlay would machine-gun the ping, which is worse than no
// sound at all.
describe('shouldPlayNotifySound', () => {
  it('plays the very first time (no previous ping)', () => {
    expect(shouldPlayNotifySound(1_000_000, null)).toBe(true);
  });

  it('suppresses a second ping inside the gap', () => {
    const t = 1_000_000;
    expect(shouldPlayNotifySound(t + NOTIFY_SOUND_MIN_GAP_MS - 1, t)).toBe(false);
  });

  it('allows a ping exactly at the gap boundary', () => {
    const t = 1_000_000;
    expect(shouldPlayNotifySound(t + NOTIFY_SOUND_MIN_GAP_MS, t)).toBe(true);
  });

  it('allows a ping well after the gap', () => {
    expect(shouldPlayNotifySound(2_000_000, 1_000_000)).toBe(true);
  });

  it('honours a custom gap', () => {
    expect(shouldPlayNotifySound(1500, 1000, 1000)).toBe(false);
    expect(shouldPlayNotifySound(2000, 1000, 1000)).toBe(true);
  });

  // A burst of 50 messages in one second must produce exactly one ping.
  it('collapses a rapid burst to a single ping', () => {
    let last: number | null = null;
    let plays = 0;
    for (let i = 0; i < 50; i++) {
      const now = 1_000_000 + i * 20; // 50 messages over 1s
      if (shouldPlayNotifySound(now, last)) { plays++; last = now; }
    }
    expect(plays).toBe(1);
  });
});
