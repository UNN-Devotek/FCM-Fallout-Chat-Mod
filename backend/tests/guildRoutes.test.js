'use strict';

/**
 * REST transport for /api/guilds (routes/guilds + guildsController): the
 * GUILDS_ENABLED 404 gate, `{ data }` wrapping and GuildError -> RFC 7807 status.
 * Rules themselves are covered by guildService.test.js.
 */
const express = require('express');
const request = require('supertest');

const GUILD_ID = '20000000-0000-4000-8000-000000000002';

jest.mock('../src/config/logger', () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('../src/middleware/rateLimiter', () => {
  const pass = (_req, _res, next) => next();
  return { __esModule: true, guildsListLimiter: pass, guildCreateLimiter: pass, guildJoinLimiter: pass, guildInviteLimiter: pass, guildEmblemUploadLimiter: pass };
});
jest.mock('../src/config/storage', () => ({ __esModule: true, uploadPartyImage: jest.fn() }));
jest.mock('../src/utils/resolveActorId', () => ({ __esModule: true, resolveInternalActorId: jest.fn(async () => 'staff-1') }));
jest.mock('../src/services/userRoleService', () => ({ __esModule: true, getEffectiveRole: jest.fn(async () => 'user'), isPrivilegedRole: () => false }));
jest.mock('../src/services/guilds/guildChatService', () => ({ __esModule: true, loadGuildHistory: jest.fn() }));
jest.mock('../src/services/guilds/guildService', () => {
  class GuildError extends Error { constructor(status, message, code) { super(message); this.status = status; if (code) this.code = code; } }
  return {
    __esModule: true,
    GuildError,
    UUID_RE: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    listDirectory: jest.fn(async () => ({ guilds: [{ id: 'g' }], nextCursor: null })),
    createGuild: jest.fn(async () => ({ id: 'new' })),
    joinGuild: jest.fn(async () => { throw new GuildError(409, 'This guild is full.', 'guild_full'); }),
    getMembership: jest.fn(),
  };
});

const guildsRouter = require('../src/routes/guilds').default;
const { errorHandler } = require('../src/middleware/errorHandler');
const service = require('../src/services/guilds/guildService');

function app() {
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => { req.user = { id: 'user-1' }; next(); });
  a.use('/api/guilds', guildsRouter);
  a.use(errorHandler);
  return a;
}

const ORIGINAL = process.env.GUILDS_ENABLED;
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.GUILDS_ENABLED;
  else process.env.GUILDS_ENABLED = ORIGINAL;
});

test('every guild route 404s while GUILDS_ENABLED is off', async () => {
  process.env.GUILDS_ENABLED = 'false';
  const res = await request(app()).get('/api/guilds');
  expect(res.status).toBe(404);
  expect(service.listDirectory).not.toHaveBeenCalled();
});

test('success bodies are wrapped in { data } and create returns 201', async () => {
  process.env.GUILDS_ENABLED = 'true';
  const list = await request(app()).get('/api/guilds?q=vault');
  expect(list.status).toBe(200);
  expect(list.body).toEqual({ data: { guilds: [{ id: 'g' }], nextCursor: null } });
  const created = await request(app()).post('/api/guilds').send({ name: 'Vault' });
  expect(created.status).toBe(201);
  expect(created.body).toEqual({ data: { id: 'new' } });
  expect(service.createGuild).toHaveBeenCalledWith('user-1', { name: 'Vault' });
});

test('GuildError maps to its HTTP status; a malformed guild id is a 404', async () => {
  process.env.GUILDS_ENABLED = 'true';
  const full = await request(app()).post(`/api/guilds/${GUILD_ID}/join`);
  expect(full.status).toBe(409);
  expect(full.body).toMatchObject({ status: 409, detail: 'This guild is full.', code: 'guild_full' });
  const bad = await request(app()).post('/api/guilds/not-a-uuid/join');
  expect(bad.status).toBe(404);
  expect(bad.body.code).toBe('guild_not_found');
});
