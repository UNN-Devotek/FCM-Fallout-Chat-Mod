'use strict';

/**
 * Guild tag decoration through the cosmetics pipeline (cosmeticsService):
 * the live chat frame (attachCosmetics) and history rows (attachCosmeticsToHistory)
 * both carry guildTag/guildColor, independent of SUPPORTER_TIER_ENABLED.
 */

const prismaMock = {
  user: { findUnique: jest.fn(), findFirst: jest.fn() },
  userCosmetic: { findUnique: jest.fn(), upsert: jest.fn() },
  supporterEntitlement: { findUnique: jest.fn() },
  guildMember: { findUnique: jest.fn() },
  auditLog: { create: jest.fn().mockResolvedValue({}) },
};
const redisMock = { get: jest.fn(), set: jest.fn(), del: jest.fn() };

jest.mock('../src/config/prisma', () => ({ __esModule: true, default: prismaMock }));
jest.mock('../src/config/redis', () => ({ getRedisClient: jest.fn().mockResolvedValue(redisMock) }));
jest.mock('../src/websocket/handlers', () => ({ broadcast: jest.fn(), refreshClientCosmetics: jest.fn() }));

const env = require('../src/config/environment');
const svc = require('../src/services/cosmetics/cosmeticsService');
const { DEFAULT_GUILD_COLOR, resolveGuildColor } = require('../src/services/guilds/guildPolicy');

const ORIGINAL_SUPPORTER = env.SUPPORTER_TIER_ENABLED;
const ORIGINAL_GUILDS = process.env.GUILDS_ENABLED;

beforeEach(() => {
  jest.clearAllMocks();
  env.SUPPORTER_TIER_ENABLED = false;
  process.env.GUILDS_ENABLED = 'true';
  redisMock.get.mockResolvedValue(null);
  redisMock.set.mockResolvedValue('OK');
  prismaMock.guildMember.findUnique.mockImplementation(async ({ where }) => (
    where.userId === 'member-1'
      ? { guild: { tag: 'VLT', colorPresetId: DEFAULT_GUILD_COLOR, disbandedAt: null } }
      : where.userId === 'disbanded-1'
        ? { guild: { tag: 'OLD', colorPresetId: DEFAULT_GUILD_COLOR, disbandedAt: new Date() } }
        : where.userId === 'untagged-1'
          ? { guild: { tag: null, colorPresetId: DEFAULT_GUILD_COLOR, disbandedAt: null } }
          : null
  ));
});

afterAll(() => {
  env.SUPPORTER_TIER_ENABLED = ORIGINAL_SUPPORTER;
  if (ORIGINAL_GUILDS === undefined) delete process.env.GUILDS_ENABLED;
  else process.env.GUILDS_ENABLED = ORIGINAL_GUILDS;
});

describe('guild tag decoration', () => {
  test('resolveCosmetics adds the guild tag and colour without touching supporter rows', async () => {
    const resolved = await svc.resolveCosmetics('member-1');
    expect(resolved).toMatchObject({ guildTag: 'VLT', guildColor: resolveGuildColor(DEFAULT_GUILD_COLOR), tier: 'none', tag: null });
    expect(prismaMock.userCosmetic.findUnique).not.toHaveBeenCalled();
    expect(redisMock.set).toHaveBeenCalledWith('cosmetics:resolved:member-1', expect.any(String), { EX: 60 });
  });

  test('no tag for non-members, disbanded guilds, or guilds without a tag', async () => {
    for (const userId of ['nobody-1', 'disbanded-1', 'untagged-1']) {
      const resolved = await svc.resolveCosmetics(userId);
      expect(resolved.guildTag).toBeUndefined();
    }
  });

  test('the live frame carries guildTag/guildColor', async () => {
    const payload = { id: 'm1', userId: 'member-1', content: 'hi', source: 'game' };
    await svc.attachCosmetics(payload);
    expect(payload).toMatchObject({ guildTag: 'VLT', guildColor: resolveGuildColor(DEFAULT_GUILD_COLOR) });
  });

  test('history rows (snake_case user_id) carry the same tag; others stay byte-identical', async () => {
    const rows = [
      { id: 'h1', user_id: 'member-1', content: 'a', source: 'game' },
      { id: 'h2', user_id: 'nobody-1', content: 'b', source: 'game' },
      { id: 'h3', user_id: 'member-1', content: 'c', source: 'bot' },
    ];
    await svc.attachCosmeticsToHistory(rows);
    expect(rows[0]).toMatchObject({ guildTag: 'VLT' });
    expect(rows[1]).toEqual({ id: 'h2', user_id: 'nobody-1', content: 'b', source: 'game' });
    expect(rows[2]).toEqual({ id: 'h3', user_id: 'member-1', content: 'c', source: 'bot' });
    expect(prismaMock.guildMember.findUnique).toHaveBeenCalledTimes(2);
  });

  test('GUILDS_ENABLED=false removes the tag and, with supporters off, every lookup', async () => {
    process.env.GUILDS_ENABLED = 'false';
    const payload = { id: 'm2', userId: 'member-1', content: 'hi', source: 'game' };
    await svc.attachCosmetics(payload);
    expect(payload.guildTag).toBeUndefined();
    expect(redisMock.get).not.toHaveBeenCalled();
    expect(prismaMock.guildMember.findUnique).not.toHaveBeenCalled();
  });

  test('refreshCosmeticsFor busts the cache and re-resolves each distinct user once', async () => {
    await svc.refreshCosmeticsFor(['member-1', 'member-1', '']);
    expect(redisMock.del).toHaveBeenCalledTimes(1);
    expect(redisMock.del).toHaveBeenCalledWith('cosmetics:resolved:member-1');
    expect(prismaMock.guildMember.findUnique).toHaveBeenCalledTimes(1);
    expect(redisMock.set).toHaveBeenCalledWith('cosmetics:resolved:member-1', expect.stringContaining('"guildTag":"VLT"'), { EX: 60 });
  });
});
