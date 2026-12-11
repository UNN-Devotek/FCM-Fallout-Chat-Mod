'use strict';

/** Moderator guild-chat mutes for the HUD General feed: one Redis set per moderator. */

const redis = { sMembers: jest.fn(), sAdd: jest.fn(), sRem: jest.fn() };
jest.mock('../src/config/redis', () => ({ __esModule: true, getRedisClient: jest.fn(async () => redis) }));
jest.mock('../src/config/logger', () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const mutes = require('../src/services/guilds/guildObserverMutes');

beforeEach(() => {
  jest.clearAllMocks();
  redis.sMembers.mockResolvedValue([]);
  redis.sAdd.mockResolvedValue(1);
  redis.sRem.mockResolvedValue(1);
});

test('reads the moderator set and falls back to an empty set when Redis fails', async () => {
  redis.sMembers.mockResolvedValueOnce(['g-1', 'g-2']);
  expect(await mutes.getMutedGuildIds('mod-1')).toEqual(new Set(['g-1', 'g-2']));
  expect(redis.sMembers).toHaveBeenCalledWith('guild:observer-mutes:mod-1');
  redis.sMembers.mockRejectedValueOnce(new Error('down'));
  expect(await mutes.getMutedGuildIds('mod-1')).toEqual(new Set());
});

test('mute adds, unmute removes, and a full list refuses a new guild', async () => {
  expect(await mutes.setGuildObserverMute('mod-1', 'g-1', true)).toBe(true);
  expect(redis.sAdd).toHaveBeenCalledWith('guild:observer-mutes:mod-1', 'g-1');
  expect(await mutes.setGuildObserverMute('mod-1', 'g-1', false)).toBe(true);
  expect(redis.sRem).toHaveBeenCalledWith('guild:observer-mutes:mod-1', 'g-1');

  const full = Array.from({ length: mutes.GUILD_OBSERVER_MUTE_LIMIT }, (_, i) => `g-${i + 10}`);
  redis.sAdd.mockClear();
  redis.sMembers.mockResolvedValueOnce(full);
  expect(await mutes.setGuildObserverMute('mod-1', 'g-new', true)).toBe(false);
  expect(redis.sAdd).not.toHaveBeenCalled();
  redis.sMembers.mockResolvedValueOnce(full);
  expect(await mutes.setGuildObserverMute('mod-1', 'g-10', true)).toBe(true);
});

test('a failed write rejects instead of reporting success', async () => {
  redis.sAdd.mockRejectedValueOnce(new Error('down'));
  await expect(mutes.setGuildObserverMute('mod-1', 'g-1', true)).rejects.toThrow();
});
