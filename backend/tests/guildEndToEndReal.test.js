'use strict';

/**
 * Guild end-to-end acceptance against real PostgreSQL and Redis.
 *
 * Drives the built routes (`requireClientAuth` + `/api/guilds` + profile) over
 * HTTP and the real `handleConnection` socket handler over ws, with the full
 * Prisma schema in a private PostgreSQL schema. Only Discord delivery is
 * stubbed and the Bull persist queue persists inline; guild, cosmetics,
 * command, automod and private-messaging code all run for real.
 *
 * Happy path: create (tag) -> join -> apply + approve -> invite search +
 * invite + accept -> guild chat -> guild history -> `/c` -> [TAG] on a public
 * message, the profile and the PM inbox. Error path: RFC 7807 `code` values.
 *
 * Requires FCM_RUNTIME_TRANSACTION_TEST_DATABASE_URL (allowlisted local
 * synthetic database) and REDIS_URL (local). Redis work happens in logical
 * database 11, which must be empty at start; the test flushes only that one.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const express = require('express');
const request = require('supertest');
const { Client } = require('pg');
const { createClient } = require('redis');
const { WebSocket, WebSocketServer } = require('ws');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fcm-guild-e2e-'));
process.env.FCM_RUNTIME_CONTROL_DIR = runtimeDir;
process.env.GUILDS_ENABLED = 'true';

const REDIS_DB = 11;
let mockDatabase, mockRedis;
jest.mock('../dist/config/prisma', () => ({ __esModule: true, get default() { return mockDatabase; } }));
jest.mock('../dist/config/redis', () => ({
  getRedisClient: async () => mockRedis,
  getSubscriberClient: async () => { throw Error('Cross-instance pub/sub is outside this single-instance fixture'); },
}));
jest.mock('../dist/config/database', () => ({ query: async (sql, args) => ({ rows: await mockDatabase.$queryRawUnsafe(sql, ...(args || [])) }) }));
// External presentation only: Discord is not reachable from this fixture.
jest.mock('../dist/services/discordService', () => ({
  relayToDiscord: async () => {}, editDiscordRelayMessage: async () => {}, invalidateRelayMappingsCache() {},
}));
// Persist inline instead of through a Bull worker; the row still lands in PostgreSQL.
jest.mock('../dist/queues/messagePersist', () => ({
  __esModule: true,
  default: {
    add: async (record) => {
      await require('../dist/services/messageService').persistMessage(record);
      return { id: record.id, finished: async () => {} };
    },
  },
}));
// Per-IP HTTP limiters are covered elsewhere; this flow sends many requests from one IP.
jest.mock('../dist/middleware/rateLimiter', () => {
  const pass = (_req, _res, next) => next();
  return new Proxy({ __esModule: true }, { get: (target, key) => (key in target ? target[key] : key === 'then' ? undefined : pass) });
});

const DAY = 24 * 60 * 60 * 1000;
const GENERAL = '00000000-0000-0000-0000-000000000005';
const people = {
  master: { id: 'e2e00000-0000-4000-8000-000000000001', username: 'MasterAlpha', discordId: '523456789012345001' },
  joiner: { id: 'e2e00000-0000-4000-8000-000000000002', username: 'JoinerBravo', discordId: '523456789012345002' },
  applicant: { id: 'e2e00000-0000-4000-8000-000000000003', username: 'ApplicantCharlie', discordId: '523456789012345003' },
  invitee: { id: 'e2e00000-0000-4000-8000-000000000004', username: 'InviteeDelta', discordId: '523456789012345004' },
  outsider: { id: 'e2e00000-0000-4000-8000-000000000005', username: 'OutsiderEcho', discordId: '523456789012345005' },
};
for (const person of Object.values(people)) person.token = `e2e-${crypto.randomBytes(16).toString('hex')}`;

let observer, schema, server, wss, baseUrl, handlers;
const sockets = [];
const connectionWaiters = [];

function assertLocalHost(hostname) {
  return ['localhost', '127.0.0.1', '[::1]', 'docker'].includes(hostname)
    || /^(?:192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/.test(hostname);
}

async function createPrivateSchema() {
  const explicit = process.env.FCM_RUNTIME_TRANSACTION_TEST_DATABASE_URL;
  if (!explicit) throw Error('Guild e2e requires the explicit local synthetic PostgreSQL fixture');
  const url = new URL(explicit);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !assertLocalHost(url.hostname)
    || !/^\/fcm_(?:test|runtime_transaction_test|runtime_task2a_[a-z0-9]+_test)$/.test(url.pathname)) {
    throw Error('Guild e2e requires an allowlisted local synthetic database');
  }
  url.searchParams.set('sslmode', 'disable');
  observer = new Client({ connectionString: url.toString() });
  await observer.connect();
  schema = 'fcm_guild_e2e_' + crypto.randomBytes(8).toString('hex');
  // The whole current Prisma schema, emitted as unqualified DDL and applied
  // inside the private schema so public tables are never touched.
  const ddl = execFileSync(process.execPath, [
    require.resolve('prisma/build/index.js'), 'migrate', 'diff', '--from-empty',
    '--to-schema', path.join(__dirname, '../prisma/schema.prisma'), '--script',
  ], { cwd: path.join(__dirname, '..'), encoding: 'utf8', env: { ...process.env, DATABASE_URL: url.toString() }, stdio: ['ignore', 'pipe', 'pipe'] });
  const statements = ddl.replace(/^CREATE SCHEMA IF NOT EXISTS "public";\s*$/m, '');
  if (/"public"\./.test(statements)) throw Error('Generated DDL unexpectedly qualifies the public schema');
  await observer.query(`CREATE SCHEMA "${schema}"`);
  await observer.query(`SET search_path TO "${schema}"`);
  await observer.query(statements);
  url.searchParams.set('schema', schema);
  url.searchParams.set('options', `-c search_path=${schema}`);
  return url.toString();
}

async function openRedis() {
  const url = new URL(process.env.REDIS_URL || '');
  if (url.protocol !== 'redis:' || !assertLocalHost(url.hostname)) throw Error('Guild e2e requires an explicit local synthetic Redis');
  url.pathname = `/${REDIS_DB}`;
  const client = createClient({ url: url.toString() });
  await client.connect();
  if (await client.dbSize() !== 0) {
    await client.quit();
    throw Error(`Redis logical database ${REDIS_DB} is not empty; refusing to share it`);
  }
  return client;
}

async function waitFor(frames, predicate, label, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const hit = frames.find(predicate);
    if (hit) return hit;
    if (Date.now() > deadline) throw Error(`Timed out waiting for ${label}; saw ${frames.map(f => f.type).join(', ')}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

async function connect(person) {
  const ready = new Promise(resolve => connectionWaiters.push(resolve));
  const ws = new WebSocket(`${baseUrl.replace('http', 'ws')}/`, { headers: { 'x-auth-token': person.token } });
  const frames = [];
  ws.on('message', data => { try { frames.push(JSON.parse(data.toString())); } catch { /* binary */ } });
  sockets.push(ws);
  await once(ws, 'open');
  await ready;
  return {
    frames,
    send: (type, payload) => ws.send(JSON.stringify({ type, payload })),
    wait: (predicate, label, timeoutMs) => waitFor(frames, predicate, label, timeoutMs),
  };
}

const api = person => ({
  get: p => request(baseUrl).get(p).set('X-Auth-Token', person.token),
  post: (p, body) => request(baseUrl).post(p).set('X-Auth-Token', person.token).send(body ?? {}),
  patch: (p, body) => request(baseUrl).patch(p).set('X-Auth-Token', person.token).send(body ?? {}),
});

beforeAll(async () => {
  mockRedis = await openRedis();
  const databaseUrl = await createPrivateSchema();
  mockDatabase = require('../dist/config/prismaClient').createPrismaClient(databaseUrl);
  await mockDatabase.$connect();

  const created = new Date(Date.now() - 10 * DAY);
  for (const person of Object.values(people)) {
    await mockDatabase.user.create({ data: { id: person.id, username: person.username, installToken: `install-${person.id}`, discordId: person.discordId, createdAt: created } });
    await mockRedis.set(`session:${person.token}`, person.id, { EX: 600 });
  }
  await mockDatabase.channel.create({ data: { id: GENERAL, name: 'General' } });

  handlers = require('../dist/websocket/handlers');
  const { requireClientAuth } = require('../dist/middleware/requireClientAuth');
  const { errorHandler } = require('../dist/middleware/errorHandler');
  const { getUserProfile } = require('../dist/controllers/usersController');
  const app = express();
  app.use(express.json());
  app.use('/api/guilds', requireClientAuth, require('../dist/routes/guilds').default);
  app.get('/api/users/:id/profile', getUserProfile);
  app.use(errorHandler);

  server = http.createServer(app);
  wss = new WebSocketServer({ server });
  wss.on('connection', (ws, req) => {
    const resolve = connectionWaiters.shift();
    handlers.handleConnection(ws, req).finally(() => resolve?.());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}`;
}, 60000);

afterAll(async () => {
  const errors = [];
  const cleanup = async effect => { try { await effect(); } catch (error) { errors.push(error); } };
  for (const ws of sockets) {
    if (ws.readyState === WebSocket.OPEN) await cleanup(async () => { const closed = once(ws, 'close'); ws.close(); await closed; });
  }
  if (wss) await cleanup(() => new Promise(resolve => wss.close(() => resolve())));
  if (server?.listening) await cleanup(() => new Promise((resolve, reject) => server.close(error => (error ? reject(error) : resolve()))));
  await cleanup(() => require('../dist/runtime').runtime.disposeForTests());
  if (mockDatabase) await cleanup(() => mockDatabase.$disconnect());
  if (observer) {
    if (schema) await cleanup(() => observer.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`));
    await cleanup(() => observer.end());
  }
  if (mockRedis?.isOpen) {
    // Database 11 was verified empty at start, so everything in it is ours.
    await cleanup(() => mockRedis.flushDb());
    await cleanup(() => mockRedis.quit());
  }
  await cleanup(() => fs.rmSync(runtimeDir, { recursive: true, force: true }));
  if (errors.length) throw new AggregateError(errors, 'Guild e2e fixture teardown failed');
}, 30000);

test('guild lifecycle, guild chat, /c and the [TAG] chip run end to end on real PostgreSQL, Redis and sockets', async () => {
  const { master, joiner, applicant, invitee, outsider } = people;
  const ws = {};
  for (const [key, person] of Object.entries(people)) ws[key] = await connect(person);

  // Create with a tag; the backend serializes the preset id and its hex.
  const created = await api(master).post('/api/guilds', { name: 'Vault Raiders', tag: 'RAID', color: 'mutagen', recruitment: 'open' });
  expect(created.status).toBe(201);
  const guild = created.body.data;
  expect(guild).toMatchObject({ name: 'Vault Raiders', tag: 'RAID', color: 'mutagen', colorHex: '#8CDB57', recruitment: 'open' });
  expect(guild).not.toHaveProperty('masterId');

  // RFC 7807 problems carry a machine-readable `code`.
  const taken = await api(outsider).post('/api/guilds', { name: 'Other Raiders', tag: 'raid' });
  expect(taken.status).toBe(409);
  expect(taken.body).toMatchObject({ status: 409, code: 'tag_taken' });
  const reserved = await api(outsider).post('/api/guilds', { name: 'Staff Club', tag: 'FCM' });
  expect(reserved.status).toBeGreaterThanOrEqual(400);
  expect(reserved.status).toBeLessThan(500);
  expect(reserved.body.code).toBe('tag_reserved');

  // Open recruitment: join directly; the Guild Master sees a member-update delta.
  const joined = await api(joiner).post(`/api/guilds/${guild.id}/join`);
  expect(joined.status).toBe(200);
  expect(joined.body.data).toEqual({ joined: true });
  const joinUpdate = await ws.master.wait(f => f.type === 'guild:member-update' && f.payload.userId === joiner.id, 'join member-update');
  expect(joinUpdate.payload).toMatchObject({ guildId: guild.id, action: 'join' });
  expect(joinUpdate.payload).not.toHaveProperty('members');
  const again = await api(joiner).post(`/api/guilds/${guild.id}/join`);
  expect(again.status).toBe(409);
  expect(again.body.code).toBe('already_in_guild');

  // Apply recruitment: join is refused with recruitment_mismatch, apply + approve works.
  expect((await api(master).patch(`/api/guilds/${guild.id}`, { recruitment: 'apply' })).status).toBe(200);
  const mismatch = await api(applicant).post(`/api/guilds/${guild.id}/join`);
  expect(mismatch.status).toBe(403);
  expect(mismatch.body.code).toBe('recruitment_mismatch');
  const applied = await api(applicant).post(`/api/guilds/${guild.id}/apply`, { message: 'Raid nights please' });
  expect(applied.status).toBe(201);
  const application = applied.body.data;
  await ws.master.wait(f => f.type === 'guild:application' && f.payload.applicationId === application.id, 'leader application frame');
  const masterMe = (await api(master).get('/api/guilds/me')).body.data;
  expect(masterMe).toMatchObject({ rank: 'master', pendingApplicationCount: 1 });
  expect(masterMe.guild).toMatchObject({ id: guild.id, tag: 'RAID', colorHex: '#8CDB57' });
  const approved = await api(master).post(`/api/guilds/${guild.id}/applications/${application.id}/approve`);
  expect(approved.status).toBe(200);
  await ws.applicant.wait(f => f.type === 'guild:application' && f.payload.applicationId === application.id && f.payload.status === 'approved', 'applicant approval frame');

  // Invite: backend search returns { users } with inGuild; the invitee gets the live toast payload.
  const search = await api(master).get(`/api/guilds/${guild.id}/invite-search?q=delta`);
  expect(search.status).toBe(200);
  expect(search.body.data.users).toEqual([expect.objectContaining({ userId: invitee.id, displayName: 'InviteeDelta', inGuild: false })]);
  const joinerSearch = (await api(master).get(`/api/guilds/${guild.id}/invite-search?q=bravo`)).body.data.users;
  expect(joinerSearch).toEqual([expect.objectContaining({ userId: joiner.id, inGuild: true })]);
  const invited = await api(master).post(`/api/guilds/${guild.id}/invite`, { userId: invitee.id });
  expect(invited.status).toBe(201);
  const inviteFrame = await ws.invitee.wait(f => f.type === 'guild:invite', 'guild:invite frame');
  expect(inviteFrame.payload).toMatchObject({
    inviteId: invited.body.data.id, guildId: guild.id, guildName: 'Vault Raiders', guildTag: 'RAID', guildColorHex: '#8CDB57', inviterName: 'MasterAlpha',
  });
  const inviteeMe = (await api(invitee).get('/api/guilds/me')).body.data;
  expect(inviteeMe.invites).toEqual([expect.objectContaining({ id: invited.body.data.id, guildTag: 'RAID', guildColorHex: '#8CDB57' })]);
  const accepted = await api(invitee).post(`/api/guilds/invites/${invited.body.data.id}/accept`);
  expect(accepted.status).toBe(200);
  expect(accepted.body.data).toMatchObject({ status: 'accepted', guildId: guild.id });
  const members = (await api(master).get(`/api/guilds/${guild.id}/members`)).body.data;
  const roster = Array.isArray(members) ? members : members.members;
  expect(roster.map(m => m.displayName).sort()).toEqual(['ApplicantCharlie', 'InviteeDelta', 'JoinerBravo', 'MasterAlpha']);

  // Guild chat over the socket reaches every member with the guild chip; outsiders see nothing.
  ws.joiner.send('guild:send', { content: 'hello guild' });
  await ws.joiner.wait(f => f.type === 'message:ack', 'guild:send ack');
  for (const key of ['master', 'applicant', 'invitee']) {
    const live = await ws[key].wait(f => f.type === 'chat:message' && f.payload.content === 'hello guild', `${key} guild chat`);
    expect(live.payload).toMatchObject({ source: 'guild', channelId: guild.id, guildTag: 'RAID', guildColor: '#8CDB57' });
  }

  ws.invitee.send('guild:history', {});
  const history = await ws.invitee.wait(f => f.type === 'chat:history' && f.payload.source === 'guild', 'guild history');
  expect(history.payload.channelId).toBe(guild.id);
  expect(history.payload.messages).toEqual(expect.arrayContaining([expect.objectContaining({ content: 'hello guild', guildTag: 'RAID' })]));

  // `/c` typed in a public channel goes to guild chat, never the public feed.
  ws.applicant.send('chat:send', { channelId: GENERAL, content: '/c via the command' });
  const viaCommand = await ws.master.wait(f => f.type === 'chat:message' && f.payload.content === 'via the command', '/c guild message');
  expect(viaCommand.payload).toMatchObject({ source: 'guild', channelId: guild.id, userId: applicant.id });

  // A public message from a tagged member carries the chip to non-members too.
  ws.master.send('chat:send', { channelId: GENERAL, content: 'public hello' });
  const publicMessage = await ws.outsider.wait(f => f.type === 'chat:message' && f.payload.content === 'public hello', 'public chat message');
  expect(publicMessage.payload).toMatchObject({ channelId: GENERAL, userId: master.id, guildTag: 'RAID', guildColor: '#8CDB57' });
  expect(publicMessage.payload.source).not.toBe('guild');
  expect(ws.outsider.frames.some(f => f.type === 'chat:message' && ['hello guild', 'via the command'].includes(f.payload.content))).toBe(false);
  const persisted = await mockDatabase.message.findMany({ where: { channelId: GENERAL } });
  expect(persisted.map(row => row.content)).toEqual(['public hello']);
  expect(await mockDatabase.guildMessage.count({ where: { guildId: guild.id } })).toBe(2);

  // Profile payload carries the chip for a tagged member only.
  const profile = await request(baseUrl).get(`/api/users/${master.id}/profile`);
  expect(profile.status).toBe(200);
  expect(profile.body.data).toMatchObject({ id: master.id, guildTag: 'RAID', guildColor: '#8CDB57' });
  const plain = (await request(baseUrl).get(`/api/users/${outsider.id}/profile`)).body.data;
  expect(plain).not.toHaveProperty('guildTag');

  // PM inbox rows expose the other participant's chip.
  const [userAId, userBId] = [master.id, outsider.id].sort();
  const conversation = await mockDatabase.privateConversation.create({ data: { userAId, userBId, lastMessageAt: new Date() } });
  await mockDatabase.privateMessage.create({ data: { conversationId: conversation.id, senderId: master.id, content: 'hi there' } });
  ws.outsider.send('pm:list', {});
  const inbox = await ws.outsider.wait(f => f.type === 'pm:list', 'pm:list');
  expect(inbox.payload.conversations).toEqual([expect.objectContaining({ otherUserId: master.id, otherGuildTag: 'RAID', otherGuildColor: '#8CDB57' })]);
}, 60000);
