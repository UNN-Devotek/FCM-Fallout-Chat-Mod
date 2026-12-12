'use strict';

/** Per-account guild action budgets for the HUD and Discord `/guild` commands. */

const redis = { incr: jest.fn(), expire: jest.fn() };
jest.mock('../src/config/redis', () => ({ __esModule: true, getRedisClient: jest.fn(async () => redis) }));
jest.mock('../src/config/logger', () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const limits = require('../src/services/guilds/guildActionRateLimit');

beforeEach(() => {
  jest.clearAllMocks();
  redis.expire.mockResolvedValue(1);
});

test('mirrors the REST route limits', () => {
  expect(limits.GUILD_ACTION_LIMITS).toEqual({ create: 4, join: 8, manage: 15 });
  expect(limits.GUILD_ACTION_WINDOW_SECONDS).toBe(60);
});

test('counts per account and bucket in a one-minute window and refuses past the limit', async () => {
  const now = 120_000 * 60; // window 120
  redis.incr.mockResolvedValueOnce(1);
  expect(await limits.consumeGuildAction('u-1', 'join', now)).toBe(true);
  expect(redis.incr).toHaveBeenCalledWith('guild:action-rl:join:u-1:120');
  expect(redis.expire).toHaveBeenCalledWith('guild:action-rl:join:u-1:120', 61);

  redis.incr.mockResolvedValueOnce(8);
  expect(await limits.consumeGuildAction('u-1', 'join', now)).toBe(true);
  redis.incr.mockResolvedValueOnce(9);
  expect(await limits.consumeGuildAction('u-1', 'join', now)).toBe(false);
  redis.incr.mockResolvedValueOnce(5);
  expect(await limits.consumeGuildAction('u-1', 'create', now)).toBe(false);
  expect(redis.expire).toHaveBeenCalledTimes(1);
});

test('fails open when Redis is unavailable', async () => {
  redis.incr.mockRejectedValueOnce(new Error('down'));
  expect(await limits.consumeGuildAction('u-1', 'manage')).toBe(true);
});
