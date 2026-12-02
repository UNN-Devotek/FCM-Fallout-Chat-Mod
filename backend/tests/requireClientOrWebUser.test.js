/**
 * requireClientOrWebUser: /api/guilds accepts the overlay's X-Auth-Token and a
 * signed-in website Discord session linked to a game user (same mapping as
 * /auth/ws-ticket). The user id must always come from the server, never the request.
 */
// Calls the middleware directly with a minimal req/res (no HTTP route, so the
// test adds no unthrottled handler for static analysis to flag).
describe('requireClientOrWebUser', () => {
  let requireClientOrWebUser;
  let findUnique;
  let findFirst;
  let redisGet;
  let session;

  beforeEach(() => {
    jest.resetModules();
    findUnique = jest.fn();
    findFirst = jest.fn();
    redisGet = jest.fn();
    session = undefined;

    jest.doMock('../src/config/logger', () => ({
      __esModule: true,
      default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    }));
    jest.doMock('../src/config/prisma', () => ({
      __esModule: true,
      default: { user: { findUnique, findFirst } },
    }));
    jest.doMock('../src/config/redis', () => ({
      getRedisClient: async () => ({ get: redisGet }),
    }));

    ({ requireClientOrWebUser } = require('../src/middleware/requireClientAuth'));
  });

  // Runs the middleware once; returns { status, body } like the old probe route did.
  async function probe(headers = {}) {
    const req = { headers, body: {}, session, originalUrl: '/probe', path: '/probe', ip: '127.0.0.1' };
    let status = 200;
    let body;
    const res = {
      status(code) { status = code; return res; },
      json(payload) { body = payload; return res; },
    };
    let nextErr;
    await requireClientOrWebUser(req, res, (err) => {
      nextErr = err;
      if (!err) body = { userId: req.user.id, token: req.sessionToken ?? null };
    });
    if (nextErr) throw nextErr;
    return { status, body };
  }

  test('overlay token path is unchanged', async () => {
    redisGet.mockResolvedValue('user-overlay');
    findUnique.mockResolvedValue({ id: 'user-overlay', username: 'O', installToken: 'it', isBanned: false });
    const res = await probe({ 'x-auth-token': 'tok-1' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ userId: 'user-overlay', token: 'tok-1' });
    expect(redisGet).toHaveBeenCalledWith('session:tok-1');
    expect(findFirst).not.toHaveBeenCalled();
  });

  test('an invalid token is not rescued by a website session', async () => {
    session = { discordUser: { id: 'discord-1' } };
    redisGet.mockResolvedValue(null);
    expect((await probe({ 'x-auth-token': 'bad' })).status).toBe(401);
    expect(findFirst).not.toHaveBeenCalled();
  });

  test('website session resolves the linked game user server-side', async () => {
    session = { discordUser: { id: 'discord-1', username: 'Web' } };
    findFirst.mockResolvedValue({ id: 'user-web', username: 'Web', installToken: 'it2', isBanned: false });
    const res = await probe();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ userId: 'user-web', token: null });
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { discordId: 'discord-1' } }));
  });

  test('website session without a linked game user is refused', async () => {
    session = { discordUser: { id: 'discord-2' } };
    findFirst.mockResolvedValue(null);
    const res = await probe();
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/Link your Discord account/);
  });

  test('banned linked user is refused', async () => {
    session = { discordUser: { id: 'discord-3' } };
    findFirst.mockResolvedValue({ id: 'user-b', username: 'B', installToken: 'it3', isBanned: true });
    expect((await probe()).status).toBe(403);
  });

  test('no token and no Discord session is 401', async () => {
    session = { publicUser: { discordId: 'discord-4' } };
    expect((await probe()).status).toBe(401);
    expect(findFirst).not.toHaveBeenCalled();
  });
});
