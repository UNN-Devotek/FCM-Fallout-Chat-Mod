'use strict';

/**
 * HUD private messages: recipient resolution, reply target, backfill privacy, the
 * per-viewer event/carrier, and the governed send shared by the overlay `pm:send`
 * frame and the HUD `/w` / `/re` relay commands.
 */
const path = require('node:path');
const { loader } = require('./setup/runtime-publication-prerequisites.cjs');

jest.mock('../src/config/prisma', () => ({ __esModule: true, default: prismaMock }));
jest.mock('../src/services/cosmetics/cosmeticsService', () => ({
  __esModule: true,
  attachCosmeticsToHistory: jest.fn(async (payloads) => payloads),
}));
jest.mock('../src/services/blockService', () => ({
  __esModule: true,
  getBlockedIds: jest.fn(),
  getBlockerIds: jest.fn(),
}));

const prismaMock = {
  user: { findMany: jest.fn() },
  privateConversation: { findFirst: jest.fn() },
  privateMessage: { findMany: jest.fn() },
};

const { getBlockedIds, getBlockerIds } = require('../src/services/blockService');
const pm = require('../src/services/relay/hudPrivateMessages');
const capability = require('../src/services/relay/clientCapability');

const user = (id, fields = {}, tokens = []) => ({
  id, username: `pending-${id}`, chatName: null, steamDisplayName: null, fo76CharacterName: null,
  fo76AccountName: null, discordDisplayName: null, discordUsername: null,
  hudPairingTokensLinked: tokens.map((fo76Name) => ({ fo76Name })), ...fields,
});

beforeEach(() => {
  jest.clearAllMocks();
  getBlockedIds.mockResolvedValue(new Set());
  getBlockerIds.mockResolvedValue(new Set());
});

describe('capability gate', () => {
  test('only widgets at or above the PM version receive private messages', () => {
    expect(capability.MIN_HUD_PRIVATE_MESSAGES_VERSION).toBe('2.10.155');
    expect(capability.supportsHudPrivateMessages('2.10.155')).toBe(true);
    expect(capability.supportsHudPrivateMessages('2.11.0')).toBe(true);
    expect(capability.supportsHudPrivateMessages('2.10.154')).toBe(false);
    expect(capability.supportsHudPrivateMessages(undefined)).toBe(false);
    capability.rememberTokenClientVersion('pm-token-new', '2.10.155');
    capability.rememberTokenClientVersion('pm-token-old', '2.10.154');
    expect(capability.tokenSupportsHudPrivateMessages('pm-token-new')).toBe(true);
    expect(capability.tokenSupportsHudPrivateMessages('pm-token-old')).toBe(false);
    expect(capability.tokenSupportsHudPrivateMessages('pm-token-unknown')).toBe(false);
  });
});

describe('per-viewer PM event', () => {
  const message = { id: 'pm-1', senderId: 'a', recipientId: 'b', content: 'hi; there=1', createdAt: '2026-12-02T00:00:00.000Z' };

  test('carries direction, encoded peer name and history flag in new carrier keys', () => {
    const incoming = pm.hudPrivateMessageEvent(message, 'b', 'Vault Dweller;76', 42);
    // The wire shape is what JSON carries; the replay marker is a non-serialized Symbol.
    expect(JSON.parse(JSON.stringify(incoming))).toEqual({
      id: 42, kind: 'chat.message', channel: 'system', messageId: 'pm-1', senderUserId: 'system',
      senderDisplayName: 'FCM', targetUserId: 'FCMHUD/1;m=pm-1;pm=in;pn=Vault%20Dweller%3B76',
      body: 'hi; there=1', createdAt: '2026-12-02T00:00:00.000Z',
    });
    expect(pm.isHudPrivateMessageEvent(incoming)).toBe(true);
    expect(pm.isHudPrivateMessageEvent({ ...JSON.parse(JSON.stringify(incoming)) })).toBe(false);
    expect(pm.hudPrivateMessageEvent(message, 'a', 'Bob', 43, true).targetUserId)
      .toBe('FCMHUD/1;m=pm-1;pm=out;pn=Bob;ph=1');
    const keys = pm.hudPrivateMessageEvent(message, 'a', 'Bob', 1, true).targetUserId
      .slice('FCMHUD/1;'.length).split(';').map((pair) => pair.split('=')[0]);
    for (const key of keys.filter((k) => k !== 'm')) {
      expect(['n', 's', 'c', 'gt', 'gc', 't', 'u', 'h', 'g', 'q']).not.toContain(key);
    }
    expect(pm.privateMessagePeer(message, 'a')).toBe('b');
    expect(pm.privateMessagePeer(message, 'b')).toBe('a');
  });

  test('appends the shown peer\'s cosmetics, guild chip included, like a public row', () => {
    const cosmetics = { nameColor: '#ff8800', supporterStar: true, starColor: '#00ccff', tag: 'Raider',
      guildTag: 'VDU', guildColor: '#112233', linkUrl: 'https://example.com' };
    expect(pm.hudPrivateMessageEvent(message, 'b', 'Devotek', 9, false, cosmetics).targetUserId)
      .toBe('FCMHUD/1;m=pm-1;pm=in;pn=Devotek;n=%23ff8800;s=1;c=%2300ccff;gt=VDU;gc=%23112233;t=Raider');
    expect(pm.hudPrivateMessageEvent(message, 'a', 'Dana', 10, true, { supporterStar: true }).targetUserId)
      .toBe('FCMHUD/1;m=pm-1;pm=out;pn=Dana;ph=1;s=1');
    expect(pm.hudPrivateMessageEvent(message, 'a', 'Dana', 11, false, {}).targetUserId)
      .toBe('FCMHUD/1;m=pm-1;pm=out;pn=Dana');
  });

  test('resolves each user\'s cosmetics once and never throws', async () => {
    const { attachCosmeticsToHistory } = require('../src/services/cosmetics/cosmeticsService');
    attachCosmeticsToHistory.mockImplementationOnce(async (payloads) => payloads.map((payload) =>
      (payload.userId === 'u-star' ? Object.assign(payload, { badges: ['supporter'], nameColor: '#ff8800' }) : payload)));
    const map = await pm.hudCosmeticsForUsers(['u-star', 'u-plain', 'u-star', '']);
    expect(attachCosmeticsToHistory.mock.calls[0][0].map((payload) => payload.userId)).toEqual(['u-star', 'u-plain']);
    expect(map.get('u-star')).toEqual({ supporterStar: true, nameColor: '#ff8800' });
    expect(map.get('u-plain')).toEqual({});
    attachCosmeticsToHistory.mockRejectedValueOnce(new Error('redis down'));
    expect((await pm.hudCosmeticsForUsers(['u-star'])).size).toBe(0);
  });

  test('rejects malformed or self-addressed websocket payloads', () => {
    expect(pm.readHudPrivateMessage({ ...message, isPrivate: true })).toEqual(message);
    expect(pm.readHudPrivateMessage({ ...message, recipientId: 'a' })).toBeNull();
    expect(pm.readHudPrivateMessage({ ...message, content: 5 })).toBeNull();
    expect(pm.readHudPrivateMessage(null)).toBeNull();
  });

  test('the delivery registry is notified once per valid PM and never throws', () => {
    const delivered = [];
    pm.registerHudPrivateMessageDelivery((value) => delivered.push(value.id));
    pm.notifyHudPrivateMessage(message);
    pm.notifyHudPrivateMessage({ bogus: true });
    pm.registerHudPrivateMessageDelivery(() => { throw new Error('boom'); });
    expect(() => pm.notifyHudPrivateMessage(message)).not.toThrow();
    expect(delivered).toEqual(['pm-1']);
    pm.registerHudPrivateMessageDelivery(() => {});
  });
});

describe('recipient resolution', () => {
  test('matches the chat name case-insensitively and returns the shown name', async () => {
    prismaMock.user.findMany.mockResolvedValue([user('u1', { chatName: 'Bob' }, ['BobFO76'])]);
    await expect(pm.resolvePrivateMessageRecipient('bob')).resolves.toEqual({ kind: 'one', userId: 'u1', name: 'Bob' });
    const where = prismaMock.user.findMany.mock.calls[0][0].where;
    expect(where.OR).toContainEqual({ chatName: { equals: 'bob', mode: 'insensitive' } });
    expect(where.OR).toContainEqual({ hudPairingTokensLinked: { some: { revokedAt: null, fo76Name: { equals: 'bob', mode: 'insensitive' } } } });
  });

  test('a chat name hides the account\'s other names, so a stale FO76 name does not match', async () => {
    prismaMock.user.findMany.mockResolvedValue([user('u1', { chatName: 'Bob' }, ['BobFO76'])]);
    await expect(pm.resolvePrivateMessageRecipient('BobFO76')).resolves.toEqual({ kind: 'none' });
  });

  test('matches a linked in-game name and reports ambiguity across accounts', async () => {
    prismaMock.user.findMany.mockResolvedValue([user('u2', {}, ['Wastelander'])]);
    await expect(pm.resolvePrivateMessageRecipient('WASTELANDER')).resolves
      .toEqual({ kind: 'one', userId: 'u2', name: 'Wastelander' });
    prismaMock.user.findMany.mockResolvedValue([user('u2', {}, ['Twin']), user('u3', { username: 'twin' })]);
    await expect(pm.resolvePrivateMessageRecipient('Twin')).resolves.toEqual({ kind: 'many' });
    prismaMock.user.findMany.mockResolvedValue([]);
    await expect(pm.resolvePrivateMessageRecipient('Nobody')).resolves.toEqual({ kind: 'none' });
  });

  test('display names prefer chat name, then the newest linked FO76 name, then the profile', async () => {
    prismaMock.user.findMany.mockResolvedValue([
      user('a', { chatName: 'Chatty' }), user('b', {}, ['Newest', 'Older']), user('c', { username: 'RealName' }),
    ]);
    const names = await pm.chatDisplayNames(['a', 'b', 'c', 'missing']);
    expect([...names]).toEqual([['a', 'Chatty'], ['b', 'Newest'], ['c', 'RealName'], ['missing', 'unknown']]);
  });
});

describe('reply target and backfill', () => {
  test('the reply target is the partner of the most recent conversation in either direction', async () => {
    prismaMock.privateConversation.findFirst.mockResolvedValue({ userAId: 'me', userBId: 'carol' });
    await expect(pm.lastPrivateMessagePartner('me')).resolves.toBe('carol');
    prismaMock.privateConversation.findFirst.mockResolvedValue({ userAId: 'dave', userBId: 'me' });
    await expect(pm.lastPrivateMessagePartner('me')).resolves.toBe('dave');
    expect(prismaMock.privateConversation.findFirst.mock.calls[0][0]).toMatchObject({
      where: { OR: [{ userAId: 'me' }, { userBId: 'me' }], lastMessageAt: { not: null } },
      orderBy: { lastMessageAt: 'desc' },
    });
    prismaMock.privateConversation.findFirst.mockResolvedValue(null);
    await expect(pm.lastPrivateMessagePartner('me')).resolves.toBeNull();
  });

  test('backfill is bounded, oldest first, and drops blocked pairs in both directions', async () => {
    getBlockedIds.mockResolvedValue(new Set(['blocked']));
    getBlockerIds.mockResolvedValue(new Set(['blocker']));
    const row = (id, senderId, other, minute) => ({ id, senderId, content: id,
      createdAt: new Date(Date.UTC(2026, 11, 2, 0, minute)), conversation: { userAId: 'me', userBId: other } });
    prismaMock.privateMessage.findMany.mockResolvedValue([
      row('newest', 'me', 'bob', 4), row('hidden-1', 'blocked', 'blocked', 3),
      row('hidden-2', 'me', 'blocker', 2), row('oldest', 'bob', 'bob', 1),
    ]);
    const result = await pm.recentPrivateMessagesForHud('me');
    expect(result.map((m) => m.id)).toEqual(['oldest', 'newest']);
    expect(result[0]).toMatchObject({ senderId: 'bob', recipientId: 'me' });
    expect(result[1]).toMatchObject({ senderId: 'me', recipientId: 'bob' });
    expect(prismaMock.privateMessage.findMany.mock.calls[0][0]).toMatchObject({
      where: { isDeleted: false, conversation: { OR: [{ userAId: 'me' }, { userBId: 'me' }] } },
      orderBy: { createdAt: 'desc' }, take: pm.HUD_PM_BACKFILL_LIMIT,
    });
  });
});

describe('governed PM send shared by pm:send and the HUD', () => {
  function governed(overrides = {}) {
    const state = { broadcasts: [], hud: [], shadowMuted: [], sent: [] };
    class PrivateMessageUnavailableError extends Error {}
    class PrivateConversationAccessError extends Error {}
    const message = { id: 'pm-9', senderId: 'me', recipientId: 'bob', content: 'hi :)', createdAt: 'now' };
    const bindings = {
      emojifyShortcodes: (text) => text.replace(':)', 'SMILE'),
      engineEvaluate: async () => ({ block: false }),
      shadowMute: async (id) => { state.shadowMuted.push(id); },
      getOrCreatePrivateConversation: async () => ({ id: 'conv-1' }),
      sendPrivateMessage: async (senderId, recipientId, content) => { state.sent.push(content); return { ...message, content }; },
      broadcastToUsers: async (payload, userIds) => { state.broadcasts.push({ payload, userIds }); return 2; },
      notifyHudPrivateMessage: (value) => state.hud.push(value),
      PrivateMessageUnavailableError, PrivateConversationAccessError,
      logger: { warn() {}, error() {}, info() {}, debug() {} },
      ...overrides(PrivateMessageUnavailableError),
    };
    const fn = loader(path.join(__dirname, '../src')).selected('websocket/handlers', 'sendGovernedPrivateMessage', bindings);
    return { fn, state };
  }

  test('stores once, broadcasts the pm:message to both users and notifies their HUDs', async () => {
    const { fn, state } = governed(() => ({}));
    const result = await fn({ id: 'me' }, 'bob', 'hi :)');
    expect(result).toMatchObject({ ok: true, message: { id: 'pm-9', content: 'hi SMILE' } });
    expect(state.sent).toEqual(['hi SMILE']);
    expect(state.broadcasts).toEqual([{ payload: { type: 'pm:message', payload: { ...result.message, isPrivate: true } }, userIds: ['me', 'bob'] }]);
    expect(state.hud).toEqual([result.message]);
  });

  test('automod blocks before storage and shadow-mutes spam', async () => {
    const { fn, state } = governed(() => ({ engineEvaluate: async () => ({ block: true, customMessage: 'Spam detected' }) }));
    await expect(fn({ id: 'me' }, 'bob', 'buy now')).resolves.toEqual({ ok: false, error: 'Spam detected', shadowMuted: true });
    expect(state.shadowMuted).toEqual(['me']);
    expect(state.sent).toEqual([]);
    expect(state.hud).toEqual([]);
  });

  test('service refusals keep their generic messages and deliver nothing', async () => {
    const { fn, state } = governed((Unavailable) => ({
      sendPrivateMessage: async () => { throw new Unavailable('Message unavailable.'); },
    }));
    await expect(fn({ id: 'me' }, 'bob', 'hi')).resolves.toEqual({ ok: false, error: 'Message unavailable.' });
    expect(state.broadcasts).toEqual([]);
    expect(state.hud).toEqual([]);
  });

  test('a mismatched overlay conversation id is refused', async () => {
    const { fn, state } = governed(() => ({}));
    await expect(fn({ id: 'me' }, 'bob', 'hi', { conversationId: 'conv-other' }))
      .resolves.toEqual({ ok: false, error: 'Invalid conversationId.' });
    expect(state.sent).toEqual([]);
  });
});
