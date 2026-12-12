'use strict';

/**
 * The 10-minute guild activity job (jobs/guildActivity): expiry, hold release,
 * the leadership sweep and the activity recompute that only writes changed rows.
 */

const NOW = new Date('2026-12-02T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

let prisma;
let succession;

jest.mock('../src/config/logger', () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('../src/config/prisma', () => ({ __esModule: true, get default() { return prisma; } }));
jest.mock('../src/services/guilds/guildService', () => ({
  __esModule: true,
  findGuildsNeedingSuccession: jest.fn(async () => Object.keys(succession)),
  resolveSuccession: jest.fn(async (guildId) => {
    if (succession[guildId] instanceof Error) throw succession[guildId];
    return succession[guildId];
  }),
}));

const { runGuildActivity } = require('../src/jobs/guildActivity');

beforeEach(() => {
  succession = {};
  prisma = {
    guildInvite: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
    guildApplication: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    guildNameHold: { deleteMany: jest.fn().mockResolvedValue({ count: 3 }) },
    guildMember: {
      findMany: jest.fn().mockResolvedValue([
        { guildId: 'g1', userId: 'a' }, { guildId: 'g1', userId: 'b' }, { guildId: 'g2', userId: 'c' },
      ]),
    },
    guildMessage: { groupBy: jest.fn().mockResolvedValue([{ guildId: 'g1', userId: 'a', _count: { _all: 70 } }]) },
    message: { groupBy: jest.fn().mockResolvedValue([{ userId: 'b', _count: { _all: 4 } }]) },
    guild: {
      findMany: jest.fn().mockResolvedValue([
        // g1: a capped at 50 + b 4 = 54 messages, 2 active, score 104.
        { id: 'g1', memberCount: 2, activeMembers7d: 0, messages7d: 0, activityScore: 0 },
        // g2: unchanged (1 member, idle) -> no write.
        { id: 'g2', memberCount: 1, activeMembers7d: 0, messages7d: 0, activityScore: 0 },
        // g3: no members left -> repaired to zero.
        { id: 'g3', memberCount: 4, activeMembers7d: 1, messages7d: 9, activityScore: 34 },
      ]),
      update: jest.fn().mockResolvedValue({}),
    },
  };
});

test('expires 7-day-old pending invites and applications and releases due holds', async () => {
  const result = await runGuildActivity(NOW);
  const cutoff = new Date(NOW.getTime() - 7 * DAY);
  expect(prisma.guildInvite.updateMany).toHaveBeenCalledWith({ where: { status: 'pending', createdAt: { lte: cutoff } }, data: { status: 'expired', respondedAt: NOW } });
  expect(prisma.guildApplication.updateMany).toHaveBeenCalledWith({ where: { status: 'pending', createdAt: { lte: cutoff } }, data: { status: 'expired', respondedAt: NOW } });
  expect(prisma.guildNameHold.deleteMany).toHaveBeenCalledWith({ where: { releasedAt: { lte: NOW } } });
  expect(result).toMatchObject({ invitesExpired: 2, applicationsExpired: 1, holdsReleased: 3 });
});

test('recomputes activity with the per-member cap and writes only changed guilds', async () => {
  const result = await runGuildActivity(NOW);
  expect(prisma.guild.update).toHaveBeenCalledTimes(2);
  expect(prisma.guild.update).toHaveBeenCalledWith({ where: { id: 'g1' }, data: { memberCount: 2, activeMembers7d: 2, messages7d: 54, activityScore: 104, activityComputedAt: NOW } });
  expect(prisma.guild.update).toHaveBeenCalledWith({ where: { id: 'g3' }, data: { memberCount: 0, activeMembers7d: 0, messages7d: 0, activityScore: 0, activityComputedAt: NOW } });
  expect(result.guildsUpdated).toBe(2);
  expect(prisma.message.groupBy).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: { in: ['a', 'b', 'c'] }, isDeleted: false }) }));
});

test('the leadership sweep counts outcomes and skips a failing guild', async () => {
  succession = { g1: 'promoted', g2: 'disbanded', g3: new Error('boom'), g4: 'ok' };
  const result = await runGuildActivity(NOW);
  expect(result.succession).toEqual({ promoted: 1, disbanded: 1 });
});

test('a failing pass does not stop later passes but fails the run', async () => {
  prisma.guildInvite.updateMany.mockRejectedValue(new Error('db down'));
  await expect(runGuildActivity(NOW)).rejects.toThrow(/1 pass\(es\) failed: expiry/);
  expect(prisma.guildNameHold.deleteMany).toHaveBeenCalled();
  expect(prisma.guild.update).toHaveBeenCalled();
});
