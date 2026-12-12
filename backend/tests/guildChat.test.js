'use strict';

/**
 * Guild chat: sendGuildMessage (the one send path behind `guild:send` and `/c`)
 * and the `/c` command routing in commandService.
 */

describe('sendGuildMessage', () => {
  let sendGuildMessage;
  let prisma;
  let membership;
  let verdict;
  let broadcast;
  const USER = {
    id: 'user-1', username: 'wanderer', chatName: null, discordId: '100000000000000001', discordUsername: 'wand',
    discordDisplayName: 'Wanderer', steamDisplayName: null, installToken: null, isBanned: false, isMuted: false,
    muteExpiresAt: null, muteReason: null, muteCategory: null,
  };

  beforeEach(() => {
    jest.resetModules();
    membership = { guildId: 'guild-1', rank: 'member' };
    verdict = { block: false };
    broadcast = jest.fn().mockResolvedValue(2);
    prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ ...USER }) },
      guildMessage: { create: jest.fn().mockResolvedValue({}) },
      guild: { update: jest.fn().mockResolvedValue({}) },
      guildMember: { findMany: jest.fn().mockResolvedValue([{ userId: 'user-1' }, { userId: 'user-2' }]) },
    };
    jest.doMock('../src/config/logger', () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
    jest.doMock('../src/config/prisma', () => ({ __esModule: true, default: prisma }));
    jest.doMock('../src/services/guilds/guildService', () => ({
      __esModule: true,
      getMembership: jest.fn(async () => membership),
      displayNameOf: (user) => user.discordDisplayName || user.username,
    }));
    jest.doMock('../src/services/autoModEngine', () => ({ __esModule: true, engineEvaluate: jest.fn(async () => verdict) }));
    jest.doMock('../src/services/avatarService', () => ({ __esModule: true, buildAvatarUrl: () => null }));
    jest.doMock('../src/services/blockService', () => ({ __esModule: true, getBlockedIds: jest.fn(async () => new Set()) }));
    jest.doMock('../src/services/cosmetics/cosmeticsService', () => ({
      __esModule: true,
      attachCosmetics: jest.fn(async (payload) => Object.assign(payload, { guildTag: 'VLT' })),
      attachCosmeticsToHistory: jest.fn(async (rows) => rows),
    }));
    jest.doMock('../src/websocket/handlers', () => ({ __esModule: true, broadcastToGuildMembers: broadcast }));
    ({ sendGuildMessage } = require('../src/services/guilds/guildChatService'));
  });

  test('persists a guild row, decorates the frame with the guild tag and fans out to members only', async () => {
    const result = await sendGuildMessage({ userId: 'user-1', content: '  raid at 8  ' });
    expect(result).toMatchObject({ ok: true, guildId: 'guild-1' });
    expect(prisma.guildMessage.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      id: result.messageId, guildId: 'guild-1', userId: 'user-1', username: 'Wanderer', content: 'raid at 8', source: 'guild',
    }) });
    expect(broadcast).toHaveBeenCalledWith(
      { type: 'chat:message', payload: expect.objectContaining({ id: result.messageId, channelId: 'guild-1', source: 'guild', guildTag: 'VLT', content: 'raid at 8' }) },
      ['user-1', 'user-2'],
    );
    expect(prisma.guild.update).toHaveBeenCalledWith({ where: { id: 'guild-1' }, data: { lastMessageAt: expect.any(Date) } });
  });

  test('refuses non-members with the guild-less message and writes nothing', async () => {
    membership = null;
    await expect(sendGuildMessage({ userId: 'user-1', content: 'hello' })).resolves.toEqual({ ok: false, reason: 'not_member', message: 'You are not in a guild.' });
    expect(prisma.guildMessage.create).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  test('muted users get the mute detail; banned users are refused', async () => {
    const until = new Date(Date.now() + 60_000);
    prisma.user.findUnique.mockResolvedValueOnce({ ...USER, isMuted: true, muteExpiresAt: until, muteReason: 'spam', muteCategory: 'spam' });
    await expect(sendGuildMessage({ userId: 'user-1', content: 'x' })).resolves.toMatchObject({
      ok: false, reason: 'muted', mute: { until: until.toISOString(), reason: 'spam', category: 'spam' },
    });
    prisma.user.findUnique.mockResolvedValueOnce({ ...USER, isBanned: true });
    await expect(sendGuildMessage({ userId: 'user-1', content: 'x' })).resolves.toMatchObject({ ok: false, reason: 'banned' });
    expect(prisma.guildMessage.create).not.toHaveBeenCalled();
  });

  test('runs automod with the guild id as the channel and honours a block', async () => {
    verdict = { block: true, customMessage: 'Nope.' };
    await expect(sendGuildMessage({ userId: 'user-1', content: 'bad words' })).resolves.toEqual({ ok: false, reason: 'blocked', message: 'Nope.' });
    const { engineEvaluate } = require('../src/services/autoModEngine');
    expect(engineEvaluate).toHaveBeenCalledWith('bad words', 'guild-1', expect.objectContaining({ id: 'user-1' }));
    expect(prisma.guildMessage.create).not.toHaveBeenCalled();
  });

  test('validates content and length', async () => {
    await expect(sendGuildMessage({ userId: 'user-1', content: '   ' })).resolves.toMatchObject({ ok: false, reason: 'invalid' });
    await expect(sendGuildMessage({ userId: 'user-1', content: 'x'.repeat(501) })).resolves.toMatchObject({ ok: false, reason: 'too_long' });
  });
});

describe('/c command routing', () => {
  let tryHandleCommand;
  let mockSend;
  let mockGuildText;

  beforeEach(() => {
    jest.resetModules();
    mockSend = jest.fn();
    jest.doMock('../src/config/logger', () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
    jest.doMock('../src/config/prisma', () => ({ __esModule: true, default: { chatCommand: { findMany: jest.fn().mockResolvedValue([]) } } }));
    jest.doMock('../src/services/serverStatusService', () => ({ __esModule: true, getServerStatus: jest.fn() }));
    jest.doMock('../src/services/nukeCodesService', () => ({ __esModule: true, getNukeCodes: jest.fn() }));
    jest.doMock('../src/services/campService', () => ({ __esModule: true, getCampItem: jest.fn() }));
    jest.doMock('../src/services/onlinePresenceService', () => ({ __esModule: true, getGlobalOnlineCount: jest.fn() }));
    jest.doMock('../src/services/playerListService', () => ({ __esModule: true, getServerPlayersForUser: jest.fn() }));
    jest.doMock('../src/services/giveawayService', () => ({
      __esModule: true, createGiveaway: jest.fn(), joinGiveaway: jest.fn(), leaveGiveaway: jest.fn(), cancelGiveaway: jest.fn(),
      listActive: jest.fn().mockResolvedValue([]), listRecent: jest.fn().mockResolvedValue([]), GiveawayError: class GiveawayError extends Error {},
    }));
    jest.doMock('../src/services/guilds/guildChatService', () => ({ __esModule: true, sendGuildMessage: mockSend }));
    mockGuildText = jest.fn();
    jest.doMock('../src/services/relay/hudGuildCommands', () => ({ __esModule: true, runGuildTextCommand: mockGuildText }));
    ({ tryHandleCommand } = require('../src/services/commandService'));
  });

  test('/c <message> sends through the guild chat path and reports actionType guild', async () => {
    mockSend.mockResolvedValue({ ok: true, messageId: 'msg-1', guildId: 'guild-1', createdAt: 'now', payload: {} });
    const result = await tryHandleCommand('/c meet at the vault', 'user-1', 'Wanderer', 'chan-1', 'General');
    expect(mockSend).toHaveBeenCalledWith({ userId: 'user-1', content: 'meet at the vault' });
    expect(result).toEqual({ handled: true, actionType: 'guild', guildId: 'guild-1', messageId: 'msg-1', targetChannelId: 'guild-1' });
  });

  test('/c without a message shows usage and sends nothing', async () => {
    const result = await tryHandleCommand('/c', 'user-1', 'Wanderer', 'chan-1', 'General');
    expect(result).toMatchObject({ handled: true, actionType: 'private', botMessage: expect.stringMatching(/^Usage: \/c/) });
    expect(mockSend).not.toHaveBeenCalled();
  });

  test('a refused send becomes a private reply (never a public relay)', async () => {
    mockSend.mockResolvedValue({ ok: false, reason: 'not_member', message: 'You are not in a guild.' });
    const result = await tryHandleCommand('/c hello', 'user-1', 'Wanderer', 'chan-1', 'General');
    expect(result).toEqual({ handled: true, actionType: 'private', botMessage: 'You are not in a guild.', targetChannelId: 'chan-1' });
  });

  test('/guild runs the shared HUD guild command set and answers privately', async () => {
    mockGuildText.mockResolvedValue('[VT] Vault Tec is muted in your General feed.');
    const result = await tryHandleCommand('/guild mute VT', 'user-1', 'Wanderer', 'chan-1', 'General');
    expect(mockGuildText).toHaveBeenCalledWith('user-1', '/guild mute VT');
    expect(result).toEqual({ handled: true, actionType: 'private', botMessage: '[VT] Vault Tec is muted in your General feed.', targetChannelId: 'chan-1' });
  });
});
