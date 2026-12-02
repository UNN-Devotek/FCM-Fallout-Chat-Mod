'use strict';

/**
 * Drives the real game-socket `message` callback from websocket/handlers.ts
 * (extracted by the publication-prerequisite loader, no global patches) to
 * prove retired `party:*` frames from old clients get the replacement notice
 * and that `guild:send` / `guild:history` reach the guild services.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loader } = require('./setup/runtime-publication-prerequisites.cjs');

const uid = '11111111-1111-1111-1111-111111111111';
// The extracted callback sees module constants only through bindings; read the
// real value from the source so the test follows the shipped text.
const PARTIES_REPLACED_MESSAGE = /export const PARTIES_REPLACED_MESSAGE = '([^']+)'/
  .exec(fs.readFileSync(path.join(__dirname, '../src/websocket/handlers.ts'), 'utf8'))[1];

async function drive(frame, overrides = {}) {
  const m = loader(path.join(__dirname, '../src'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fcm-guild-frames-'));
  const runtime = new (m.load('runtime/coordinator').RuntimeCoordinator)(dir);
  m.bind(runtime);
  try {
    const fx = m.load('lib/requiredEffects');
    const state = { errors: [], sent: [], guildSends: [], histories: [] };
    const logger = { warn() {}, error() {}, info() {}, debug() {} };
    const ws = { send: (data) => state.sent.push(JSON.parse(data)), readyState: 1 };
    const user = { id: uid, username: 'fixture', discordId: 'fixture' };
    const token = 'fixture-token';
    const bindings = {
      ...fx, prisma: {}, logger, runtime, __importStar: x => x,
      require: n => (n.includes('features') ? { guildsEnabled: () => true } : (() => { throw Error('Unbound require ' + n); })()),
      ws, user, token, clients: new Map([[token, { ws, userId: uid, isMuted: false }]]), displayName: 'fixture', identity: { discordId: 'fixture' },
      UUID_RE: /^[a-f0-9-]+$/, guildsEnabled: () => true, touchGuildActivity: () => {}, checkWsRateLimit: async () => false,
      sendWsError: (_ws, message) => state.errors.push(message), CLIENT_TIMESTAMP_SKEW_MS: 30000, incrementMessageCount: () => {},
      getMembership: async () => ({ guildId: uid, rank: 'member' }),
      sendGuildMessage: async (input) => { state.guildSends.push(input); return { ok: true, messageId: 'm1', guildId: uid, createdAt: 'now', payload: {} }; },
      loadGuildHistory: async (userId, params) => { state.histories.push({ userId, params }); return { guildId: uid, messages: [{ id: 'h1' }] }; },
      uuidv4: () => uid, v4: () => uid, PARTIES_REPLACED_MESSAGE,
      ...overrides,
    };
    const entry = m.selected('websocket/handlers', 'ws:game', bindings);
    await runtime.run('test:frame', () => entry(Buffer.from(JSON.stringify(frame))));
    return state;
  } finally {
    runtime.disposeForTests();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('game socket guild frames', () => {
  test.each(['party:send', 'party:history', 'party:join', 'party:typing'])('%s is rejected with the replacement notice', async (type) => {
    const state = await drive({ type, payload: { partyId: uid, content: 'hi' } });
    expect(PARTIES_REPLACED_MESSAGE).toBe('Parties have been replaced by guilds.');
    expect(state.errors).toEqual([PARTIES_REPLACED_MESSAGE]);
    expect(state.guildSends).toEqual([]);
  });

  test('guild:send reaches the guild chat service and acks the message id', async () => {
    const state = await drive({ type: 'guild:send', payload: { content: 'hello guild' } });
    expect(state.errors).toEqual([]);
    expect(state.guildSends).toEqual([{ userId: uid, content: 'hello guild', displayName: 'fixture' }]);
    expect(state.sent).toContainEqual({ type: 'message:ack', payload: { messageId: 'm1', rateRemaining: 0 } });
  });

  test('guild:send surfaces a refusal as an error and a mute as user:muted', async () => {
    const state = await drive({ type: 'guild:send', payload: { content: 'x' } }, {
      sendGuildMessage: async () => ({ ok: false, reason: 'muted', message: 'You are muted.', mute: { until: null, reason: 'spam', category: null } }),
    });
    expect(state.errors).toEqual(['You are muted.']);
    expect(state.sent).toContainEqual({ type: 'user:muted', payload: { until: null, reason: 'spam', category: null } });
  });

  test('guild:history replies with chat:history tagged source guild', async () => {
    const state = await drive({ type: 'guild:history', payload: { limit: 50 } });
    expect(state.histories).toEqual([{ userId: uid, params: { before: undefined, limit: 50 } }]);
    expect(state.sent).toContainEqual({ type: 'chat:history', payload: { channelId: uid, source: 'guild', messages: [{ id: 'h1' }] } });
  });
});
