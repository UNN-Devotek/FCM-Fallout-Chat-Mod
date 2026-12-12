'use strict';

/**
 * The admin write path must refuse a regex the blacklist cache would skip. Before, a pattern
 * that merely compiled was stored, then silently never matched anything.
 */

jest.mock('../src/config/prisma', () => require('./setup/prisma-stub'));
jest.mock('../src/services/nameBlacklistService', () => ({ refreshBlacklist: jest.fn().mockResolvedValue(undefined) }));

const prisma = require('../src/config/prisma').default;
const { refreshBlacklist } = require('../src/services/nameBlacklistService');
const { createBlacklistEntry, updateBlacklistEntry } = require('../src/controllers/nameBlacklistController');

function call(handler, { body, params = {} }) {
  return new Promise((resolve, reject) => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { resolve({ status: this.statusCode, body: payload }); return this; } };
    handler({ body, params, adminUser: { id: 'admin-1' } }, res, error => resolve({ error })).catch(reject);
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  prisma.nameBlacklistEntry.create.mockImplementation(async ({ data }) => ({ id: 'entry-1', ...data }));
  prisma.nameBlacklistEntry.update.mockImplementation(async ({ where, data }) => ({ id: where.id, ...data }));
  prisma.nameBlacklistEntry.findUnique.mockResolvedValue(null);
});

describe('name blacklist regex entries', () => {
  it.each([
    ['nested quantifiers', '(a+)+$'],
    ['a pattern that does not compile', '(unclosed'],
  ])('refuses to create an entry with %s, and writes nothing', async (_label, pattern) => {
    const result = await call(createBlacklistEntry, { body: { pattern, matchType: 'regex' } });
    expect(result.error).toMatchObject({ status: 400 });
    expect(result.error.message).toMatch(/Invalid or unsafe regex pattern/);
    expect(prisma.nameBlacklistEntry.create).not.toHaveBeenCalled();
    expect(refreshBlacklist).not.toHaveBeenCalled();
  });

  it('creates a usable regex entry and refreshes the cache', async () => {
    const result = await call(createBlacklistEntry, { body: { pattern: '^adm[i1]n', matchType: 'regex' } });
    expect(result.status).toBe(201);
    expect(result.body.data).toMatchObject({ pattern: '^adm[i1]n', matchType: 'regex', createdBy: 'admin-1' });
    expect(refreshBlacklist).toHaveBeenCalledTimes(1);
  });

  it('does not judge a non-regex entry as a regex', async () => {
    const result = await call(createBlacklistEntry, { body: { pattern: '(a+)+$', matchType: 'contains' } });
    expect(result.status).toBe(201);
  });

  it('refuses to update an entry to an unsafe regex, and writes nothing', async () => {
    const result = await call(updateBlacklistEntry, { body: { pattern: '(.*)*x', matchType: 'regex' }, params: { id: 'entry-1' } });
    expect(result.error).toMatchObject({ status: 400 });
    expect(prisma.nameBlacklistEntry.update).not.toHaveBeenCalled();
    expect(prisma.nameBlacklistEntry.findUnique).not.toHaveBeenCalled();
  });
});

describe('name blacklist partial updates', () => {
  const stored = entry => prisma.nameBlacklistEntry.findUnique.mockResolvedValue(entry);
  const update = body => call(updateBlacklistEntry, { body, params: { id: 'entry-1' } });

  it('refuses to switch a stored unsafe pattern to regex', async () => {
    stored({ pattern: '(a+)+$', matchType: 'contains' });
    const result = await update({ matchType: 'regex' });
    expect(result.error).toMatchObject({ status: 400 });
    expect(result.error.message).toMatch(/Invalid or unsafe regex pattern/);
    expect(prisma.nameBlacklistEntry.findUnique).toHaveBeenCalledWith({ where: { id: 'entry-1' }, select: { pattern: true, matchType: true } });
    expect(prisma.nameBlacklistEntry.update).not.toHaveBeenCalled();
    expect(refreshBlacklist).not.toHaveBeenCalled();
  });

  it('refuses an unsafe new pattern for an entry already stored as regex', async () => {
    stored({ pattern: '^adm[i1]n', matchType: 'regex' });
    const result = await update({ pattern: '(.*)*x' });
    expect(result.error).toMatchObject({ status: 400 });
    expect(prisma.nameBlacklistEntry.update).not.toHaveBeenCalled();
  });

  it('accepts the same pattern for an entry that is not a regex', async () => {
    stored({ pattern: 'admin', matchType: 'contains' });
    const result = await update({ pattern: '(.*)*x' });
    expect(result.status).toBe(200);
    expect(prisma.nameBlacklistEntry.update).toHaveBeenCalledWith({ where: { id: 'entry-1' }, data: { pattern: '(.*)*x' } });
  });

  it('accepts a switch to regex when the stored pattern is usable', async () => {
    stored({ pattern: '^adm[i1]n', matchType: 'contains' });
    const result = await update({ matchType: 'regex' });
    expect(result.status).toBe(200);
    expect(refreshBlacklist).toHaveBeenCalledTimes(1);
  });

  it('lets an unsafe stored regex be switched away from regex', async () => {
    stored({ pattern: '(a+)+$', matchType: 'regex' });
    const result = await update({ matchType: 'exact' });
    expect(result.status).toBe(200);
  });

  it('answers 404 for a missing entry without attempting the write', async () => {
    stored(null);
    const result = await update({ matchType: 'regex' });
    expect(result.error).toMatchObject({ status: 404 });
    expect(prisma.nameBlacklistEntry.update).not.toHaveBeenCalled();
  });

  it('does not read the entry when neither the pattern nor the match type changes', async () => {
    const result = await update({ enabled: false, note: 'paused' });
    expect(result.status).toBe(200);
    expect(prisma.nameBlacklistEntry.findUnique).not.toHaveBeenCalled();
  });
});
