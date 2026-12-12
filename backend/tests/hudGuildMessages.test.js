'use strict';

/**
 * HUD guild chat: the capability gate, the per-viewer guild event and membership marker,
 * payload validation, backfill privacy and the delivery hook guildChatService calls.
 */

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
  guildMember: { findUnique: jest.fn() },
  guildMessage: { findMany: jest.fn() },
  guildInvite: { count: jest.fn() },
  guildApplication: { count: jest.fn() },
};

const { getBlockedIds } = require('../src/services/blockService');
const { attachCosmeticsToHistory } = require('../src/services/cosmetics/cosmeticsService');
const SUPPORTER = { nameColor: '#ff8800', badges: ['supporter'], starColor: '#00ccff', tag: 'Raider; 1',
  guildTag: 'VDU', guildColor: '#112233', effectId: 'fade' };
const guild = require('../src/services/relay/hudGuildMessages');
const pm = require('../src/services/relay/hudPrivateMessages');
const capability = require('../src/services/relay/clientCapability');

beforeEach(() => {
  jest.clearAllMocks();
  getBlockedIds.mockResolvedValue(new Set());
});

describe('capability gate', () => {
  test('only widgets at or above the guild version receive guild chat', () => {
    expect(capability.MIN_HUD_GUILD_MESSAGES_VERSION).toBe('2.10.156');
    expect(capability.supportsHudGuildMessages('2.10.156')).toBe(true);
    expect(capability.supportsHudGuildMessages('2.11.0')).toBe(true);
    expect(capability.supportsHudGuildMessages('2.10.155')).toBe(false);
    expect(capability.supportsHudGuildMessages(undefined)).toBe(false);
    capability.rememberTokenClientVersion('guild-token-new', '2.10.156');
    capability.rememberTokenClientVersion('guild-token-old', '2.10.155');
    expect(capability.tokenSupportsHudGuildMessages('guild-token-new')).toBe(true);
    expect(capability.tokenSupportsHudGuildMessages('guild-token-old')).toBe(false);
    expect(capability.tokenSupportsHudGuildMessages('guild-token-unknown')).toBe(false);
  });

  test('the guild snapshot budget fits beside the static and Server history', () => {
    expect(guild.HUD_GUILD_PRIVATE_ROW_BUDGET).toBe(guild.HUD_GUILD_PM_BACKFILL_LIMIT + guild.HUD_GUILD_BACKFILL_LIMIT + 1);
    // 75 static + (50 - budget) Server + budget private rows + HISTORY-DONE stays within 128.
    expect(75 + 50 + 1).toBeLessThanOrEqual(128);
    expect(guild.HUD_GUILD_PRIVATE_ROW_BUDGET).toBeLessThan(50);
  });
});

describe('per-viewer guild event', () => {
  const message = { id: 'gm-1', guildId: 'g-1', senderId: 'a', senderName: 'Vault Dweller;76',
    content: 'hi; there=1', createdAt: '2026-12-09T00:00:00.000Z' };

  test('carries direction, encoded sender name and history flag in new carrier keys', () => {
    const incoming = guild.hudGuildMessageEvent(message, 'b', 42);
    expect(JSON.parse(JSON.stringify(incoming))).toEqual({
      id: 42, kind: 'chat.message', channel: 'system', messageId: 'gm-1', senderUserId: 'system',
      senderDisplayName: 'FCM', targetUserId: 'FCMHUD/1;m=gm-1;gm=in;gn=Vault%20Dweller%3B76',
      body: 'hi; there=1', createdAt: '2026-12-09T00:00:00.000Z',
    });
    // Replay paths must keep this carrier instead of re-encoding cosmetics.
    expect(pm.isHudPrivateMessageEvent(incoming)).toBe(true);
    expect(guild.hudGuildMessageEvent(message, 'a', 43, true).targetUserId)
      .toBe('FCMHUD/1;m=gm-1;gm=out;gn=Vault%20Dweller%3B76;gh=1');
    const keys = guild.hudGuildMessageEvent(message, 'a', 1, true).targetUserId
      .slice('FCMHUD/1;'.length).split(';').map((pair) => pair.split('=')[0]);
    for (const key of keys.filter((k) => k !== 'm')) {
      expect(['n', 's', 'c', 'gt', 'gc', 't', 'u', 'h', 'g', 'q', 'pm', 'pn', 'ph']).not.toContain(key);
    }
  });

  test('appends the sender\'s cosmetics like a public row, minus the redundant guild chip', () => {
    const decorated = guild.readHudGuildMessage({ id: 'gm-9', channelId: 'g-1', userId: 'a', username: 'Devotek',
      content: 'test', source: 'guild', createdAt: '2026-12-09T00:00:00.000Z', ...SUPPORTER });
    expect(decorated.cosmetics).toEqual({ nameColor: '#ff8800', supporterStar: true, starColor: '#00ccff',
      tag: 'Raider; 1', guildTag: 'VDU', guildColor: '#112233' });
    expect(guild.hudGuildMessageEvent(decorated, 'a', 5).targetUserId)
      .toBe('FCMHUD/1;m=gm-9;gm=out;gn=Devotek;n=%23ff8800;s=1;c=%2300ccff;t=Raider%3B%201');
    expect(guild.hudGuildMessageEvent(decorated, 'b', 6, true).targetUserId)
      .toBe('FCMHUD/1;m=gm-9;gm=in;gn=Devotek;gh=1;n=%23ff8800;s=1;c=%2300ccff;t=Raider%3B%201');
    // An observed row keeps `gt` as the guild label; the sender's chip never overrides it.
    expect(guild.hudGuildObserverEvent(decorated, 'VDU', 7).targetUserId)
      .toBe('FCMHUD/1;m=gm-9;gm=obs;gn=Devotek;gt=VDU;n=%23ff8800;s=1;c=%2300ccff;t=Raider%3B%201');
    // A player without cosmetics keeps the original byte-identical carrier.
    expect(guild.hudGuildMessageEvent(message, 'b', 8).targetUserId)
      .toBe('FCMHUD/1;m=gm-1;gm=in;gn=Vault%20Dweller%3B76');
  });

  test('the membership marker names the guild, says there is none and counts pending items', () => {
    const status = (membership, pending = 0) => ({ membership, pending });
    const member = guild.hudGuildStateEvent(status({ guildId: 'g-1', name: 'Brotherhood; East', tag: 'BOS' }), 7);
    expect(member).toMatchObject({ id: 7, channel: 'system', senderUserId: 'system', body: guild.HUD_GUILD_STATE_BODY,
      targetUserId: 'FCMHUD/1;gs=1;gst=BOS;gsn=Brotherhood%3B%20East' });
    expect(guild.hudGuildStateEvent(status({ guildId: 'g-1', name: 'NoTag', tag: null }), 8).targetUserId)
      .toBe('FCMHUD/1;gs=1;gst=;gsn=NoTag');
    expect(guild.hudGuildStateEvent(status(null), 9).targetUserId).toBe('FCMHUD/1;gs=0');
    expect(guild.hudGuildStateEvent(status(null, 2), 10).targetUserId).toBe('FCMHUD/1;gs=0;gp=2');
    expect(guild.hudGuildStateEvent(status({ guildId: 'g-1', name: 'N', tag: 'T' }, 250), 11).targetUserId)
      .toBe('FCMHUD/1;gs=1;gst=T;gsn=N;gp=99');
    expect(pm.isHudPrivateMessageEvent(member)).toBe(true);
  });

  test('reads only well-formed guild chat payloads', () => {
    const payload = { id: 'gm-2', channelId: 'g-1', userId: 'u-1', username: ' Bob ', content: 'yo',
      source: 'guild', createdAt: '2026-12-09T01:00:00.000Z', avatarUrl: null };
    expect(guild.readHudGuildMessage(payload)).toEqual({ id: 'gm-2', guildId: 'g-1', senderId: 'u-1',
      senderName: 'Bob', content: 'yo', createdAt: '2026-12-09T01:00:00.000Z' });
    expect(guild.readHudGuildMessage({ ...payload, username: '' }).senderName).toBe('unknown');
    expect(guild.readHudGuildMessage({ ...payload, source: 'relay' })).toBeNull();
    expect(guild.readHudGuildMessage({ ...payload, content: '' })).toBeNull();
    expect(guild.readHudGuildMessage({ ...payload, channelId: undefined })).toBeNull();
    expect(guild.readHudGuildMessage(null)).toBeNull();
    expect(guild.readHudGuildMessage([payload])).toBeNull();
  });
});

describe('membership and backfill', () => {
  test('a disbanded guild counts as no guild', async () => {
    prismaMock.guildMember.findUnique.mockResolvedValueOnce(null);
    expect(await guild.hudGuildMembership('u-1')).toBeNull();
    prismaMock.guildMember.findUnique.mockResolvedValueOnce({ guild: { id: 'g-1', name: 'Gone', tag: 'GN', disbandedAt: new Date() } });
    expect(await guild.hudGuildMembership('u-1')).toBeNull();
    prismaMock.guildMember.findUnique.mockResolvedValueOnce({ guild: { id: 'g-1', name: 'Live', tag: 'LV', disbandedAt: null } });
    expect(await guild.hudGuildMembership('u-1')).toEqual({ guildId: 'g-1', name: 'Live', tag: 'LV' });
  });

  test('status counts live invites for a non-member and pending applications for recruit managers', async () => {
    const now = new Date('2026-12-09T12:00:00Z');
    prismaMock.guildMember.findUnique.mockResolvedValueOnce(null);
    prismaMock.guildInvite.count.mockResolvedValueOnce(3);
    expect(await guild.hudGuildStatus('u-1', now)).toEqual({ membership: null, pending: 3 });
    const inviteWhere = prismaMock.guildInvite.count.mock.calls[0][0].where;
    expect(inviteWhere).toMatchObject({ inviteeId: 'u-1', status: 'pending', guild: { disbandedAt: null } });
    expect(inviteWhere.createdAt.gt.getTime()).toBeLessThan(now.getTime());

    prismaMock.guildMember.findUnique.mockResolvedValueOnce({ rank: 'member',
      guild: { id: 'g-1', name: 'Live', tag: 'LV', disbandedAt: null } });
    expect(await guild.hudGuildStatus('u-1', now)).toEqual({
      membership: { guildId: 'g-1', name: 'Live', tag: 'LV' }, pending: 0 });
    expect(prismaMock.guildApplication.count).not.toHaveBeenCalled();

    prismaMock.guildMember.findUnique.mockResolvedValueOnce({ rank: 'officer',
      guild: { id: 'g-1', name: 'Live', tag: 'LV', disbandedAt: null } });
    prismaMock.guildApplication.count.mockResolvedValueOnce(4);
    expect((await guild.hudGuildStatus('u-1', now)).pending).toBe(4);
    expect(prismaMock.guildApplication.count.mock.calls[0][0].where).toMatchObject({ guildId: 'g-1', status: 'pending' });
  });

  test('backfill is oldest first, bounded and drops senders the viewer blocked', async () => {
    getBlockedIds.mockResolvedValue(new Set(['u-blocked']));
    prismaMock.guildMessage.findMany.mockResolvedValue([
      { id: 'gm-3', userId: 'u-2', username: 'Carol', content: 'newest', createdAt: new Date('2026-12-09T03:00:00Z') },
      { id: 'gm-2', userId: 'u-blocked', username: 'Troll', content: 'spam', createdAt: new Date('2026-12-09T02:00:00Z') },
      { id: 'gm-1', userId: 'u-1', username: '', content: 'oldest', createdAt: new Date('2026-12-09T01:00:00Z') },
    ]);
    const rows = await guild.recentGuildMessagesForHud('u-1', 'g-1');
    expect(prismaMock.guildMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { guildId: 'g-1', isDeleted: false }, orderBy: { createdAt: 'desc' }, take: guild.HUD_GUILD_BACKFILL_LIMIT,
    }));
    expect(rows.map((row) => row.id)).toEqual(['gm-1', 'gm-3']);
    expect(rows[0]).toMatchObject({ senderId: 'u-1', senderName: 'unknown', createdAt: '2026-12-09T01:00:00.000Z' });
    expect(rows[0].cosmetics).toBeUndefined();
  });

  test('backfill rows carry each sender\'s current cosmetics', async () => {
    prismaMock.guildMessage.findMany.mockResolvedValue([
      { id: 'gm-5', userId: 'u-star', username: 'Star', content: 'hello', createdAt: new Date('2026-12-09T03:00:00Z') },
      { id: 'gm-4', userId: 'u-plain', username: 'Plain', content: 'hi', createdAt: new Date('2026-12-09T02:00:00Z') },
    ]);
    attachCosmeticsToHistory.mockImplementationOnce(async (payloads) => payloads.map((payload) =>
      (payload.userId === 'u-star' ? Object.assign(payload, SUPPORTER) : payload)));
    const rows = await guild.recentGuildMessagesForHud('u-1', 'g-1');
    expect(attachCosmeticsToHistory.mock.calls[0][0].map((payload) => payload.userId)).toEqual(['u-plain', 'u-star']);
    expect(rows[0].cosmetics).toBeUndefined();
    expect(rows[1].cosmetics).toMatchObject({ supporterStar: true, nameColor: '#ff8800' });
  });
});

describe('delivery hook', () => {
  test('passes valid rows with their members to the relay and never throws', () => {
    const delivery = jest.fn();
    guild.registerHudGuildMessageDelivery(delivery);
    const payload = { id: 'gm-9', channelId: 'g-1', userId: 'u-1', username: 'Ann', content: 'hey',
      source: 'guild', createdAt: '2026-12-09T05:00:00.000Z' };
    guild.notifyHudGuildMessage(payload, ['u-1', 'u-2']);
    expect(delivery).toHaveBeenCalledWith(expect.objectContaining({ id: 'gm-9', senderName: 'Ann' }), ['u-1', 'u-2']);

    guild.notifyHudGuildMessage({ ...payload, source: 'relay' }, ['u-1']);
    expect(delivery).toHaveBeenCalledTimes(1);

    guild.registerHudGuildMessageDelivery(() => { throw new Error('relay down'); });
    expect(() => guild.notifyHudGuildMessage(payload, ['u-1'])).not.toThrow();
    guild.registerHudGuildMessageDelivery(() => {});
  });
});

describe('status hook', () => {
  test('only guild events refresh the marker and a failing relay never throws', () => {
    const delivery = jest.fn();
    guild.registerHudGuildStatusDelivery(delivery);
    guild.notifyHudGuildStatus(['u-1', 'u-2'], 'guild:member-joined');
    expect(delivery).toHaveBeenCalledWith(['u-1', 'u-2']);
    guild.notifyHudGuildStatus(['u-1'], 'chat:message');
    guild.notifyHudGuildStatus([], 'guild:updated');
    expect(delivery).toHaveBeenCalledTimes(1);
    guild.registerHudGuildStatusDelivery(() => { throw new Error('relay down'); });
    expect(() => guild.notifyHudGuildStatus(['u-1'], 'guild:updated')).not.toThrow();
    guild.registerHudGuildStatusDelivery(() => {});
  });
});
