'use strict';

/**
 * PATCH /api/moderation/bans/:id — the route, its input validation and the
 * status it answers with when the service refuses an edit. The service itself
 * is covered in moderationActionsService.test.js.
 */

const express = require('express');
const request = require('supertest');

class MockBanEditError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const mockEditBan = jest.fn();

jest.mock('../src/config/prisma', () => ({ __esModule: true, default: {} }));
jest.mock('../dist/config/prisma', () => jest.requireMock('../src/config/prisma'));
jest.mock('../src/config/environment', () => ({ __esModule: true, default: {} }));
jest.mock('../src/config/logger', () => ({ __esModule: true, default: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));
jest.mock('../src/services/banEvidenceStorage', () => ({ uploadEvidence: jest.fn(), downloadEvidence: jest.fn() }));
jest.mock('../src/services/hudAutoEventMute', () => ({ getGlobalHudAutoEventMute: jest.fn(), setGlobalHudAutoEventMute: jest.fn() }));
jest.mock('../src/services/moderationActionsService', () => ({
  editBan: (...args) => mockEditBan(...args),
  BanEditError: MockBanEditError,
  ProtectedTargetError: class extends Error {},
  REASON_CATEGORIES: ['Harassment', 'HateSpeech', 'Spam', 'Cheating', 'NSFW', 'Threats', 'Doxxing', 'Other'],
}));
// The role gate is the middleware's own concern; here every caller is a moderator.
jest.mock('../src/middleware/auth', () => ({
  requireDiscordRole: () => (_req, _res, next) => next(),
  requireClientOrDiscordRole: () => (_req, _res, next) => next(),
}));

const router = require('../src/routes/moderationActions');
const { errorHandler } = require('../src/middleware/errorHandler');

const BAN_ID = '337ce578-464b-4ea8-b50e-afeb636cb0ea';
const app = express();
app.use(express.json());
app.use((req, _res, next) => { req.sessionToken = 'session'; req.user = { id: 'actor-uuid' }; next(); });
app.use('/api/moderation', router);
app.use(errorHandler);

beforeEach(() => {
  mockEditBan.mockReset();
  mockEditBan.mockImplementation(async (banId, _actor, edit) => ({
    banId, userId: 'user-uuid', category: edit.category ?? 'Spam', reasonText: edit.reasonText ?? 'flooding chat',
    bannedUntil: edit.bannedUntil ?? null, effectiveUntil: edit.bannedUntil ?? null, warnings: [],
  }));
});

describe('PATCH /api/moderation/bans/:id', () => {
  test('passes a new end time, category and reason to the service as the acting moderator', async () => {
    const until = '2030-01-01T00:00:00.000Z';
    const res = await request(app).patch(`/api/moderation/bans/${BAN_ID}`)
      .send({ category: 'Harassment', reasonText: '  targeted abuse  ', bannedUntil: until });

    expect(res.status).toBe(200);
    expect(mockEditBan).toHaveBeenCalledWith(BAN_ID, 'actor-uuid', {
      category: 'Harassment', reasonText: 'targeted abuse', bannedUntil: new Date(until),
    });
    expect(res.body.data).toEqual({
      banId: BAN_ID, category: 'Harassment', reasonText: 'targeted abuse', bannedUntil: until, effectiveUntil: until, warnings: [],
    });
  });

  test('null makes the ban permanent, and an omitted length is left alone', async () => {
    await request(app).patch(`/api/moderation/bans/${BAN_ID}`).send({ bannedUntil: null }).expect(200);
    expect(mockEditBan).toHaveBeenLastCalledWith(BAN_ID, 'actor-uuid', { bannedUntil: null });

    await request(app).patch(`/api/moderation/bans/${BAN_ID}`).send({ reasonText: 'reworded' }).expect(200);
    expect(mockEditBan).toHaveBeenLastCalledWith(BAN_ID, 'actor-uuid', { reasonText: 'reworded' });
  });

  test.each([
    ['an empty body', {}],
    ['an unknown category', { category: 'Annoying' }],
    ['a blank reason', { reasonText: '   ' }],
    ['a length that is not a time', { bannedUntil: 'next week' }],
    ['a numeric length', { bannedUntil: 7 }],
  ])('rejects %s with 400 before the service runs', async (_label, body) => {
    const res = await request(app).patch(`/api/moderation/bans/${BAN_ID}`).send(body);
    expect(res.status).toBe(400);
    expect(mockEditBan).not.toHaveBeenCalled();
  });

  test('rejects a ban id that is not a UUID', async () => {
    await request(app).patch('/api/moderation/bans/not-a-uuid').send({ reasonText: 'x' }).expect(400);
    expect(mockEditBan).not.toHaveBeenCalled();
  });

  test.each([
    [404, 'Ban not found'],
    [409, 'Ban already reversed'],
    [422, 'Nothing to change'],
  ])('answers %i with the service refusal as problem details', async (status, message) => {
    mockEditBan.mockRejectedValue(new MockBanEditError(status, message));
    const res = await request(app).patch(`/api/moderation/bans/${BAN_ID}`).send({ reasonText: 'reworded' });
    expect(res.status).toBe(status);
    expect(res.body).toMatchObject({ status, detail: message });
  });
});
