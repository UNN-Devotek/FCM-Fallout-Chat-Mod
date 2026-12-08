'use strict';

/**
 * The mcp-admin create route wrote whatever it was given: any match type, and a regex the
 * blacklist cache would skip. It now applies the same guard as the admin API.
 */

const express = require('express');
const request = require('supertest');

jest.mock('../src/config/prisma', () => require('./setup/prisma-stub'));
jest.mock('../src/services/ingestMessage', () => ({ ingestMessage: jest.fn() }));
jest.mock('../src/services/guilds/guildService', () => ({ summarizeGuilds: jest.fn() }));
jest.mock('../src/services/nameBlacklistService', () => ({ refreshBlacklist: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../src/middleware/requireMcpToken', () => ({
  requireMcpToken: () => (_req, _res, next) => next(),
  mcpLimiter: (_req, _res, next) => next(),
}));

const prisma = require('./setup/prisma-stub').default;
const { refreshBlacklist } = require('../src/services/nameBlacklistService');
// The route module ends with `module.exports = router`, so the require result is the router itself.
const router = require('../src/routes/mcpAdmin');

const app = express();
app.use(express.json());
app.use('/api/mcp-admin', router);
app.use((err, _req, res, _next) => res.status(err.status || 500).json({ detail: err.message }));

const create = body => request(app).post('/api/mcp-admin/name-blacklist').send({ confirm: true, ...body });

beforeEach(() => {
  jest.clearAllMocks();
  prisma.nameBlacklistEntry.create.mockImplementation(async ({ data }) => ({ id: 'entry-1', ...data }));
});

describe('POST /api/mcp-admin/name-blacklist', () => {
  it.each([
    ['nested quantifiers', '(a+)+$'],
    ['a pattern that does not compile', '(unclosed'],
  ])('refuses a regex with %s, and writes nothing', async (_label, pattern) => {
    const res = await create({ pattern, matchType: 'regex' });
    expect(res.status).toBe(400);
    expect(res.body.detail).toMatch(/Invalid or unsafe regex pattern/);
    expect(prisma.nameBlacklistEntry.create).not.toHaveBeenCalled();
    expect(refreshBlacklist).not.toHaveBeenCalled();
  });

  it('refuses a match type the cache does not know', async () => {
    const res = await create({ pattern: 'blocked', matchType: 'glob' });
    expect(res.status).toBe(400);
    expect(res.body.detail).toMatch(/matchType must be exact, contains or regex/);
    expect(prisma.nameBlacklistEntry.create).not.toHaveBeenCalled();
  });

  it('stores a usable regex and refreshes the cache', async () => {
    const res = await create({ pattern: ' ^adm[i1]n ', matchType: 'regex' });
    expect(res.status).toBe(201);
    expect(prisma.nameBlacklistEntry.create).toHaveBeenCalledWith(expect.objectContaining({ data: { pattern: '^adm[i1]n', matchType: 'regex' } }));
    expect(refreshBlacklist).toHaveBeenCalledTimes(1);
  });

  it('defaults to an exact match, which is never judged as a regex', async () => {
    const res = await create({ pattern: '(a+)+$' });
    expect(res.status).toBe(201);
    expect(prisma.nameBlacklistEntry.create).toHaveBeenCalledWith(expect.objectContaining({ data: { pattern: '(a+)+$', matchType: 'exact' } }));
  });
});
