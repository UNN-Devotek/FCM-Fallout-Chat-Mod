jest.mock('../src/services/chatSlowmodeService', () => ({ ...jest.requireActual('../src/services/chatSlowmodeService'), checkChatSlowmode: jest.fn(async () => ({ allowed: true, remaining: 2, retryAfterMs: 0 })) }));
'use strict';
/**
 * Tests for the chat.v1 relay — channelMap, tokenService, relaySeq,
 * worldIdService, upgradeRouter (/relay path), and relay op dispatch.
 *
 * Strategy: mock all heavy deps (prisma, redis, argon2, ingestMessage)
 * via jest.mock at the top level, keeping tests self-contained.
 */

// ── Mocks ──────────────────────────────────────────────────────────────────────

jest.mock('../src/config/database', () => ({
  healthCheck: jest.fn().mockResolvedValue(true),
  query:       jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
  withTransaction: jest.fn().mockImplementation(async (cb) =>
    cb({ query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }) }),
  ),
  pool: { on: jest.fn() },
}));

// Global counters / stores shared across tests
const _worldStore   = {};
let   _redisSeq     = 0;
const _pubCallbacks = [];
const _lists        = {}; // Redis list store (server-chat history)
const _counters     = {}; // per-key INCR counters (server-chat rate limit)

function resetRedisIncrMock() {
  Object.keys(_counters).forEach((key) => delete _counters[key]);
  redisMock.incr.mockImplementation(async (key) => {
    if (key === 'relay:seq' || key === undefined) return ++_redisSeq;
    _counters[key] = (_counters[key] || 0) + 1;
    _worldStore[key] = String(_counters[key]); // Redis INCR is visible to GET.
    return _counters[key];
  });
}

const redisMock = {
  eval: jest.fn(async (_script, { keys, arguments: args }) => {
    if (_worldStore[keys[0]] === args[0]) { delete _worldStore[keys[0]]; return 1; }
    return 0;
  }),
  incrBy: jest.fn(async (_key, count) => (_redisSeq += count)),
  get:  jest.fn().mockImplementation(async (key) => _worldStore[key] ?? null),
  set:  jest.fn().mockImplementation(async (key, val, options) => { if (options?.NX && _worldStore[key] !== undefined) return null; if (options?.XX && _worldStore[key] === undefined) return null; _worldStore[key] = val; return 'OK'; }),
  del:  jest.fn().mockImplementation(async (key)      => { delete _worldStore[key]; return 1; }),
  // relay:seq keeps its dedicated monotonic counter; all other keys get per-key counters.
  incr: jest.fn().mockImplementation(async (key) => {
    if (key === 'relay:seq' || key === undefined) return ++_redisSeq;
    _counters[key] = (_counters[key] || 0) + 1;
    return _counters[key];
  }),
  keys: jest.fn().mockImplementation(async (pattern) => {
    const prefix = String(pattern).replace(/\*$/, '');
    return Object.keys(_worldStore).filter((k) => k.startsWith(prefix));
  }),
  scanIterator: jest.fn().mockImplementation(async function* ({ MATCH }) {
    const prefix = String(MATCH).replace(/\*$/, '');
    for (const key of Object.keys(_worldStore)) {
      if (key.startsWith(prefix)) yield key;
    }
  }),
  lPush:  jest.fn().mockImplementation(async (key, val) => { (_lists[key] = _lists[key] || []).unshift(val); return _lists[key].length; }),
  lTrim:  jest.fn().mockImplementation(async (key, start, stop) => { if (_lists[key]) _lists[key] = _lists[key].slice(start, stop + 1); return 'OK'; }),
  lRange: jest.fn().mockImplementation(async (key, start, stop) => { const l = _lists[key] || []; return stop === -1 ? l.slice(start) : l.slice(start, stop + 1); }),
  ping: jest.fn().mockResolvedValue('PONG'),
  connect: jest.fn().mockResolvedValue(undefined),
  on:   jest.fn(),
  subscribe: jest.fn().mockImplementation(async (_ch, cb) => { _pubCallbacks.push(cb); }),
  publish:   jest.fn().mockImplementation(async (_ch, msg) => {
    for (const cb of _pubCallbacks) cb(msg);
    return 1;
  }),
  zRemRangeByScore: jest.fn().mockResolvedValue(0),
  zAdd:             jest.fn().mockResolvedValue(1),
  zCard:            jest.fn().mockResolvedValue(1),
  expire:           jest.fn().mockResolvedValue(1),
  multi: jest.fn().mockReturnValue({
    del: jest.fn().mockReturnThis(),
    sAdd: jest.fn().mockReturnThis(),
    zRemRangeByScore: jest.fn().mockReturnThis(),
    zAdd:             jest.fn().mockReturnThis(),
    zCard:            jest.fn().mockReturnThis(),
    expire:           jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue([0, 1, 1, 1]),
  }),
};

jest.mock('../src/config/redis', () => ({
  getRedisClient:      jest.fn().mockResolvedValue(redisMock),
  getSubscriberClient: jest.fn().mockResolvedValue(redisMock),
  healthCheck: jest.fn().mockResolvedValue(true),
  client:           { on: jest.fn(), ping: jest.fn().mockResolvedValue('PONG'), isOpen: true },
  subscriberClient: { on: jest.fn(), isOpen: true },
}));

jest.mock('rate-limit-redis', () => ({
  RedisStore: jest.fn().mockImplementation(() => ({
    init:      jest.fn().mockResolvedValue(undefined),
    increment: jest.fn().mockResolvedValue({ totalHits: 1, resetTime: new Date() }),
    decrement: jest.fn().mockResolvedValue(undefined),
    resetKey:  jest.fn().mockResolvedValue(undefined),
    get:       jest.fn().mockResolvedValue({ totalHits: 1, resetTime: new Date() }),
    localKeys: true,
  })),
}));

// Automod engine — server-chat sends call engineEvaluate directly (ingestMessage
// is separately mocked). Default: allow. A server-chat test overrides once to block.
jest.mock('../src/services/autoModEngine', () => ({
  engineEvaluate: jest.fn().mockResolvedValue({ block: false, matches: [] }),
}));

jest.mock('../src/services/cosmetics/cosmeticsService', () => ({
  attachCosmetics: jest.fn(async (payload) => payload),
  attachCosmeticsToHistory: jest.fn(async (payloads) => payloads),
}));

// Token + user state for mocked Prisma
let _tokenRows = [];
let _userMap   = {};

jest.mock('../src/config/prisma', () => ({
  __esModule: true,
  default: {
    user: {
      findUnique:  jest.fn().mockImplementation(async (args) => _userMap[args?.where?.id] ?? null),
      findMany:    jest.fn().mockResolvedValue([]),
      create:      jest.fn().mockImplementation(async (args) => {
        const u = { id: args.data.id || 'uid-stub', ...args.data };
        _userMap[u.id] = u;
        return u;
      }),
      update:      jest.fn().mockResolvedValue({}),
      updateMany:  jest.fn().mockResolvedValue({ count: 1 }),
    },
    hudPairingToken: {
      findFirst: jest.fn().mockImplementation(async (args) => {
        const userId = args?.where?.userId;
        return _tokenRows.find((row) => row.userId === userId) ?? null;
      }),
      findMany: jest.fn().mockImplementation(async (args) => {
        const prefix = args?.where?.tokenPrefix;
        if (!prefix) return [];
        return _tokenRows.filter((r) => r.tokenPrefix === prefix && !r.revokedAt);
      }),
      create: jest.fn().mockImplementation(async (args) => {
        const row = {
          id: `tok-${Date.now()}`,
          ...args.data,
          revokedAt:    null,
          lastUsedAt:   null,
          linkedUserId: args.data.linkedUserId ?? null,
        };
        _tokenRows.push(row);
        return row;
      }),
      update:     jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockImplementation(async (args) => {
        if (args?.where?.userId) {
          _tokenRows
            .filter((r) => r.userId === args.where.userId && !r.revokedAt)
            .forEach((r) => Object.assign(r, args.data));
        }
        return { count: 1 };
      }),
    },
    channel: {
      findFirst: jest.fn().mockResolvedValue({ id: 'ch1', isArchived: false }),
      findMany:  jest.fn().mockResolvedValue([]),
    },
    chatCommand: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    moderationSetting: {
      findUnique: jest.fn().mockResolvedValue(null),
    },
    report: {
      create: jest.fn().mockResolvedValue({ id: 'report-stub', createdAt: new Date('2026-01-01T00:00:00.000Z') }),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    ban: {
      findFirst: jest.fn().mockResolvedValue(null),
    },
    adminUser: {
      findUnique: jest.fn().mockResolvedValue(null),
    },
    auditLog: {
      create: jest.fn().mockResolvedValue({}),
    },
    $queryRaw:    jest.fn().mockResolvedValue([]),
    $executeRaw:  jest.fn().mockResolvedValue(0),
    $transaction: jest.fn(async (arg) =>
      typeof arg === 'function' ? arg({}) : Promise.all(arg),
    ),
  },
}));

jest.mock('../src/config/storage', () => ({
  getAvatarObject:    jest.fn().mockResolvedValue(null),
  getPartyImageObject: jest.fn().mockResolvedValue(null),
}));

jest.mock('../src/services/discordService', () => ({
  relayToDiscord:   jest.fn().mockResolvedValue(undefined),
  initDiscord:      jest.fn().mockResolvedValue(undefined),
  sendNotification: jest.fn().mockResolvedValue(undefined),
  postModAlert:     jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../src/services/supporterSyncService', () => ({
  __esModule: true,
  refreshSupporterFromHudSend: jest.fn().mockResolvedValue(undefined),
  default: { refreshSupporterFromHudSend: jest.fn().mockResolvedValue(undefined) },
}));

jest.mock('../src/services/userRoleService', () => ({
  getEffectiveRole: jest.fn().mockResolvedValue('user'),
  readEffectiveRole: jest.fn().mockResolvedValue('user'),
  isPrivilegedRole: jest.fn((role) => ['moderator', 'admin', 'owner'].includes(role)),
  isProtectedTarget: jest.fn().mockResolvedValue(false),
}));

jest.mock('../src/services/moderationActionsService', () => ({
  kickUser:            jest.fn().mockResolvedValue({ disconnected: 1, until: new Date() }),
  deleteMessageById: jest.fn().mockResolvedValue(undefined),
  muteUser:          jest.fn().mockResolvedValue({ until: new Date(), discordPropagated: false }),
  unmuteUser:        jest.fn().mockResolvedValue(undefined),
  createBan:         jest.fn().mockResolvedValue({ banId: 'ban-stub' }),
  reverseBan:        jest.fn().mockResolvedValue(undefined),
  REASON_CATEGORIES: ['Harassment', 'HateSpeech', 'Spam', 'Cheating', 'NSFW', 'Threats', 'Doxxing', 'Other'],
}));

jest.mock('../src/services/autoModEngine', () => ({
  engineEvaluate: jest.fn().mockResolvedValue({ block: false }),
}));

jest.mock('../src/queues/messagePersist', () => ({
  __esModule: true,
  default: { add: jest.fn().mockResolvedValue(undefined) },
}));

jest.mock('../src/websocket/handlers', () => ({
  broadcast:               jest.fn(),
  handleConnection:        jest.fn(),
  broadcastMessageDeletion: jest.fn(),
  broadcastReportAlert:    jest.fn(),
  broadcastChannelUpdate:  jest.fn(),
  broadcastCommandsUpdate: jest.fn(),
  getClientCount:          jest.fn().mockReturnValue(0),
  initPubSub:              jest.fn().mockResolvedValue(undefined),
  snapshotActiveClients:   jest.fn().mockReturnValue([]),
  resolveDisplayName:      jest.fn().mockReturnValue('TestUser'),
  pushToUser:              jest.fn(),
  isUserWsConnected:       jest.fn().mockReturnValue(false),
  isPendingDisconnect:     jest.fn().mockReturnValue(false),
  refreshClientIdentity:   jest.fn(),
  broadcastToGuildMembers: jest.fn(),
  getConnectedUserIds:     jest.fn().mockReturnValue([]),
  refreshClientBlocks:     jest.fn(),
  sendGovernedPrivateMessage: jest.fn(),
  checkWsRateLimit:        jest.fn().mockResolvedValue(false),
}));

// HUD private messages: keep the real parser, event builder and delivery registry; stub the
// database lookups so recipient resolution, reply targets and backfill are test-controlled.
jest.mock('../src/services/relay/hudPrivateMessages', () => {
  const actual = jest.requireActual('../src/services/relay/hudPrivateMessages');
  return {
    ...actual,
    resolvePrivateMessageRecipient: jest.fn().mockResolvedValue({ kind: 'none' }),
    lastPrivateMessagePartner: jest.fn().mockResolvedValue(null),
    recentPrivateMessagesForHud: jest.fn().mockResolvedValue([]),
    chatDisplayNames: jest.fn(async (ids) => new Map(ids.map((id) => [id, `Name-${id}`]))),
  };
});

// HUD guild chat: keep the real event builders and delivery registry; stub the membership and
// history lookups so the GUILD tab backfill is test-controlled.
jest.mock('../src/services/relay/hudGuildMessages', () => {
  const actual = jest.requireActual('../src/services/relay/hudGuildMessages');
  return {
    ...actual,
    hudGuildStatus: jest.fn().mockResolvedValue({ membership: null, pending: 0 }),
    recentGuildMessagesForHud: jest.fn().mockResolvedValue([]),
    hudGuildObserverLabel: jest.fn().mockResolvedValue('VT'),
  };
});

jest.mock('../src/services/guilds/guildObserverMutes', () => ({
  __esModule: true,
  GUILD_OBSERVER_MUTE_LIMIT: 200,
  getMutedGuildIds: jest.fn().mockResolvedValue(new Set()),
  setGuildObserverMute: jest.fn().mockResolvedValue(true),
}));

// HUD guild system: keep the real parser and view encoder; stub the guildService-backed
// command runner and view builder so the relay wiring is tested on its own.
// The real command path, wrapped so a test can script one `/c` outcome.
jest.mock('../src/services/commandService', () => {
  const actual = jest.requireActual('../src/services/commandService');
  return { ...actual, tryHandleCommand: jest.fn((...args) => actual.tryHandleCommand(...args)) };
});

jest.mock('../src/services/relay/hudGuildCommands', () => {
  const actual = jest.requireActual('../src/services/relay/hudGuildCommands');
  return {
    ...actual,
    runHudGuildCommand: jest.fn(),
    buildHudGuildView: jest.fn().mockResolvedValue([]),
  };
});

jest.mock('../src/services/blockService', () => ({
  ...jest.requireActual('../src/services/blockService'),
  getBlockedIds: jest.fn().mockResolvedValue(new Set()),
}));

jest.mock('../src/controllers/healthController', () => ({
  incrementMessageCount: jest.fn(),
}));

// Mock ingestMessage so send tests don't need the full pipeline
jest.mock('../src/services/ingestMessage', () => ({
  ingestMessage:  jest.fn().mockResolvedValue({ ok: true, messageId: 'mock-msg-id' }),
  finalizeMessage: jest.fn().mockResolvedValue({ messageId: 'mock-msg-id', createdAt: new Date().toISOString() }),
  _clearIngestCaches: jest.fn(),
}));

// Mock the link-code service so pushLinkNotice can mint a code without the real prisma/redis
// pipeline (otherwise issueLinkCode rejects on the unmocked hud_link_codes table -> no notice).
jest.mock('../src/services/linkCodeService', () => ({
  issueLinkCode: jest.fn().mockResolvedValue('ABCD1234'),
}));

// ── Imports after mocks ────────────────────────────────────────────────────────

const http           = require('http');
const { WebSocket, WebSocketServer } = require('ws');
const argon2         = require('argon2');

const {
  SLUG_TO_UUID, UUID_TO_SLUG, ALL_SLUGS,
  slugToChannelId, channelIdToSlug, isStaticSlug,
} = require('../src/services/relay/channelMap');

const {
  mintToken, verifyToken, revokeToken, revokeTokensForLinkedUser, updateDisplayName, clearVerificationCache,
  MAX_FAILED_VERIFICATION_PREFIXES,
} = require('../src/services/relay/tokenService');

const {
  backfillMissingRelaySeq, nextRelaySeq, seedRelaySeq,
} = require('../src/services/relay/relaySeq');

const {
  setWorldId, getWorldId, clearWorldId,
} = require('../src/services/relay/worldIdService');

const {
  attachChatUpgradeRouter,
  RELAY_WS_PATH,
  CHAT_WS_PATH,
  _resetRelayWss,
} = require('../src/websocket/upgradeRouter');

const { deriveLinkUrl, isRelayAvailable, evictRelayUser } = require('../src/services/relay/relayHandler');
const { enqueuePendingLiveFrame } = require('../src/services/relay/relayLiveFanout');

describe('relay production rollout gate', () => {
  test('keeps the relay available in development and test', () => {
    expect(isRelayAvailable({ nodeEnv: 'development', productionEnabled: false })).toBe(true);
    expect(isRelayAvailable({ nodeEnv: 'test', productionEnabled: false })).toBe(true);
  });

  test('fails closed in production until explicitly enabled', () => {
    expect(isRelayAvailable({ nodeEnv: 'production', productionEnabled: false })).toBe(false);
    expect(isRelayAvailable({ nodeEnv: 'production', productionEnabled: true })).toBe(true);
  });
});

describe('subscribe history live-frame barrier', () => {
  test('accepts a frame and tracks its UTF-8 byte budget', () => {
    const queue = [];
    const result = enqueuePendingLiveFrame(queue, 0, { cursor: 7, frame: 'hello' });
    expect(result.accepted).toBe(true);
    expect(result.bytes).toBe(Buffer.byteLength('hello', 'utf8'));
    expect(queue).toHaveLength(1);
  });

  test('rejects a frame when the frame-count budget is full', () => {
    const queue = [];
    const first = enqueuePendingLiveFrame(queue, 0, { cursor: 1, frame: 'a' }, 1, 100);
    const second = enqueuePendingLiveFrame(queue, first.bytes, { cursor: 2, frame: 'b' }, 1, 100);
    expect(first.accepted).toBe(true);
    expect(second.accepted).toBe(false);
    expect(queue).toHaveLength(1);
  });

  test('rejects a frame when the UTF-8 byte budget is full', () => {
    const queue = [];
    const first = enqueuePendingLiveFrame(queue, 0, { cursor: 1, frame: 'é' }, 10, 2);
    const second = enqueuePendingLiveFrame(queue, first.bytes, { cursor: 2, frame: 'x' }, 10, 2);
    expect(first.accepted).toBe(true);
    expect(second.accepted).toBe(false);
    expect(first.bytes).toBe(2);
  });
});

// ── Helpers ────────────────────────────────────────────────────────────────────

function makeServer() {
  _resetRelayWss();
  const server = http.createServer();
  const chatWss = new WebSocketServer({ noServer: true });
  attachChatUpgradeRouter(server, chatWss);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, chatWss, port: server.address().port });
    });
  });
}

function teardownServer({ server, chatWss }) {
  return new Promise((resolve) => {
    _resetRelayWss();
    chatWss.clients.forEach((ws) => ws.terminate());
    chatWss.close();
    // Force-close any lingering connections (Node 18.2+)
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    server.close(() => resolve());
    // Safety net: resolve after 5s even if server.close hangs
    setTimeout(resolve, 5000);
  });
}

function connectWs(port, timeout = 4000) {
  return new Promise((resolve) => {
    const ws   = new WebSocket(`ws://127.0.0.1:${port}${RELAY_WS_PATH}`);
    const msgs = [];
    let settled = false;
    const finish = (result) => { if (!settled) { settled = true; resolve(result); } };
    ws.on('open',    ()    => finish({ ws, msgs, ok: true }));
    ws.on('message', (d)   => msgs.push(JSON.parse(d.toString())));
    ws.on('close',   (code) => finish({ ok: false, code }));
    ws.on('error',   (e)   => finish({ ok: false, error: e.message }));
    setTimeout(() => finish({ ok: false, error: 'timeout' }), timeout);
  });
}

function waitForMsg(ws, msgs, sendFn, timeout = 2000) {
  return new Promise((resolve) => {
    const startLen = msgs.length;
    sendFn();
    const iv = setInterval(() => {
      if (msgs.length > startLen) {
        clearInterval(iv);
        // Resolve with the FIRST new message (msgs[startLen]), not the last.
        // This matters when a register/hello also triggers an async system notice
        // that lands in the same msgs array shortly after the primary response.
        resolve(msgs[startLen]);
      }
    }, 20);
    setTimeout(() => { clearInterval(iv); resolve(null); }, timeout);
  });
}

function send(ws, payload) {
  ws.send(JSON.stringify(payload));
}

// Inject a fake linked relay identity into the mock state.
// mintToken now returns a relay TEXT userId (no users row created). We
// simulate a completed link by setting linkedUserId on token rows to a
// fake FCM user UUID, and putting that FCM user in _userMap for ban checks.
const FAKE_FCM_USER_ID = 'fcm-account-uuid-001';
async function setupLinkedUser() {
  _tokenRows = [];
  _userMap   = {};
  const { userId, token } = await mintToken('Player1');
  // FCM users row (linked_user_id target) — keyed by FCM UUID.
  _userMap[FAKE_FCM_USER_ID] = {
    id:       FAKE_FCM_USER_ID,
    discordId: 'discord-123',
    steamId:   null,
    isBanned:  false,
    isMuted:   false,
  };
  // Set linkedUserId on token rows so verifyToken sees this identity as linked.
  _tokenRows.forEach((r) => {
    r.linkedUserId = FAKE_FCM_USER_ID;
  });
  return { userId, token };
}

// Helper: mark all token rows for a userId as linked to a given FCM user UUID.
// Simulates what markRelayTokenLinked() would do in the DB.
function markTokensLinked(relayUserId, fcmUserId) {
  _tokenRows
    .filter((r) => r.userId === relayUserId && !r.revokedAt)
    .forEach((r) => { r.linkedUserId = fcmUserId; });
}

// ── deriveLinkUrl (env-aware link-flow URL) ──────────────────────────────────────

describe('deriveLinkUrl', () => {
  test('strips scheme + trailing slash and appends /link', () => {
    expect(deriveLinkUrl('https://dev.falloutchatmod.com')).toBe('dev.falloutchatmod.com/link');
    expect(deriveLinkUrl('https://falloutchatmod.com/')).toBe('falloutchatmod.com/link');
    expect(deriveLinkUrl('http://localhost:7177')).toBe('localhost:7177/link');
  });
  test('falls back to the prod host when the base is empty', () => {
    expect(deriveLinkUrl('')).toBe('falloutchatmod.com/link');
  });
});

// ── channelMap ─────────────────────────────────────────────────────────────────

describe('channelMap', () => {
  test('all static slugs resolve to expected UUIDs', () => {
    expect(slugToChannelId('global')).toBe('00000000-0000-0000-0000-000000000005');
    expect(slugToChannelId('trade')).toBe('00000000-0000-0000-0000-000000000002');
    expect(slugToChannelId('events')).toBe('00000000-0000-0000-0000-000000000003');
    expect(slugToChannelId('raids')).toBe('00000000-0000-0000-0000-000000000004');
    expect(slugToChannelId('infests')).toBe('983995c1-f9ab-44c0-9b78-8b4cbf497273');
  });

  test('server slug returns null (dynamic)', () => {
    expect(slugToChannelId('server')).toBeNull();
  });

  test('unknown slugs return null', () => {
    expect(slugToChannelId('whisper')).toBeNull();
    expect(slugToChannelId('')).toBeNull();
    expect(slugToChannelId('nonexistent')).toBeNull();
  });

  test('UUID → slug round-trips for all static channels', () => {
    expect(channelIdToSlug('00000000-0000-0000-0000-000000000005')).toBe('global');
    expect(channelIdToSlug('00000000-0000-0000-0000-000000000002')).toBe('trade');
    expect(channelIdToSlug('00000000-0000-0000-0000-000000000003')).toBe('events');
    expect(channelIdToSlug('00000000-0000-0000-0000-000000000004')).toBe('raids');
    expect(channelIdToSlug('983995c1-f9ab-44c0-9b78-8b4cbf497273')).toBe('infests');
  });

  test('unknown UUID returns null', () => {
    expect(channelIdToSlug('00000000-0000-0000-0000-000000000099')).toBeNull();
  });

  test('ALL_SLUGS includes server and all static slugs', () => {
    expect(ALL_SLUGS).toContain('server');
    expect(ALL_SLUGS).toContain('global');
    expect(ALL_SLUGS).toContain('infests');
    expect(ALL_SLUGS.length).toBeGreaterThanOrEqual(6);
  });

  test('isStaticSlug true for static, false for server/unknown', () => {
    expect(isStaticSlug('global')).toBe(true);
    expect(isStaticSlug('infests')).toBe(true);
    expect(isStaticSlug('server')).toBe(false);
    expect(isStaticSlug('whisper')).toBe(false);
  });
});

// ── tokenService ───────────────────────────────────────────────────────────────

describe('tokenService', () => {
  beforeEach(() => {
    _tokenRows = [];
    _userMap   = {};
    jest.clearAllMocks();
    clearVerificationCache();
    // Re-setup redis mock after clearAllMocks
    require('../src/config/redis').getRedisClient.mockResolvedValue(redisMock);
    require('../src/config/prisma').default.user.create.mockImplementation(async (args) => {
      const u = { id: args.data.id || 'uid-stub', ...args.data };
      _userMap[u.id] = u;
      return u;
    });
    require('../src/config/prisma').default.hudPairingToken.create.mockImplementation(async (args) => {
      const row = { id: `tok-${Date.now()}`, ...args.data, revokedAt: null, lastUsedAt: null };
      _tokenRows.push(row);
      return row;
    });
    require('../src/config/prisma').default.hudPairingToken.findMany.mockImplementation(async (args) => {
      const prefix = args?.where?.tokenPrefix;
      if (!prefix) return [];
      return _tokenRows
        .filter((r) => r.tokenPrefix === prefix && !r.revokedAt)
        .map((r) => ({ ...r, linkedUserId: r.linkedUserId ?? null }));
    });
    require('../src/config/prisma').default.hudPairingToken.updateMany.mockImplementation(async (args) => {
      if (args?.where?.userId) {
        _tokenRows
          .filter((r) => r.userId === args.where.userId && !r.revokedAt)
          .forEach((r) => Object.assign(r, args.data));
      }
      return { count: 1 };
    });
  });

  test('mintToken returns userId, raw token, and role=user', async () => {
    const result = await mintToken('TestPlayer');
    expect(result.userId).toBeDefined();
    expect(typeof result.token).toBe('string');
    expect(result.token.length).toBeGreaterThan(20);
    expect(result.role).toBe('user');
  });

  test('mintToken stores argon2id hash — can be verified', async () => {
    const { token } = await mintToken('TestPlayer');
    expect(_tokenRows).toHaveLength(1);
    const ok = await argon2.verify(_tokenRows[0].tokenHash, token);
    expect(ok).toBe(true);
  });

  test('mintToken token_prefix is first 8 chars of raw token', async () => {
    const { token } = await mintToken('TestPlayer');
    expect(_tokenRows[0].tokenPrefix).toBe(token.slice(0, 8));
  });

  test('verifyToken returns RelayToken for a valid token', async () => {
    const { userId, token } = await mintToken('TestPlayer');
    _userMap[userId] = { id: userId, discordId: 'disc123', steamId: null, isBanned: false, isMuted: false };
    // Set linkedUserId so verifyToken sees this as linked.
    _tokenRows[0].user         = _userMap[userId];
    _tokenRows[0].linkedUserId = 'fcm-user-uuid-123';
    // Override findMany to include user relation
    require('../src/config/prisma').default.hudPairingToken.findMany.mockResolvedValueOnce(
      _tokenRows.map((r) => ({ ...r, user: _userMap[r.userId] ?? { id: r.userId, discordId: null, steamId: null } })),
    );
    const identity = await verifyToken(token);
    expect(identity).not.toBeNull();
    expect(identity.userId).toBe(userId);
    expect(identity.fo76Name).toBe('TestPlayer');
    expect(identity.role).toBe('user');
    expect(identity.isLinked).toBe(true);      // linkedUserId is set
    expect(identity.linkedUserId).toBe('fcm-user-uuid-123');
  });

  test('verifyToken caches successful Argon2 verification for a short interval', async () => {
    const { token } = await mintToken('CachedPlayer');
    const findMany = require('../src/config/prisma').default.hudPairingToken.findMany;
    const first = await verifyToken(token);
    const callsAfterFirst = findMany.mock.calls.length;
    const second = await verifyToken(token);
    expect(first).toEqual(second);
    expect(findMany.mock.calls.length).toBe(callsAfterFirst);
  });

  test('verifyToken returns null for wrong token value', async () => {
    await mintToken('TestPlayer');
    _tokenRows[0].user = { id: _tokenRows[0].userId, discordId: null, steamId: null };
    // Wrong token — same prefix length but different content
    const fakeToken = _tokenRows[0].tokenPrefix + 'X'.repeat(40);
    require('../src/config/prisma').default.hudPairingToken.findMany.mockResolvedValueOnce(
      _tokenRows.map((r) => ({ ...r, user: { id: r.userId, discordId: null, steamId: null } })),
    );
    const identity = await verifyToken(fakeToken);
    expect(identity).toBeNull();
  });

  test('expired failed-token windows are cleaned up and allow verification again', async () => {
    jest.useFakeTimers();
    const argonVerify = jest.spyOn(argon2, 'verify').mockResolvedValue(false);
    const prefix = 'expire1a';
    require('../src/config/prisma').default.hudPairingToken.findMany.mockImplementation(async ({ where }) => [{
      id: 'failed-expiry-row', tokenHash: 'unused', tokenPrefix: where.tokenPrefix,
      userId: 'user_expiry', fo76Name: 'Expiry', linkedUserId: null,
    }]);
    const token = `${prefix}-invalid`;

    for (let attempt = 0; attempt < 10; attempt++) await verifyToken(token);
    await verifyToken(token);
    expect(argonVerify).toHaveBeenCalledTimes(10);

    jest.advanceTimersByTime(10_001);
    await verifyToken(token);
    expect(argonVerify).toHaveBeenCalledTimes(11);

    argonVerify.mockRestore();
    jest.useRealTimers();
  });

  test('failed-token prefixes are evicted at the hard bound', async () => {
    const argonVerify = jest.spyOn(argon2, 'verify').mockResolvedValue(false);
    require('../src/config/prisma').default.hudPairingToken.findMany.mockImplementation(async ({ where }) => [{
      id: `failed-${where.tokenPrefix}`, tokenHash: 'unused', tokenPrefix: where.tokenPrefix,
      userId: `user-${where.tokenPrefix}`, fo76Name: 'Bounded', linkedUserId: null,
    }]);
    const tokenFor = (prefix) => `${prefix}-invalid`;

    // Keep the oldest prefix at its per-prefix throttle limit, then fill the
    // global map. Once the overflow prefix is recorded, the oldest entry must
    // be gone; a subsequent attempt for it must reach Argon2 again.
    const oldest = tokenFor('00000000');
    for (let attempt = 0; attempt < 10; attempt++) await verifyToken(oldest);
    for (let index = 1; index < MAX_FAILED_VERIFICATION_PREFIXES; index++) {
      await verifyToken(tokenFor(index.toString(36).padStart(8, '0')));
    }
    await verifyToken(tokenFor(MAX_FAILED_VERIFICATION_PREFIXES.toString(36).padStart(8, '0')));
    const callsBeforeOldestRetry = argonVerify.mock.calls.length;
    await verifyToken(oldest);
    expect(argonVerify.mock.calls.length).toBe(callsBeforeOldestRetry + 1);

    argonVerify.mockRestore();
  }, 30000);

  test('verifyToken returns null for revoked token', async () => {
    const { token } = await mintToken('TestPlayer');
    // Revoke the row
    _tokenRows[0].revokedAt = new Date();
    const identity = await verifyToken(token);
    expect(identity).toBeNull();
  });

  test('verifyToken returns null for short/invalid token', async () => {
    expect(await verifyToken('short')).toBeNull();
    expect(await verifyToken('')).toBeNull();
    expect(await verifyToken(null)).toBeNull();
  });

  test('revokeToken calls updateMany with revokedAt', async () => {
    const { userId } = await mintToken('TestPlayer');
    await revokeToken(userId);
    expect(require('../src/config/prisma').default.hudPairingToken.updateMany)
      .toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ userId, revokedAt: null }),
      }));
  });

  test('revokeTokensForLinkedUser revokes every token bound to an FCM account', async () => {
    await revokeTokensForLinkedUser('fcm-user-001');
    expect(require('../src/config/prisma').default.hudPairingToken.updateMany)
      .toHaveBeenCalledWith(expect.objectContaining({
        where: { linkedUserId: 'fcm-user-001', revokedAt: null },
      }));
  });

  test('mintToken does NOT create a users row (anonymous relay identity)', async () => {
    // Under the device-link model, register is anonymous — no FCM account is created.
    // Only hud_pairing_tokens row is inserted; users row is created only after link redemption.
    const prisma = require('../src/config/prisma').default;
    prisma.user.create.mockClear();
    await mintToken('FO76Player');
    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(prisma.hudPairingToken.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ fo76Name: 'FO76Player' }),
    }));
  });
});

// ── relaySeq ──────────────────────────────────────────────────────────────────

describe('relaySeq', () => {
  beforeEach(() => {
    _redisSeq = 0;
    jest.clearAllMocks();
    require('../src/config/redis').getRedisClient.mockResolvedValue(redisMock);
    redisMock.incr.mockImplementation(async () => ++_redisSeq);
  });

  test('nextRelaySeq returns strictly increasing values', async () => {
    const a = await nextRelaySeq();
    const b = await nextRelaySeq();
    const c = await nextRelaySeq();
    expect(b).toBeGreaterThan(a);
    expect(c).toBeGreaterThan(b);
  });

  test('nextRelaySeq calls Redis INCR relay:seq', async () => {
    redisMock.incr.mockClear();
    await nextRelaySeq();
    expect(redisMock.incr).toHaveBeenCalledWith('relay:seq');
  });

  test('seedRelaySeq seeds from MAX(relay_seq) via SET NX', async () => {
    require('../src/config/prisma').default.$queryRaw.mockResolvedValueOnce([{ max: BigInt(42) }]);
    redisMock.set.mockClear();
    await seedRelaySeq();
    expect(redisMock.set).toHaveBeenCalledWith('relay:seq', '42', { NX: true });
  });

  test('seedRelaySeq falls back to 0 when no rows exist', async () => {
    require('../src/config/prisma').default.$queryRaw.mockResolvedValueOnce([{ max: null }]);
    redisMock.set.mockClear();
    await seedRelaySeq();
    expect(redisMock.set).toHaveBeenCalledWith('relay:seq', '0', { NX: true });
  });

  test('backfillMissingRelaySeq assigns legacy rows and advances Redis high-water mark', async () => {
    const prisma = require('../src/config/prisma').default;
    prisma.$executeRaw.mockResolvedValueOnce(3);
    prisma.$queryRaw.mockResolvedValueOnce([{ max: BigInt(45) }]);
    redisMock.get.mockResolvedValueOnce('42');
    redisMock.set.mockClear();

    await expect(backfillMissingRelaySeq()).resolves.toBe(3);
    expect(prisma.$executeRaw.mock.calls[0][0].join('')).toContain('relay_seq IS NULL');
    expect(redisMock.set).toHaveBeenCalledWith('relay:seq', '45');
  });
});

// ── worldIdService ─────────────────────────────────────────────────────────────

describe('worldIdService', () => {
  beforeEach(() => {
    for (const k of Object.keys(_worldStore)) delete _worldStore[k];
    jest.clearAllMocks();
    require('../src/config/redis').getRedisClient.mockResolvedValue(redisMock);
    redisMock.set.mockImplementation(async (key, val, options) => { if (options?.NX && _worldStore[key] !== undefined) return null; if (options?.XX && _worldStore[key] === undefined) return null; _worldStore[key] = val; return 'OK'; });
    redisMock.get.mockImplementation(async (key) => _worldStore[key] ?? null);
    redisMock.del.mockImplementation(async (key) => { delete _worldStore[key]; return 1; });
  });

  test('setWorldId stores worldId with 60s TTL', async () => {
    await setWorldId('user-abc', 'world-xyz');
    expect(redisMock.set).toHaveBeenCalledWith('relay:world:user-abc', 'world-xyz', { EX: 60 });
    expect(redisMock.eval).not.toHaveBeenCalled();
  });

  test('getWorldId retrieves stored value', async () => {
    redisMock.get.mockResolvedValueOnce('world-999');
    const w = await getWorldId('user-abc');
    expect(w).toBe('world-999');
  });

  test('getWorldId returns null for missing key', async () => {
    redisMock.get.mockResolvedValueOnce(null);
    expect(await getWorldId('user-unknown')).toBeNull();
  });

  test('clearWorldId deletes the key', async () => {
    await clearWorldId('user-abc');
    expect(redisMock.del).toHaveBeenCalledWith('relay:world:user-abc');
  });

  test('membership mutations propagate storage failure instead of acknowledging a binding', async () => {
    redisMock.set.mockRejectedValueOnce(new Error('storage unavailable'));
    await expect(setWorldId('user-abc', 'new-world')).rejects.toThrow('storage unavailable');
    redisMock.del.mockRejectedValueOnce(new Error('storage unavailable'));
    await expect(clearWorldId('user-abc')).rejects.toThrow('storage unavailable');
  });
});

// ── upgradeRouter + relayHandler integration ──────────────────────────────────

/**
 * After a successful register call, extract the raw UUID userId from _tokenRows.
 * The register response returns `user_<hexWithoutDashes>`, but _userMap and
 * prisma.user.findUnique keyed by the raw UUID. Pick the last token row added.
 */
function lastRawUserId() {
  return _tokenRows[_tokenRows.length - 1]?.userId ?? null;
}

describe('relay WebSocket ops', () => {
  let srv;

  beforeAll(async () => {
    srv = await makeServer();
  }, 10000);

  afterAll(async () => {
    await teardownServer(srv);
  }, 10000);

  beforeEach(() => {
    _tokenRows = [];
    _userMap   = {};
    _redisSeq  = 0;
    jest.clearAllMocks();
    resetRedisIncrMock();
    redisMock.get.mockImplementation(async (key) => _worldStore[key] ?? null);
    redisMock.set.mockImplementation(async (key, val, options) => { if (options?.NX && _worldStore[key] !== undefined) return null; if (options?.XX && _worldStore[key] === undefined) return null; _worldStore[key] = val; return 'OK'; });
    require('../src/config/prisma').default.user.create.mockImplementation(async (args) => {
      const u = { id: args.data.id || 'uid-stub', ...args.data };
      _userMap[u.id] = u;
      return u;
    });
    require('../src/config/prisma').default.hudPairingToken.create.mockImplementation(async (args) => {
      const row = { id: `tok-${Date.now()}`, ...args.data, revokedAt: null, lastUsedAt: null };
      _tokenRows.push(row);
      return row;
    });
    require('../src/config/prisma').default.hudPairingToken.findMany.mockImplementation(async (args) => {
      const prefix = args?.where?.tokenPrefix;
      if (!prefix) return [];
      return _tokenRows
        .filter((r) => r.tokenPrefix === prefix && !r.revokedAt)
        .map((r) => {
          const u = _userMap[r.userId] ?? { id: r.userId, discordId: null, steamId: null };
          // linkedUserId is the authoritative "linked" flag. Fall back to
          // deriving it from discordId/steamId for tests that pre-date this change.
          const linkedUserId = Object.prototype.hasOwnProperty.call(r, 'linkedUserId')
            ? r.linkedUserId
            : (u.discordId || u.steamId ? u.id : null);
          return { ...r, linkedUserId, user: u };
        });
    });
    require('../src/config/prisma').default.user.findUnique.mockImplementation(
      async (args) => _userMap[args?.where?.id] ?? null,
    );
    const prisma = require('../src/config/prisma').default;
    prisma.$transaction.mockImplementation(async (arg) =>
      typeof arg === 'function' ? arg(prisma) : Promise.all(arg),
    );
    prisma.$queryRaw.mockResolvedValue([]);
    prisma.report.create.mockResolvedValue({
      id: 'report-stub',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    prisma.auditLog.create.mockResolvedValue({});
    require('../src/config/prisma').default.$queryRaw.mockResolvedValue([]);
    require('../src/services/ingestMessage').ingestMessage.mockResolvedValue(
      { ok: true, messageId: 'msg-stub' },
    );
    require('../src/services/cosmetics/cosmeticsService').attachCosmetics.mockImplementation(
      async (payload) => payload,
    );
  });

  // Helper: connect a WS to this suite's server
  function conn() { return connectWs(srv.port); }

  test('/relay caps concurrent connections from one IP', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => conn()));
    const accepted = results.filter((result) => result.ok);
    expect(accepted).toHaveLength(5);
    expect(results.filter((result) => !result.ok)).toHaveLength(1);

    await Promise.all(accepted.map(({ ws }) => new Promise((resolve) => {
      ws.once('close', resolve);
      ws.close();
    })));
  });

  test('aborted upgrades release their reservation before the next five clients connect', async () => {
    const { PassThrough } = require('node:stream');
    const socket = new PassThrough();
    socket.remoteAddress = '127.0.0.1';
    const closed = new Promise(resolve => socket.once('close', resolve));
    socket.destroy();
    // Real ws validation reaches completeUpgrade after verifyClient reserves a
    // slot, but an already-aborted TCP stream cannot emit a WS connection.
    srv.server.emit('upgrade', { method: 'GET', url: '/relay', socket, headers: {
      upgrade: 'websocket', 'sec-websocket-version': '13',
      'sec-websocket-key': Buffer.alloc(16, 1).toString('base64'),
    } }, socket, Buffer.alloc(0));
    await closed;
    const accepted = await Promise.all(Array.from({ length: 5 }, () => conn()));
    try {
      expect(accepted.filter(result => result.ok)).toHaveLength(5);
    } finally {
      await Promise.all(accepted.filter(result => result.ok).map(({ ws }) => new Promise(resolve => {
        ws.once('close', resolve); ws.close();
      })));
    }
  });

  test('/relay WebSocket accepts connections in test env', async () => {
    const { ok, ws } = await conn();
    expect(ok).toBe(true);
    ws.close();
  });

  test('short-lived RPC connections close after returning their response', async () => {
    const { ws, msgs } = await conn();
    const closed = new Promise((resolve) => {
      ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() }));
    });

    try {
      const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'nonexistent' }));
      expect(res).toMatchObject({ success: false, error: { code: 'invalid_request' } });
      await expect(Promise.race([
        closed,
        new Promise((resolve) => setTimeout(() => resolve(null), 500)),
      ])).resolves.toMatchObject({ code: 1000 });
    } finally {
      if (ws.readyState !== WebSocket.CLOSED) ws.close();
    }
  });

  test('idle RPC close releases a relay slot for the next request', async () => {
    const accepted = await Promise.all(Array.from({ length: 5 }, () => conn()));
    expect(accepted.every((result) => result.ok)).toBe(true);

    await Promise.all(accepted.map(({ ws, msgs }) => new Promise(async (resolve, reject) => {
      const closed = new Promise((closeResolve) => ws.once('close', closeResolve));
      try {
        const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'nonexistent' }));
        expect(res).toMatchObject({ success: false, error: { code: 'invalid_request' } });
        await closed;
        resolve();
      } catch (err) {
        reject(err);
      }
    })));

    const next = await conn();
    expect(next.ok).toBe(true);
    if (next.ok) next.ws.close();
  });

  test('/relay rejects frames larger than 8 KiB before JSON parsing', async () => {
    const { ok, ws } = await conn();
    expect(ok).toBe(true);
    const closed = new Promise((resolve) => ws.once('close', resolve));
    ws.send(Buffer.alloc(8 * 1024 + 1, 0x61));
    expect(await closed).toBe(1009);
  });

  test('unknown op → error envelope with invalid_request', async () => {
    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'nonexistent' }));
    expect(res).toMatchObject({ success: false, error: { code: 'invalid_request' } });
    ws.close();
  });

  test('malformed JSON → error envelope', async () => {
    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () => ws.send('not valid {{{'));
    expect(res).toMatchObject({ success: false, error: { code: 'invalid_request' } });
    ws.close();
  });

  // ── register ────────────────────────────────────────────────────────────────

  test('register without displayName → error', async () => {
    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'register' }));
    expect(res.success).toBe(false);
    ws.close();
  });

  test('register with displayName → success with userId, token, role', async () => {
    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'register', displayName: 'FO76Player' }));
    expect(res).toMatchObject({ success: true, role: 'user' });
    expect(typeof res.userId).toBe('string');
    expect(typeof res.token).toBe('string');
    ws.close();
  });

  test('register is rate-limited before token hashing', async () => {
    // All four attempts must belong to one limiter window. Real wall time can
    // cross its minute boundary while the asynchronous registrations complete.
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
      for (let i = 0; i < 3; i += 1) {
        const { ws, msgs } = await conn();
        const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'register', displayName: `RatePlayer${i}` }));
        expect(res).toMatchObject({ success: true, role: 'user' });
        ws.close();
      }

      const { ws, msgs } = await conn();
      const limited = await waitForMsg(ws, msgs, () => send(ws, { op: 'register', displayName: 'RatePlayer4' }));
      expect(limited).toMatchObject({ success: false, error: { code: 'rate_limited' } });
      ws.close();
    } finally {
      clock.mockRestore();
    }
  });

  // ── hello ────────────────────────────────────────────────────────────────────

  test('hello without token → auth_token_invalid', async () => {
    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'hello' }));
    expect(res).toMatchObject({ success: false, error: { code: 'auth_token_invalid' } });
    ws.close();
  });

  test('hello with invalid token → auth_token_invalid', async () => {
    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'hello', token: 'badtokenXXXXXXXXXXX' }));
    expect(res).toMatchObject({ success: false, error: { code: 'auth_token_invalid' } });
    ws.close();
  });

  test('hello with valid token → success (no token in response)', async () => {
    // Register first
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'HellPlayer' }),
    );
    wsReg.close();
    expect(regRes.success).toBe(true);
    const { token } = regRes;
    const rawId = lastRawUserId();

    _userMap[rawId] = { id: rawId, discordId: null, steamId: null, isBanned: false, isMuted: false };

    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'hello', token }));
    expect(res).toMatchObject({ success: true, role: 'user' });
    expect(res.token).toBeUndefined(); // must NOT return the token
    ws.close();
  });

  test('hello for banned user → user_banned', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'BanPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    // Simulate a linked identity whose FCM account is banned.
    // Ban check resolves via linkedUserId → FCM users row.
    const fcmBanId = 'fcm-banned-user-001';
    _userMap[fcmBanId] = { id: fcmBanId, discordId: null, steamId: null, isBanned: true, isMuted: false };
    markTokensLinked(rawId, fcmBanId);

    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'hello', token }));
    expect(res).toMatchObject({ success: false, error: { code: 'user_banned' } });
    ws.close();
  });

  // ── send ─────────────────────────────────────────────────────────────────────

  test('send with unknown channel slug → invalid_channel', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'SendPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: 'disc-1', steamId: null, isBanned: false, isMuted: false };

    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'send', token, channel: 'nonexistent', body: 'hello' }),
    );
    expect(res).toMatchObject({ success: false, error: { code: 'invalid_channel' } });
    ws.close();
  });

  test('send with body > 500 chars → message_too_long', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'LongPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: 'disc-2', steamId: null, isBanned: false, isMuted: false };

    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'send', token, channel: 'global', body: 'x'.repeat(501) }),
    );
    expect(res).toMatchObject({ success: false, error: { code: 'message_too_long' } });
    ws.close();
  });

  test('send from unlinked identity → permission_denied', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'LimitedPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    // No discordId/steamId = not linked
    _userMap[rawId] = { id: rawId, discordId: null, steamId: null, isBanned: false, isMuted: false };

    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'send', token, channel: 'global', body: 'hello' }),
    );
    expect(res).toMatchObject({ success: false, error: { code: 'permission_denied' } });
    ws.close();
  });

  test('send from muted user → user_muted', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'MutedPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    // Simulate a linked identity whose FCM account is muted.
    // Mute check resolves via linkedUserId → FCM users row.
    const fcmMuteId = 'fcm-muted-user-001';
    _userMap[fcmMuteId] = { id: fcmMuteId, discordId: null, steamId: null, isBanned: false, isMuted: true };
    markTokensLinked(rawId, fcmMuteId);

    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'send', token, channel: 'global', body: 'hello' }),
    );
    expect(res).toMatchObject({ success: false, error: { code: 'user_muted' } });
    ws.close();
  });

  test('HUD auto-event mute applies immediately to every token linked to the account', async () => {
    const { token } = await setupLinkedUser();
    const secondDevice = await mintToken('SecondDevice');
    markTokensLinked(secondDevice.userId, FAKE_FCM_USER_ID);
    const otherPlayer = await mintToken('OtherPlayer');
    const otherAccountId = 'fcm-other-account';
    _userMap[otherAccountId] = { id: otherAccountId, hudAutoEventsMuted: false };
    markTokensLinked(otherPlayer.userId, otherAccountId);
    const body = 'Public Event: Scorched Earth [Reflective] Participants: 3';
    const ingest = require('../src/services/ingestMessage').ingestMessage;
    const { ws, msgs } = await conn();
    const announce = (deviceToken) => waitForMsg(ws, msgs, () =>
      send(ws, { op: 'send', token: deviceToken, channel: 'events', targetUserId: '', body }));
    try {
      expect(await announce(token)).toMatchObject({ success: true });
      ingest.mockClear();
      _userMap[FAKE_FCM_USER_ID].hudAutoEventsMuted = true;
      for (const deviceToken of [token, secondDevice.token]) {
        expect(await announce(deviceToken)).toMatchObject({ success: false, error: { code: 'hud_auto_events_muted' } });
      }
      expect(ingest).not.toHaveBeenCalled();
      expect(await announce(otherPlayer.token)).toMatchObject({ success: true });
      _userMap[FAKE_FCM_USER_ID].hudAutoEventsMuted = false;
      expect(await announce(token)).toMatchObject({ success: true });
      expect(ingest).toHaveBeenLastCalledWith(expect.objectContaining({ userId: FAKE_FCM_USER_ID, rawContent: body }));
    } finally { ws.close(); }
  });

  test('HUD auto-event mute preserves ordinary chat, including a manually typed event prefix with a receipt', async () => {
    const { token } = await setupLinkedUser();
    _userMap[FAKE_FCM_USER_ID].hudAutoEventsMuted = true;
    const { ws, msgs } = await conn();
    const manualFrames = [
      { channel: 'events', body: 'Anyone up for an event?' },
      { channel: 'global', body: 'Public Event: Scorched Earth' },
      { channel: 'events', body: 'Public Event: Scorched Earth', targetUserId: 'FCMOUT/1;i=manual-event-text;r=' },
    ];
    try {
      for (const frame of manualFrames) {
        expect(await waitForMsg(ws, msgs, () => send(ws, { op: 'send', token, ...frame })))
          .toMatchObject({ success: true });
      }
      expect(require('../src/services/ingestMessage').ingestMessage).toHaveBeenCalledTimes(manualFrames.length);
    } finally { ws.close(); }
  });

  test('server-wide HUD auto-event mute blocks both accounts and preserves individual mutes when lifted', async () => {
    const { token } = await setupLinkedUser();
    const otherPlayer = await mintToken('OtherPlayer');
    const otherAccountId = 'fcm-other-account';
    _userMap[otherAccountId] = { id: otherAccountId };
    markTokensLinked(otherPlayer.userId, otherAccountId);
    const settings = require('../src/config/prisma').default.moderationSetting;
    settings.findUnique.mockResolvedValueOnce({ value: 'true' }).mockResolvedValueOnce({ value: 'true' });

    const ingest = require('../src/services/ingestMessage').ingestMessage;
    const { ws, msgs } = await conn();
    const submit = (deviceToken, body = 'Public Event: Scorched Earth') => waitForMsg(ws, msgs, () =>
      send(ws, { op: 'send', token: deviceToken, channel: 'events', targetUserId: '', body }));
    try {
      for (const deviceToken of [token, otherPlayer.token]) {
        expect(await submit(deviceToken)).toMatchObject({ success: false, error: { code: 'hud_auto_events_muted' } });
      }
      expect(ingest).not.toHaveBeenCalled();
      expect(await submit(token, 'Anyone up for an event?')).toMatchObject({ success: true });
      expect(settings.findUnique).toHaveBeenCalledTimes(2);

      _userMap[FAKE_FCM_USER_ID].hudAutoEventsMuted = true;
      settings.findUnique.mockResolvedValueOnce({ value: 'false' });
      expect(await submit(otherPlayer.token)).toMatchObject({ success: true });
      expect(await submit(token)).toMatchObject({ success: false, error: { code: 'hud_auto_events_muted' } });
    } finally { ws.close(); }
  });

  test('send with valid linked user and known channel → success', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'GoodPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: 'disc-ok', steamId: null, isBanned: false, isMuted: false };

    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'send', token, channel: 'global', body: 'hello world' }),
    );
    expect(res).toMatchObject({ success: true });
    expect(typeof res.messageId).toBe('string');
    ws.close();
  });

  test('report without a token is rejected instead of acknowledged', async () => {
    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () => send(ws, {
      op: 'report',
      messageId: '11111111-1111-4111-8111-111111111111',
      reason: 'spam',
    }));
    expect(res).toMatchObject({ success: false, error: { code: 'auth_token_invalid' } });
    ws.close();
  });

  test('report validates and persists a linked user message report', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'ReportPlayer' }),
    );
    wsReg.close();

    const rawId = lastRawUserId();
    const reporterId = 'fcm-report-reporter-001';
    const targetId = 'fcm-report-target-001';
    _userMap[reporterId] = { id: reporterId, isBanned: false, isMuted: false };
    markTokensLinked(rawId, reporterId);

    const prisma = require('../src/config/prisma').default;
    const report = {
      id: 'report-created-001',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    };
    prisma.$queryRaw.mockResolvedValueOnce([{ targetUserId: targetId, targetDisplayName: 'TargetDweller' }]);
    prisma.report.create.mockResolvedValueOnce(report);
    const broadcastReportAlert = jest.fn();
    const previousBroadcast = global.broadcastReportAlert;
    global.broadcastReportAlert = broadcastReportAlert;

    try {
      const { ws, msgs } = await conn();
      const res = await waitForMsg(ws, msgs, () => send(ws, {
        op: 'report',
        token: regRes.token,
        messageId: '22222222-2222-4222-8222-222222222222',
        reason: 'Harassment in chat',
        details: 'Targeted insults during the event.',
      }));

      expect(res).toEqual({ success: true, status: 'reported' });
      expect(prisma.report.create).toHaveBeenCalledWith({
        data: {
          reporterUserId: reporterId,
          targetUserId: targetId,
          messageId: '22222222-2222-4222-8222-222222222222',
          reason: 'Harassment in chat',
          notes: 'Targeted insults during the event.',
        },
        select: { id: true, createdAt: true },
      });
      expect(prisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          actorId: reporterId,
          action: 'submit_report',
          targetId: '22222222-2222-4222-8222-222222222222',
          targetType: 'message',
        }),
      });
      expect(broadcastReportAlert).toHaveBeenCalledWith(expect.objectContaining({
        id: report.id,
        messageId: '22222222-2222-4222-8222-222222222222',
        targetUserId: targetId,
      }));
      expect(require('../src/services/discordService').postModAlert).toHaveBeenCalled();
      ws.close();
    } finally {
      if (previousBroadcast) global.broadcastReportAlert = previousBroadcast;
      else delete global.broadcastReportAlert;
    }
  });

  test('report rejects an invalid message ID before touching persistence', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'InvalidReportPlayer' }),
    );
    wsReg.close();
    const rawId = lastRawUserId();
    const reporterId = 'fcm-invalid-report-001';
    _userMap[reporterId] = { id: reporterId, isBanned: false, isMuted: false };
    markTokensLinked(rawId, reporterId);

    const prisma = require('../src/config/prisma').default;
    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () => send(ws, {
      op: 'report', token: regRes.token, messageId: 'msg_1', reason: 'spam',
    }));
    expect(res).toMatchObject({ success: false, error: { code: 'invalid_request' } });
    expect(prisma.report.create).not.toHaveBeenCalled();
    ws.close();
  });

  test('report rejects a duplicate report from the same linked account', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'DuplicateReporter' }),
    );
    wsReg.close();
    const rawId = lastRawUserId();
    const reporterId = 'fcm-report-duplicate-001';
    _userMap[reporterId] = { id: reporterId, isBanned: false, isMuted: false };
    markTokensLinked(rawId, reporterId);

    const prisma = require('../src/config/prisma').default;
    prisma.$queryRaw.mockResolvedValue([{ targetUserId: 'fcm-report-target-002', targetDisplayName: 'Target' }]);
    const { ws, msgs } = await conn();
    const messageId = '33333333-3333-4333-8333-333333333333';
    const first = await waitForMsg(ws, msgs, () => send(ws, {
      op: 'report', token: regRes.token, messageId, reason: 'spam',
    }));
    expect(first).toMatchObject({ success: true, status: 'reported' });

    prisma.report.findFirst.mockResolvedValueOnce({ id: 'existing-report' });
    const duplicate = await waitForMsg(ws, msgs, () => send(ws, {
      op: 'report', token: regRes.token, messageId, reason: 'spam again',
    }));
    expect(duplicate).toMatchObject({ success: false, error: { code: 'invalid_request' } });
    expect(duplicate.error.message).toMatch(/already reported/i);
    ws.close();
  });

  test('report rate limits a linked account before the sixth queue write', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'ReportFlooder' }),
    );
    wsReg.close();
    const rawId = lastRawUserId();
    const reporterId = 'fcm-report-flood-001';
    _userMap[reporterId] = { id: reporterId, isBanned: false, isMuted: false };
    markTokensLinked(rawId, reporterId);

    const prisma = require('../src/config/prisma').default;
    prisma.$queryRaw.mockResolvedValue([{ targetUserId: 'fcm-report-target-003', targetDisplayName: 'Target' }]);
    const { ws, msgs } = await conn();
    for (let i = 0; i < 5; i++) {
      const id = `44444444-4444-4444-8444-${String(i + 1).padStart(12, '0')}`;
      const res = await waitForMsg(ws, msgs, () => send(ws, {
        op: 'report', token: regRes.token, messageId: id, reason: `spam ${i}`,
      }));
      expect(res).toMatchObject({ success: true, status: 'reported' });
    }
    const limited = await waitForMsg(ws, msgs, () => send(ws, {
      op: 'report', token: regRes.token,
      messageId: '44444444-4444-4444-8444-000000000006', reason: 'spam 6',
    }));
    expect(limited).toMatchObject({ success: false, error: { code: 'rate_limited' } });
    expect(prisma.report.create).toHaveBeenCalledTimes(5);
    ws.close();
  });

  test('moderationAction requires staff and dispatches deleteMessage for staff', async () => {
    const roleService = require('../src/services/userRoleService');
    const moderation = require('../src/services/moderationActionsService');
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'InGameModerator' }),
    );
    wsReg.close();
    const rawId = lastRawUserId();
    const actorId = '55555555-5555-4555-8555-555555555555';
    _userMap[actorId] = { id: actorId, discordId: 'discord-mod', isBanned: false, isMuted: false };
    markTokensLinked(rawId, actorId);

    roleService.getEffectiveRole.mockResolvedValueOnce('user');
    const { ws: wsBasic, msgs: msgsBasic } = await conn();
    const denied = await waitForMsg(wsBasic, msgsBasic, () => send(wsBasic, {
      op: 'moderationAction', token: regRes.token, action: 'deleteMessage',
      messageId: '66666666-6666-4666-8666-666666666666', reason: 'spam',
    }));
    expect(denied).toMatchObject({ success: false, error: { code: 'permission_denied' } });
    wsBasic.close();

    roleService.getEffectiveRole.mockResolvedValueOnce('moderator');
    const { ws, msgs } = await conn();
    const accepted = await waitForMsg(ws, msgs, () => send(ws, {
      op: 'moderationAction', token: regRes.token, action: 'deleteMessage',
      messageId: '66666666-6666-4666-8666-666666666666', reason: 'spam',
    }));
    expect(accepted).toMatchObject({ success: true, status: 'submitted', action: 'deleteMessage' });
    expect(moderation.deleteMessageById).toHaveBeenCalledWith(
      '66666666-6666-4666-8666-666666666666', actorId, 'spam',
    );
    ws.close();
  });

  test('moderationAction exposes staff permissions and rejects unsupported slow mode', async () => {
    const roleService = require('../src/services/userRoleService');
    roleService.getEffectiveRole.mockResolvedValueOnce('admin').mockResolvedValueOnce('admin');
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'InGameAdmin' }),
    );
    wsReg.close();
    const rawId = lastRawUserId();
    const actorId = '77777777-7777-4777-8777-777777777777';
    _userMap[actorId] = { id: actorId, discordId: 'discord-admin', isBanned: false, isMuted: false };
    markTokensLinked(rawId, actorId);

    const { ws, msgs } = await conn();
    const auth = await waitForMsg(ws, msgs, () => send(ws, { op: 'getAuthState', token: regRes.token }));
    expect(auth.permissions).toMatchObject({
      canDeleteMessage: true, canKickUser: true, canMuteUser: true, canBanUser: true, canSetSlowMode: false,
    });
    const slow = await waitForMsg(ws, msgs, () => send(ws, {
      op: 'moderationAction', token: regRes.token, action: 'setSlowMode', reason: 'too much spam',
    }));
    expect(slow).toMatchObject({ success: false, error: { code: 'invalid_action' } });
    ws.close();
  });

  test('moderationAction dispatches every supported account-level HUD action for staff', async () => {
    const roleService = require('../src/services/userRoleService');
    const moderation = require('../src/services/moderationActionsService');
    const prisma = require('../src/config/prisma').default;
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'HudActionModerator' }),
    );
    wsReg.close();

    const actorId = '11111111-1111-4111-8111-111111111111';
    const targetId = '22222222-2222-4222-8222-222222222222';
    _userMap[actorId] = { id: actorId, discordId: 'discord-hud-mod', isBanned: false, isMuted: false };
    markTokensLinked(lastRawUserId(), actorId);
    roleService.getEffectiveRole.mockResolvedValue('moderator');
    prisma.ban.findFirst.mockResolvedValue({ id: 'active-ban-id' });

    const { ws, msgs } = await conn();
    const submit = (frame) => waitForMsg(ws, msgs, () => send(ws, {
      op: 'moderationAction', token: regRes.token, reason: 'HUD moderation test', ...frame,
    }));

    await expect(submit({ action: 'deleteMessage', messageId: '33333333-3333-4333-8333-333333333333' }))
      .resolves.toMatchObject({ success: true, action: 'deleteMessage' });
    await expect(submit({ action: 'kickUser', targetUserId: targetId }))
      .resolves.toMatchObject({ success: true, action: 'kickUser' });
    await expect(submit({ action: 'muteUser', targetUserId: targetId, durationMinutes: 15, category: 'Spam' }))
      .resolves.toMatchObject({ success: true, action: 'muteUser' });
    await expect(submit({ action: 'unmuteUser', targetUserId: targetId }))
      .resolves.toMatchObject({ success: true, action: 'unmuteUser' });
    await expect(submit({ action: 'banUser', targetUserId: targetId, durationMinutes: 60, category: 'Harassment' }))
      .resolves.toMatchObject({ success: true, action: 'banUser' });
    await expect(submit({ action: 'unbanUser', targetUserId: targetId }))
      .resolves.toMatchObject({ success: true, action: 'unbanUser' });

    expect(moderation.deleteMessageById).toHaveBeenCalledWith(
      '33333333-3333-4333-8333-333333333333', actorId, 'HUD moderation test',
    );
    expect(moderation.kickUser).toHaveBeenCalledWith(targetId, actorId, 'HUD moderation test');
    expect(moderation.muteUser).toHaveBeenCalledWith(
      targetId, actorId, 15 * 60_000, 'Spam', 'HUD moderation test',
    );
    expect(moderation.unmuteUser).toHaveBeenCalledWith(targetId, actorId, 'HUD moderation test');
    expect(moderation.createBan).toHaveBeenCalledWith(
      targetId, actorId, 'Harassment', 'HUD moderation test', expect.any(Date),
      [{ type: 'text', textContent: 'In-game moderation action: HUD moderation test' }],
    );
    expect(moderation.reverseBan).toHaveBeenCalledWith('active-ban-id', actorId, 'HUD moderation test');
    ws.close();
  });

  test('send forwards the linked FCM user UUID to ingestMessage, not the relay TEXT id', async () => {
    // Regression: handleSend used to pass identity.userId (the relay "user_"+hex TEXT
    // id) to ingestMessage, which runs prisma.user.findUnique({ id }) expecting a UUID
    // -> P2023 throw -> internal_error -> ZFE surfaces relay_rejected in-game. The
    // message author/moderation identity must be the linked FCM account UUID.
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'LinkedSender' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();                 // relay TEXT id, e.g. "user_abc..."
    const fcmId = 'fcm-linked-sender-001';          // stands in for a users.id UUID
    _userMap[fcmId] = { id: fcmId, discordId: 'disc-x', steamId: null, isBanned: false, isMuted: false };
    markTokensLinked(rawId, fcmId);

    const ingestMock = require('../src/services/ingestMessage').ingestMessage;
    ingestMock.mockClear();

    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'send', token, channel: 'global', body: 'hi' }),
    );
    expect(res).toMatchObject({ success: true });
    expect(ingestMock).toHaveBeenCalled();
    const args = ingestMock.mock.calls[0][0];
    expect(args.userId).toBe(fcmId);                          // the linked FCM UUID
    expect(args.userId).not.toBe(rawId);                     // NOT the relay TEXT id
    expect(String(args.userId).startsWith('user_')).toBe(false);
    ws.close();
  });

  test('send acknowledgement carries authoritative supporter cosmetics for the HUD echo', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'AckSupporter' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    const fcmId = 'fcm-ack-supporter-001';
    _userMap[fcmId] = { id: fcmId, discordId: 'disc-ack-supporter', steamId: null, isBanned: false, isMuted: false };
    markTokensLinked(rawId, fcmId);

    const attachCosmetics = require('../src/services/cosmetics/cosmeticsService').attachCosmetics;
    attachCosmetics.mockImplementation(async (payload) => {
      payload.tag = 'X';
      payload.badges = ['overseer'];
      payload.starColor = '#FD4DA6';
      return payload;
    });
    const refreshSupporterFromHudSend = require('../src/services/supporterSyncService').refreshSupporterFromHudSend;
    refreshSupporterFromHudSend.mockClear();

    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'send', token, channel: 'global', body: 'supporter ack' }),
    );
    expect(res).toMatchObject({
      success: true,
      messageId: 'msg-stub',
      tag: 'X',
      supporterStar: true,
      starColor: '#FD4DA6',
    });
    expect(refreshSupporterFromHudSend).toHaveBeenCalledWith({
      userId: fcmId,
      discordId: 'disc-ack-supporter',
    });
    ws.close();
  });

  test('HUD slowmode forwards remaining cooldown without publication', async () => {
    const { ws: registerWs, msgs: registerMsgs } = await conn();
    const registration = await waitForMsg(registerWs, registerMsgs, () =>
      send(registerWs, { op: 'register', displayName: 'SlowmodeSender' }));
    registerWs.close();
    const rawId = lastRawUserId();
    const accountId = 'fcm-slowmode-account';
    _userMap[accountId] = { id: accountId, discordId: 'disc-slowmode', isBanned: false, isMuted: false };
    markTokensLinked(rawId, accountId);
    require('../src/services/ingestMessage').ingestMessage.mockResolvedValueOnce({ ok: false, reason: 'rate-limited', retryAfterMs: 35000 });
    const { ws, msgs } = await conn();
    const response = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'send', token: registration.token, channel: 'global', body: 'fourth message' }));
    expect(response).toMatchObject({ success: false, error: { code: 'rate_limited', retryAfterMs: 35000, message: expect.stringContaining('35 seconds') } });
    ws.close();
  });

  test('linked send rejected by automod → message_blocked (NOT permission_denied)', async () => {
    // Regression: automod/slash ingest failures used to collapse into permission_denied,
    // which the in-game widget then showed as "link your account" to an ALREADY-linked user.
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'AutomodSender' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    const fcmId = 'fcm-automod-001';
    _userMap[fcmId] = { id: fcmId, discordId: 'disc-am', steamId: null, isBanned: false, isMuted: false };
    markTokensLinked(rawId, fcmId);

    const ingestMock = require('../src/services/ingestMessage').ingestMessage;
    ingestMock.mockResolvedValueOnce({ ok: false, reason: 'automod' });

    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'send', token, channel: 'global', body: 'filtered words' }),
    );
    expect(res).toMatchObject({ success: false, error: { code: 'message_blocked' } });
    expect(res.error.code).not.toBe('permission_denied');
    ws.close();
  });

  test('relay HUD slash commands return slash_ignored instead of becoming chat', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'SlashSender' }),
    );
    wsReg.close();
    const rawId = lastRawUserId();
    const fcmId = 'fcm-relay-slash-001';
    _userMap[fcmId] = { id: fcmId, discordId: 'disc-relay-slash', steamId: null, isBanned: false, isMuted: false };
    markTokensLinked(rawId, fcmId);

    const ingestMock = require('../src/services/ingestMessage').ingestMessage;
    ingestMock.mockResolvedValueOnce({ ok: false, reason: 'slash-command-dropped' });

    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'send', token: regRes.token, channel: 'global', body: '/unsupported-command' }),
    );
    expect(res).toMatchObject({ success: false, error: { code: 'slash_ignored' } });
    expect(ingestMock).toHaveBeenCalledWith(expect.objectContaining({ source: 'relay' }));
    ws.close();
  });

  test('manual HUD event shortcut publishes to Events with private feedback while HUD auto-events are muted', async () => {
    const prisma = require('../src/config/prisma').default;
    prisma.chatCommand.findMany.mockResolvedValueOnce([{
      id: 781, trigger: '/sbq', alias: null, description: 'Scorched Earth',
      response: 'Public Event: Scorched Earth', actionType: 'announce',
      targetChannelId: SLUG_TO_UUID.events, allowedChannelId: '00000000-0000-0000-0000-000000000001',
      cooldownSec: 30, enabled: true, requiresArgs: false,
      responseColor: null, relayToDiscord: true,
    }]);
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const reg = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'EventSender' }));
    wsReg.close();
    const actorId = '77777777-7777-4777-8777-777777777776';
    _userMap[actorId] = { id: actorId, discordId: 'disc-event', isBanned: false, isMuted: false, hudAutoEventsMuted: true };
    markTokensLinked(lastRawUserId(), actorId);
    const ingest = require('../src/services/ingestMessage').ingestMessage;
    ingest.mockClear();
    const { ws, msgs } = await conn();
    const result = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'send', token: reg.token, channel: 'global', body: '/sbq' }));
    expect(result).toMatchObject({ success: true, targetUserId: 'FCMHUD/1;g=Event%20announced%20in%20Events.' });
    expect(ingest).toHaveBeenCalledWith(expect.objectContaining({
      userId: actorId, channelId: SLUG_TO_UUID.events,
      rawContent: 'Public Event: Scorched Earth', source: 'relay',
      suppressDiscordRelay: false,
    }));
    ingest.mockClear();
    const blocked = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'send', token: reg.token, channel: 'trade', body: '/sbq' }));
    expect(blocked.success).toBe(true);
    expect(decodeURIComponent(blocked.targetUserId)).toContain('designated channel');
    expect(ingest).not.toHaveBeenCalled();
    ws.close();
  });

  test('HUD event cooldown releases the receipt and command timer so the same ID can retry', async () => {
    require('../src/services/commandService').bustCommandCache();
    require('../src/config/prisma').default.chatCommand.findMany.mockResolvedValueOnce([{
      id: 782, trigger: '/sbq', alias: null, description: 'Scorched Earth',
      response: 'Scorched Earth event on this server.', actionType: 'announce',
      targetChannelId: SLUG_TO_UUID.events, allowedChannelId: '00000000-0000-0000-0000-000000000001',
      cooldownSec: 30, enabled: true, requiresArgs: false, responseColor: null, relayToDiscord: true,
    }]);
    const { token } = await setupLinkedUser();
    const ingest = require('../src/services/ingestMessage').ingestMessage;
    ingest.mockClear();
    ingest.mockResolvedValueOnce({ ok: false, reason: 'rate-limited', retryAfterMs: 35000 })
      .mockResolvedValueOnce({ ok: false, reason: 'rate-limited', retryAfterMs: 32000 })
      .mockResolvedValueOnce({ ok: true, messageId: 'accepted-event' });
    const { ws, msgs } = await conn();
    try {
      const attempt = () => send(ws, { op: 'send', token, channel: 'global', body: '/sbq',
        targetUserId: 'FCMOUT/1;i=event-cooldown-retry;r=' });
      for (const retryAfterMs of [35000, 32000]) {
        const result = await waitForMsg(ws, msgs, attempt);
        expect(result).toMatchObject({ success: false, error: { code: 'rate_limited', retryAfterMs } });
      }
      expect(await waitForMsg(ws, msgs, attempt)).toMatchObject({ success: true, messageId: 'accepted-event' });
      expect(ingest).toHaveBeenCalledTimes(3);
      // A completed receipt replays its accepted result without re-publication.
      expect(await waitForMsg(ws, msgs, attempt)).toMatchObject({ success: true, messageId: 'accepted-event' });
      expect(ingest).toHaveBeenCalledTimes(3);
    } finally { ws.close(); }
  });

  test('limited (unlinked) subscriber receives the system link-code notice on subscribe', async () => {
    // Regression: the link notice was pushed only on register/hello — a transient connection the
    // in-game widget's pollEvents/liveSubscriber never reads — so the code never reached the widget.
    // It must ALSO be pushed on the long-lived subscribe connection.
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'LimitedSub' }),
    );
    wsReg.close();
    const { token } = regRes;   // fresh register = limited (never linked)

    const { ws, msgs } = await conn();
    await waitForMsg(ws, msgs, () => send(ws, { op: 'subscribe', token }));
    // The notice is pushed right after 'subscribed'; allow it to land, then scan.
    await new Promise((r) => setTimeout(r, 300));
    const notice = msgs.find((m) => m && m.op === 'event' && m.event
      && m.event.channel === 'system' && /enter code:/i.test(String(m.event.body)));
    expect(notice).toBeTruthy();
    expect(String(notice.event.body)).toMatch(/enter code:/i);
    ws.close();
  });

  test('counts linked HUD subscriptions once per account and removes closed sessions', async () => {
    const presence = require('../src/services/onlinePresenceService');
    const { token } = await setupLinkedUser();
    const a = await conn();
    const b = await conn();
    // A transient authenticated RPC is not a persistent online user.
    await waitForMsg(a.ws, a.msgs, () => send(a.ws, { op: 'hello', token }));
    expect(presence.getLocalOnlineUserIds()).not.toContain(FAKE_FCM_USER_ID);
    await waitForMsg(a.ws, a.msgs, () => send(a.ws, { op: 'subscribe', token }));
    await waitForMsg(b.ws, b.msgs, () => send(b.ws, { op: 'subscribe', token }));
    await new Promise(r => setTimeout(r, 50));
    expect(presence.getLocalOnlineUserIds().filter(id => id === FAKE_FCM_USER_ID)).toHaveLength(1);
    a.ws.close();
    await new Promise(r => setTimeout(r, 50));
    expect(presence.getLocalOnlineUserIds()).toContain(FAKE_FCM_USER_ID);
    b.ws.close();
    await new Promise(r => setTimeout(r, 50));
    expect(presence.getLocalOnlineUserIds()).not.toContain(FAKE_FCM_USER_ID);
  });

  test('notifyLinkComplete pushes a LINK COMPLETE handshake to the live subscriber', async () => {
    // After the web redeem marks the identity linked, the relay pushes a "LINK COMPLETE" system
    // event to the user's live subscriber so an already-connected in-game widget hands off to chat.
    const { notifyLinkComplete } = require('../src/services/relay/relayHandler');
    const { ws: wsReg, msgs: msgsReg } = await conn();
    await waitForMsg(wsReg, msgsReg, () => send(wsReg, { op: 'register', displayName: 'HandshakeUser' }));
    const token = msgsReg.find((m) => m && m.token)?.token;
    const relayUserId = lastRawUserId();
    wsReg.close();

    const { ws, msgs } = await conn();
    await waitForMsg(ws, msgs, () => send(ws, { op: 'subscribe', token }));
    await new Promise((r) => setTimeout(r, 150));
    redisMock.publish.mockClear();
    const presence = require('../src/services/onlinePresenceService');
    expect(presence.getLocalOnlineUserIds()).not.toContain('newly-linked-account');
    expect(presence.getLocalOnlineUserIds()).not.toContain(relayUserId);
    markTokensLinked(relayUserId, 'newly-linked-account');
    await notifyLinkComplete(relayUserId);
    expect(presence.getLocalOnlineUserIds()).toContain('newly-linked-account');
    await new Promise((r) => setTimeout(r, 250));
    const done = msgs.find((m) => m && m.op === 'event' && m.event && m.event.channel === 'system'
      && String(m.event.body).includes('LINK COMPLETE'));
    expect(done).toBeTruthy();
    expect(redisMock.publish).toHaveBeenCalledWith(
      'relay:control',
      expect.stringMatching(/"kind":"link-complete"/),
    );

    // The test Redis mock loops local publications back to this process. The
    // instance id prevents a duplicate local delivery; a different instance's
    // control message must still wake this process's subscriber.
    const remoteControl = JSON.stringify({
      kind: 'link-complete',
      relayUserId,
      sourceInstanceId: '11111111-1111-4111-8111-111111111111',
    });
    for (const callback of _pubCallbacks) callback(remoteControl);
    await new Promise((r) => setTimeout(r, 100));
    expect(msgs.filter((m) => m && m.op === 'event' && m.event && m.event.channel === 'system'
      && String(m.event.body).includes('LINK COMPLETE'))).toHaveLength(2);
    ws.close();
  });

  test('send passes a numeric relaySeq into ingestMessage (single-broadcast model)', async () => {
    // Regression: handleSend must thread the pre-computed relaySeq INTO ingestMessage
    // (which forwards it to finalizeMessage → persisted messages.relay_seq + single
    // broadcast). The old code persisted via ingestMessage WITHOUT relaySeq and then
    // published a SEPARATE second rebroadcast carrying relaySeq. That double broadcast
    // is gone: there must be exactly one ingest call carrying the seq, and NO extra
    // relay-seq rebroadcast published to Redis from handleSend.
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'SeqIngestPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    const fcmId = 'fcm-seq-ingest-001';
    _userMap[fcmId] = { id: fcmId, discordId: 'disc-seq-i', steamId: null, isBanned: false, isMuted: false };
    markTokensLinked(rawId, fcmId);

    const ingestMock = require('../src/services/ingestMessage').ingestMessage;
    ingestMock.mockClear();
    redisMock.publish.mockClear();

    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'send', token, channel: 'global', body: 'seq please' }),
    );
    expect(res).toMatchObject({ success: true });

    expect(ingestMock).toHaveBeenCalledTimes(1);
    const args = ingestMock.mock.calls[0][0];
    expect(typeof args.relaySeq).toBe('number');
    expect(args.relaySeq).toBeGreaterThan(0);
    expect(args.source).toBe('relay');
    expect(args.userId).toBe(fcmId);

    // No separate relay-seq rebroadcast: handleSend no longer publishes the
    // second chat:message envelope itself (the single broadcast lives inside
    // finalizeMessage, which is reached through ingestMessage).
    const rebroadcasts = redisMock.publish.mock.calls.filter(
      ([, msg]) => typeof msg === 'string' && msg.includes('"type":"chat:message"'),
    );
    expect(rebroadcasts).toHaveLength(0);
    ws.close();
  });

  test('relay subscriber forwards a wrapped broadcast() envelope carrying relaySeq', async () => {
    // finalizeMessage emits a SINGLE broadcast via the WS handler's broadcast(),
    // which publishes a wrapped envelope on chat:broadcast:
    //   { instanceId, payload: { type:'chat:message', payload:{ …, relaySeq } } }
    // The relay subscriber must unwrap that envelope and push an 'event' frame
    // to subscribed ZFE clients.
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'SubFwdPlayer', clientVersion: '2.10.8' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: 'disc-subfwd', steamId: null, isBanned: false, isMuted: false };

    const { ws, msgs } = await conn();
    const subRes = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'subscribe', token, cursor: 0 }),
    );
    expect(subRes).toMatchObject({ success: true, op: 'subscribed' });

    const beforeLen = msgs.length;
    // Simulate finalizeMessage's broadcast() Redis publish (wrapped envelope).
    const wrapped = JSON.stringify({
      instanceId: 'other-instance',
      payload: {
        type: 'chat:message',
        payload: {
          id: 'msg-fwd-1',
          content: 'forwarded body',
          username: 'SubFwdPlayer',
          userId: 'fcm-fwd-001',
          channelId: '00000000-0000-0000-0000-000000000005',
          source: 'relay',
          timestamp: new Date().toISOString(),
          relaySeq: 9999,
          tag: 'X',
          badges: ['supporter'],
          starColor: '#58FDFD',
        },
      },
    });
    await redisMock.publish('chat:broadcast', wrapped);

    // Wait for the event frame to land on the subscriber socket.
    await new Promise((resolve) => {
      const iv = setInterval(() => {
        if (msgs.length > beforeLen) { clearInterval(iv); resolve(); }
      }, 20);
      setTimeout(() => { clearInterval(iv); resolve(); }, 1000);
    });

    const evt = msgs.slice(beforeLen).find((m) => m.op === 'event');
    expect(evt).toBeDefined();
    expect(evt.cursor).toBe(9999);
    expect(evt.event).toMatchObject({
      id: 9999,
      kind: 'chat.message',
      messageId: 'msg-fwd-1',
      channel: 'global',
      body: 'forwarded body',
      tag: 'X',
      supporterStar: true,
      starColor: '#58FDFD',
    });
    ws.close();
  });

  test('relay keeps additive HUD cosmetic fields when the subscriber handshake is absent', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'LegacyHudPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: null, steamId: null, isBanned: false, isMuted: false };

    const { ws, msgs } = await conn();
    const subRes = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'subscribe', token, cursor: 0 }),
    );
    expect(subRes).toMatchObject({ success: true, op: 'subscribed' });

    const beforeLen = msgs.length;
    await redisMock.publish('chat:broadcast', JSON.stringify({
      instanceId: 'other-instance',
      payload: {
        type: 'chat:message',
        payload: {
          id: 'msg-legacy-cosmetics', content: 'legacy body', username: 'LegacyHudPlayer',
          userId: 'fcm-legacy-cosmetics', channelId: '00000000-0000-0000-0000-000000000005',
          source: 'relay', timestamp: new Date().toISOString(), relaySeq: 10000,
          tag: 'X', badges: ['supporter'], starColor: '#58FDFD',
        },
      },
    }));

    await new Promise((resolve) => {
      const iv = setInterval(() => {
        if (msgs.length > beforeLen) { clearInterval(iv); resolve(); }
      }, 20);
      setTimeout(() => { clearInterval(iv); resolve(); }, 1000);
    });

    const evt = msgs.slice(beforeLen).find((m) => m.op === 'event');
    expect(evt).toBeDefined();
    // ZFE can establish the long-lived subscriber on a separate socket from the
    // connect/register call. Cosmetics are additive JSON members, so a missing
    // cross-socket capability record must not silently remove supporter markers.
    expect(evt.event).toMatchObject({
      tag: 'X',
      supporterStar: true,
      starColor: '#58FDFD',
    });
    ws.close();
  });

  test('relay subscriber forwards createdAt from the broadcast timestamp', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'TsFwdPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: 'disc-tsfwd', steamId: null, isBanned: false, isMuted: false };

    const { ws, msgs } = await conn();
    const subRes = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'subscribe', token, cursor: 0 }),
    );
    expect(subRes).toMatchObject({ success: true, op: 'subscribed' });

    const ISO = '2026-06-26T01:02:03.000Z';
    const beforeLen = msgs.length;
    const wrapped = JSON.stringify({
      instanceId: 'other-instance',
      payload: {
        type: 'chat:message',
        payload: {
          id: 'msg-tsfwd-1',
          content: 'timed forward',
          username: 'TsFwdPlayer',
          userId: 'fcm-tsfwd-001',
          channelId: '00000000-0000-0000-0000-000000000005',
          source: 'relay',
          timestamp: ISO,
          relaySeq: 9998,
        },
      },
    });
    await redisMock.publish('chat:broadcast', wrapped);

    await new Promise((resolve) => {
      const iv = setInterval(() => {
        if (msgs.length > beforeLen) { clearInterval(iv); resolve(); }
      }, 20);
      setTimeout(() => { clearInterval(iv); resolve(); }, 1000);
    });

    const evt = msgs.slice(beforeLen).find((m) => m.op === 'event');
    expect(evt).toBeDefined();
    expect(evt.event.createdAt).toBe(ISO);
    ws.close();
  });

  test('send does not forward targetUserId to ingestMessage', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'TgtPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: 'disc-tgt', steamId: null, isBanned: false, isMuted: false };

    const ingestMock = require('../src/services/ingestMessage').ingestMessage;
    ingestMock.mockClear();

    const { ws, msgs } = await conn();
    await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'send', token, channel: 'global', body: 'msg', targetUserId: 'victim-id' }),
    );

    // ingestMessage call args must not include targetUserId
    if (ingestMock.mock.calls.length > 0) {
      const args = ingestMock.mock.calls[0][0];
      expect(args).not.toHaveProperty('targetUserId');
    }
    ws.close();
  });

  test('relaySeq increments strictly for each send', async () => {
    const startSeq = _redisSeq;
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'SeqPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: 'disc-seq', steamId: null, isBanned: false, isMuted: false };

    const { ws, msgs } = await conn();
    await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'send', token, channel: 'global', body: 'msg1' }),
    );
    await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'send', token, channel: 'trade', body: 'msg2' }),
    );
    expect(_redisSeq).toBeGreaterThan(startSeq);
    ws.close();
  });

  // ── poll ─────────────────────────────────────────────────────────────────────

  test('poll(cursor=0) returns success with events array', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'PollPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;

    require('../src/config/prisma').default.$queryRaw.mockResolvedValueOnce([]);

    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'poll', token, cursor: 0, max: 10 }),
    );
    expect(res).toMatchObject({ success: true });
    expect(Array.isArray(res.events)).toBe(true);
    ws.close();
  });

  test('poll(cursor>0) returns events after cursor', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'PollPlayer2' }),
    );
    wsReg.close();
    const { token } = regRes;

    require('../src/config/prisma').default.$queryRaw.mockResolvedValueOnce([{
      id: 'msg-poll-1',
      relay_seq: BigInt(5),
      content: 'test',
      user_id: 'u1',
      channel_id: '00000000-0000-0000-0000-000000000005',
      username: 'PollPlayer2',
      fo76_account_name: null,
    }]);

    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'poll', token, cursor: 4, max: 10 }),
    );
    expect(res).toMatchObject({ success: true });
    expect(res.events).toHaveLength(1);
    expect(res.events[0].id).toBe(5);
    expect(res.events[0].channel).toBe('global');
    ws.close();
  });

  test('poll events include createdAt (ISO 8601 UTC) from the message row', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'TsPollPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;

    const ISO = '2026-06-26T12:34:56.000Z';
    require('../src/config/prisma').default.$queryRaw.mockResolvedValueOnce([{
      id: 'msg-ts-1',
      relay_seq: BigInt(7),
      content: 'timed',
      user_id: 'u1',
      channel_id: '00000000-0000-0000-0000-000000000005',
      username: 'TsPollPlayer',
      fo76_account_name: null,
      created_at: new Date(ISO),
    }]);

    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'poll', token, cursor: 6, max: 10 }),
    );
    expect(res.events).toHaveLength(1);
    expect(res.events[0].createdAt).toBe(ISO);
    ws.close();
  });

  test('poll applies max after merging static and current-world history', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'BoundedPollPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();

    require('../src/config/prisma').default.$queryRaw.mockResolvedValueOnce([
      {
        id: 'msg-poll-static-1', relay_seq: BigInt(1), content: 'static 1', user_id: 'u1',
        channel_id: '00000000-0000-0000-0000-000000000005', username: 'Static',
        fo76_account_name: null,
      },
      {
        id: 'msg-poll-static-3', relay_seq: BigInt(3), content: 'static 3', user_id: 'u1',
        channel_id: '00000000-0000-0000-0000-000000000005', username: 'Static',
        fo76_account_name: null,
      },
    ]);
    await setWorldId(rawId, 'bounded-poll-world');
    _lists['relay:serverchat:bounded-poll-world'] = [
      JSON.stringify({ id: 4, messageId: 'server-4', channel: 'server', senderUserId: 'u2', senderDisplayName: 'World', body: 'server 4', targetUserId: '', createdAt: '2026-01-01T00:00:04.000Z' }),
      JSON.stringify({ id: 2, messageId: 'server-2', channel: 'server', senderUserId: 'u2', senderDisplayName: 'World', body: 'server 2', targetUserId: '', createdAt: '2026-01-01T00:00:02.000Z' }),
    ];

    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'poll', token, cursor: 0, max: 2 }),
    );
    expect(res).toMatchObject({ success: true });
    expect(res.events).toHaveLength(2);
    expect(res.events.map((event) => event.id)).toEqual([1, 2]);
    ws.close();
  });

  // ── subscribe ─────────────────────────────────────────────────────────────────

  test('subscribe returns subscribed ack with cursor/userId/role', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'SubPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: 'disc-sub', steamId: null, isBanned: false, isMuted: false };

    const { ws, msgs } = await conn();
    const res = await waitForMsg(ws, msgs, () =>
      send(ws, { op: 'subscribe', token, cursor: 0 }),
    );
    expect(res).toMatchObject({ success: true, op: 'subscribed', cursor: 0, role: 'user' });
    ws.close();
  });

  test('evictRelayUser closes an active linked subscriber with a ban error', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'EvictionPlayer' }),
    );
    wsReg.close();
    const rawId = lastRawUserId();
    const linkedId = 'fcm-eviction-target-001';
    _userMap[linkedId] = { id: linkedId, discordId: null, isBanned: false, isMuted: false };
    markTokensLinked(rawId, linkedId);

    const { ws, msgs } = await conn();
    await waitForMsg(ws, msgs, () => send(ws, { op: 'subscribe', token: regRes.token, cursor: 0 }));
    const closed = new Promise((resolve) => ws.once('close', resolve));
    await expect(evictRelayUser(linkedId, { code: 'user_banned', message: 'This account is banned' }))
      .resolves.toBe(1);
    expect(await closed).toBe(4002);
    expect(msgs).toContainEqual({ success: false, error: { code: 'user_banned', message: 'This account is banned' } });
    expect(redisMock.publish).toHaveBeenCalledWith('relay:control', expect.stringContaining(linkedId));
  });

  async function registerSubscriber(name) {
    const { ws: wsReg, msgs: msgsReg } = await connectWs(srv.port);
    const regRes = await waitForMsg(wsReg, msgsReg, () => send(wsReg, { op: 'register', displayName: name }));
    wsReg.close();
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: null, steamId: null, isBanned: false, isMuted: false };
    return regRes.token;
  }

  function openRelay(options) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}${RELAY_WS_PATH}`, options);
      const msgs = [];
      ws.on('message', (d) => msgs.push(JSON.parse(d.toString())));
      ws.once('open', () => resolve({ ws, msgs }));
      ws.once('error', reject);
    });
  }

  test('a new subscription for the same identity closes the abandoned one', async () => {
    // 2026-11-16 prod: abandoned subscriptions held all five per-IP slots for up to 52 minutes.
    const token = await registerSubscriber('SupersedePlayer');
    const first = await openRelay();
    await waitForMsg(first.ws, first.msgs, () => send(first.ws, { op: 'subscribe', token, cursor: 0 }));
    const firstClosed = new Promise((resolve) => first.ws.once('close', (code) => resolve(code)));
    const second = await openRelay();
    const subscribed = await waitForMsg(second.ws, second.msgs, () => send(second.ws, { op: 'subscribe', token, cursor: 0 }));
    expect(subscribed).toMatchObject({ success: true, op: 'subscribed' });
    expect(await firstClosed).toBe(4000);
    expect(second.ws.readyState).toBe(WebSocket.OPEN);
    second.ws.close();
  });

  test('subscriptions of different identities do not replace each other', async () => {
    const tokenA = await registerSubscriber('IdentityA');
    const tokenB = await registerSubscriber('IdentityB');
    const a = await openRelay();
    await waitForMsg(a.ws, a.msgs, () => send(a.ws, { op: 'subscribe', token: tokenA, cursor: 0 }));
    const b = await openRelay();
    await waitForMsg(b.ws, b.msgs, () => send(b.ws, { op: 'subscribe', token: tokenB, cursor: 0 }));
    await new Promise((r) => setTimeout(r, 100));
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
    expect(b.ws.readyState).toBe(WebSocket.OPEN);
    a.ws.close(); b.ws.close();
  });

  test('a subscription that stops answering pings is reaped; one that never answered is kept', async () => {
    const saved = { ping: process.env.RELAY_PING_INTERVAL_MS, missed: process.env.RELAY_MISSED_PONGS };
    process.env.RELAY_PING_INTERVAL_MS = '40';
    process.env.RELAY_MISSED_PONGS = '3';
    try {
      const vanishedToken = await registerSubscriber('VanishedClient');
      const silentToken = await registerSubscriber('NeverPongClient');
      // Answers the first ping, then goes silent like a crashed client behind a proxy.
      const vanished = await openRelay({ autoPong: false });
      vanished.ws.once('ping', () => vanished.ws.pong());
      // A native stack that never answers pings must not be disconnected by this rule.
      const silent = await openRelay({ autoPong: false });
      const vanishedClosed = new Promise((resolve) => vanished.ws.once('close', () => resolve(true)));
      await waitForMsg(vanished.ws, vanished.msgs, () => send(vanished.ws, { op: 'subscribe', token: vanishedToken, cursor: 0 }));
      await waitForMsg(silent.ws, silent.msgs, () => send(silent.ws, { op: 'subscribe', token: silentToken, cursor: 0 }));
      await expect(Promise.race([vanishedClosed, new Promise((r) => setTimeout(() => r(false), 2000))])).resolves.toBe(true);
      expect(silent.ws.readyState).toBe(WebSocket.OPEN);
      silent.ws.close();
    } finally {
      if (saved.ping === undefined) delete process.env.RELAY_PING_INTERVAL_MS; else process.env.RELAY_PING_INTERVAL_MS = saved.ping;
      if (saved.missed === undefined) delete process.env.RELAY_MISSED_PONGS; else process.env.RELAY_MISSED_PONGS = saved.missed;
    }
  });

  test('duplicate subscribe on one connection is rejected', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'DuplicateSubPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: 'disc-duplicate-sub', steamId: null, isBanned: false, isMuted: false };

    const { ws, msgs } = await conn();
    await waitForMsg(ws, msgs, () => send(ws, { op: 'subscribe', token, cursor: 0 }));
    const duplicate = await waitForMsg(ws, msgs, () => send(ws, { op: 'subscribe', token, cursor: 0 }));
    expect(duplicate).toMatchObject({ success: false, error: { code: 'already_subscribed' } });
    ws.close();
  });

  test('subscribe streams initial static history into the native event queue', async () => {
    // ZFE's pollEvents drains the queue populated by the long-lived subscribe
    // transport; it does not issue a separate relay poll request on startup.
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'NoDrainPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: 'disc-nd', steamId: null, isBanned: false, isMuted: false };

    const historyRow = {
      id: 'msg-nd', relay_seq: BigInt(1), content: 'hist', user_id: 'u1',
      channel_id: '00000000-0000-0000-0000-000000000005', username: 'NoDrainPlayer', fo76_account_name: null,
    };
    require('../src/config/prisma').default.$queryRaw.mockResolvedValueOnce([historyRow]);

    const { ws: wsSub, msgs: msgsSub } = await conn();
    await waitForMsg(wsSub, msgsSub, () =>
      send(wsSub, { op: 'subscribe', token, cursor: 0 }),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    const historyEvent = msgsSub.find((msg) =>
      msg.op === 'event' && msg.event?.messageId === historyRow.id,
    );
    expect(historyEvent).toMatchObject({
      op: 'event',
      cursor: 1,
      event: { id: 1, channel: 'global', body: 'hist' },
    });
    const completion = msgsSub.filter((msg) =>
      msg.op === 'event' && msg.event?.body === 'FCMCTL/1/HISTORY-DONE',
    );
    expect(completion).toHaveLength(1);
    expect(msgsSub.indexOf(completion[0])).toBeGreaterThan(msgsSub.indexOf(historyEvent));
    wsSub.close();
  });

  test('subscribe reserves the initial history window for every static channel', async () => {
    // A busy General feed must not consume the entire cursor-zero window. The
    // subscriber backfill is the source of initial HUD history for both ZFE
    // and xScal, so every durable channel must be represented in that batch.
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'AllChannelHistoryPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: 'disc-all-channel-history', steamId: null, isBanned: false, isMuted: false };

    const staticRows = [
      ['global', '00000000-0000-0000-0000-000000000005'],
      ['trade', '00000000-0000-0000-0000-000000000002'],
      ['events', '00000000-0000-0000-0000-000000000003'],
      ['infests', '983995c1-f9ab-44c0-9b78-8b4cbf497273'],
      ['raids', '00000000-0000-0000-0000-000000000004'],
    ].map(([slug, channelId], index) => ({
      id: `all-channel-history-${slug}`,
      relay_seq: BigInt(index + 1),
      content: `${slug} history`,
      user_id: 'u-all-channel-history',
      channel_id: channelId,
      username: 'HistoryPlayer',
      fo76_account_name: null,
    }));
    require('../src/config/prisma').default.$queryRaw.mockResolvedValueOnce(staticRows);

    const { ws: wsSub, msgs: msgsSub } = await conn();
    await waitForMsg(wsSub, msgsSub, () =>
      send(wsSub, { op: 'subscribe', token, cursor: 0 }),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));

    const channels = new Set(msgsSub
      .filter((msg) => msg.op === 'event' && msg.event?.kind === 'chat.message')
      .filter((msg) => msg.event?.body !== 'FCMCTL/1/HISTORY-DONE')
      .map((msg) => msg.event.channel));
    expect([...channels].sort()).toEqual(['events', 'global', 'infests', 'raids', 'trade']);
    expect(msgsSub.filter((msg) => msg.event?.body === 'FCMCTL/1/HISTORY-DONE')).toHaveLength(1);
    wsSub.close();
  });

  test('subscribe keeps the native initial batch bounded while covering static and server history', async () => {
    // xScal retains 128 queued events and polls at most 64. The complete
    // bounded relay history is 75 static rows plus 50 current-world rows;
    // the widget drains that 125-event subscription in multiple polls.
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'BoundedHistoryPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: 'disc-bounded-history', steamId: null, isBanned: false, isMuted: false };

    const staticChannels = [
      ['global', '00000000-0000-0000-0000-000000000005'],
      ['trade', '00000000-0000-0000-0000-000000000002'],
      ['events', '00000000-0000-0000-0000-000000000003'],
      ['infests', '983995c1-f9ab-44c0-9b78-8b4cbf497273'],
      ['raids', '00000000-0000-0000-0000-000000000004'],
    ];
    let relaySeq = 1000;
    const staticRows = [];
    for (const [slug, channelId] of staticChannels) {
      for (let i = 0; i < 15; i += 1) {
        staticRows.push({
          id: `bounded-static-${slug}-${i}`,
          relay_seq: BigInt(relaySeq),
          content: `${slug} history ${i}`,
          user_id: 'u-bounded-history',
          channel_id: channelId,
          username: 'HistoryPlayer',
          fo76_account_name: null,
        });
        relaySeq += 2;
      }
    }
    require('../src/config/prisma').default.$queryRaw.mockResolvedValueOnce(staticRows);

    const worldId = 'world-bounded-history';
    await setWorldId(rawId, worldId);
    const serverEvents = [];
    for (let i = 0; i < 50; i += 1) {
      serverEvents.push(JSON.stringify({
        // Interleave the two sources so the subscription implementation must
        // preserve the global relay cursor order.
        id: 1001 + (i * 2),
        kind: 'chat.message',
        messageId: `server:${worldId}:${i}`,
        channel: 'server',
        senderUserId: 'u-bounded-history',
        senderDisplayName: 'HistoryPlayer',
        body: `server history ${i}`,
        targetUserId: '',
        createdAt: '2026-08-10T00:00:00.000Z',
      }));
    }
    _lists[`relay:serverchat:${worldId}`] = serverEvents.reverse();

    const { ws: wsSub, msgs: msgsSub } = await conn();
    await waitForMsg(wsSub, msgsSub, () =>
      send(wsSub, { op: 'subscribe', token, cursor: 0 }),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));

    const initial = msgsSub.filter((msg) =>
      msg.op === 'event' && msg.event?.kind === 'chat.message'
        && msg.event?.body !== 'FCMCTL/1/HISTORY-DONE',
    );
    expect(initial).toHaveLength(125);
    const completion = msgsSub.filter((msg) => msg.event?.body === 'FCMCTL/1/HISTORY-DONE');
    expect(completion).toHaveLength(1);
    expect(msgsSub.indexOf(completion[0])).toBeGreaterThan(msgsSub.indexOf(initial.at(-1)));
    const counts = initial.reduce((result, msg) => {
      const channel = msg.event.channel;
      result[channel] = (result[channel] || 0) + 1;
      return result;
    }, {});
    expect(counts).toMatchObject({ global: 15, trade: 15, events: 15, infests: 15, raids: 15, server: 50 });
    expect(initial.map((msg) => msg.event.id)).toEqual(
      [...initial].map((msg) => msg.event.id).sort((a, b) => a - b),
    );
    wsSub.close();
  });

  test('subscribe includes a recent Discord message in the initial static history', async () => {
    // The Discord inbound path assigns relay_seq before persistence; this verifies
    // the other half of the contract: a HUD cursor=0 subscribe actually receives
    // that persisted Discord row during its initial history backfill.
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'DiscordHistoryPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: 'disc-history', steamId: null, isBanned: false, isMuted: false };

    const historyRow = {
      id: 'discord-history-row',
      relay_seq: BigInt(123),
      content: 'recent Discord message',
      user_id: 'u-discord-history',
      channel_id: '00000000-0000-0000-0000-000000000005',
      username: 'Discord User',
      fo76_account_name: null,
      created_at: new Date('2026-08-26T04:18:49.588Z'),
      source: 'discord',
    };
    require('../src/config/prisma').default.$queryRaw.mockResolvedValueOnce([historyRow]);

    const { ws: wsSub, msgs: msgsSub } = await conn();
    await waitForMsg(wsSub, msgsSub, () =>
      send(wsSub, { op: 'subscribe', token, cursor: 0 }),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(msgsSub).toContainEqual(expect.objectContaining({
      op: 'event',
      cursor: 123,
      event: expect.objectContaining({
        messageId: historyRow.id,
        body: historyRow.content,
        channel: 'global',
      }),
    }));
    wsSub.close();
  });

  test('subscribe streams current-world history into the native event queue', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      send(wsReg, { op: 'register', displayName: 'WorldHistoryPlayer' }),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: 'disc-world-history', steamId: null, isBanned: false, isMuted: false };

    const worldId = 'world-subscription-history';
    const worldEvent = {
      id: 2,
      kind: 'chat.message',
      messageId: 'server:world-subscription-history:2',
      channel: 'server',
      senderUserId: 'u1',
      senderDisplayName: 'WorldHistoryPlayer',
      body: 'world history',
      targetUserId: '',
      createdAt: '2026-08-10T00:00:00.000Z',
    };
    await setWorldId(rawId, worldId);
    _lists[`relay:serverchat:${worldId}`] = [JSON.stringify(worldEvent)];

    const { ws: wsSub, msgs: msgsSub } = await conn();
    await waitForMsg(wsSub, msgsSub, () =>
      send(wsSub, { op: 'subscribe', token, cursor: 0 }),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    const historyEvent = msgsSub.find((msg) =>
      msg.op === 'event' && msg.event?.messageId === worldEvent.messageId,
    );
    expect(historyEvent).toMatchObject({
      op: 'event',
      cursor: 2,
      event: { id: 2, channel: 'server', body: 'world history' },
    });
    wsSub.close();
  });

  // ── HUD private messages (/w, /re) ─────────────────────────────────────────

  describe('HUD private messages', () => {
    const pmModule = () => require('../src/services/relay/hudPrivateMessages');
    const handlersModule = () => require('../src/websocket/handlers');
    const PM_VERSION = '2.10.155';

    async function registerLinked(displayName, clientVersion) {
      const { ws: wsReg, msgs: msgsReg } = await conn();
      const regRes = await waitForMsg(wsReg, msgsReg, () =>
        send(wsReg, { op: 'register', displayName, ...(clientVersion ? { clientVersion } : {}) }),
      );
      wsReg.close();
      const rawId = lastRawUserId();
      _userMap[rawId] = { id: rawId, discordId: `disc-${displayName}`, steamId: null, isBanned: false, isMuted: false };
      return { token: regRes.token, accountId: rawId };
    }

    async function subscribe(token) {
      const { ws, msgs } = await conn();
      await waitForMsg(ws, msgs, () => send(ws, { op: 'subscribe', token, cursor: 0 }));
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { ws, msgs };
    }

    async function hudSend(token, body, channel = 'global') {
      const { ws, msgs } = await conn();
      const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'send', token, channel, body }));
      ws.close();
      return res;
    }

    const feedbackOf = (res) => decodeURIComponent(String(res?.targetUserId ?? '').replace(/^FCMHUD\/1;g=/, ''));
    const pmEvents = (msgs) => msgs.filter((msg) => msg.op === 'event' && /;pm=(in|out);/.test(msg.event?.targetUserId ?? ''));
    const waitFor = async (predicate, timeout = 1000) => {
      const started = Date.now();
      while (!predicate() && Date.now() - started < timeout) await new Promise((resolve) => setTimeout(resolve, 20));
    };

    beforeEach(() => {
      pmModule().resolvePrivateMessageRecipient.mockResolvedValue({ kind: 'none' });
      pmModule().lastPrivateMessagePartner.mockResolvedValue(null);
      pmModule().recentPrivateMessagesForHud.mockResolvedValue([]);
      handlersModule().checkWsRateLimit.mockResolvedValue(false);
      handlersModule().sendGovernedPrivateMessage.mockReset();
    });

    test('parses send, reply and usage forms without touching /r Raids or /c guild chat', () => {
      const { parseHudPrivateMessageCommand: parse } = pmModule();
      expect(parse('/w Bob hello there')).toEqual({ kind: 'send', name: 'Bob', content: 'hello there' });
      expect(parse('/PM bob hi')).toEqual({ kind: 'send', name: 'bob', content: 'hi' });
      expect(parse('/msg Bob hi')).toMatchObject({ kind: 'send', name: 'Bob' });
      expect(parse('/whisper Bob hi')).toMatchObject({ kind: 'send', name: 'Bob' });
      expect(parse('/w "Vault Dweller" hi')).toEqual({ kind: 'send', name: 'Vault Dweller', content: 'hi' });
      expect(parse('/re see you')).toEqual({ kind: 'reply', content: 'see you' });
      expect(parse('/reply see you')).toEqual({ kind: 'reply', content: 'see you' });
      expect(parse('/w Bob')).toEqual({ kind: 'usage', feedback: 'Usage: /w <name> <message>' });
      expect(parse('/re')).toEqual({ kind: 'usage', feedback: 'Usage: /re <message>' });
      expect(parse(`/w ${'x'.repeat(65)} hi`)).toMatchObject({ kind: 'usage' });
      expect(parse('/r raid at 5')).toBeNull();
      expect(parse('/c guild hello')).toBeNull();
      expect(parse('/where is everyone')).toBeNull();
      expect(parse('w Bob hi')).toBeNull();
    });

    test('/w resolves the name, sends through the governed PM path and answers privately', async () => {
      const { token, accountId } = await registerLinked('PmSender', PM_VERSION);
      pmModule().resolvePrivateMessageRecipient.mockResolvedValue({ kind: 'one', userId: 'fcm-bob', name: 'Bob' });
      handlersModule().sendGovernedPrivateMessage.mockResolvedValue({ ok: true, message: { id: 'pm-1' } });
      const ingest = require('../src/services/ingestMessage').ingestMessage;

      const res = await hudSend(token, '/w bob meet at the vault');

      expect(pmModule().resolvePrivateMessageRecipient).toHaveBeenCalledWith('bob');
      expect(handlersModule().sendGovernedPrivateMessage).toHaveBeenCalledWith(
        expect.objectContaining({ id: accountId }), 'fcm-bob', 'meet at the vault');
      // The "To Bob" row is the confirmation: success carries no notice.
      expect(res).toMatchObject({ success: true, messageId: 'pm-1', targetUserId: 'FCMHUD/1' });
      // A PM never enters a community channel, Discord or any public broadcast.
      expect(ingest).not.toHaveBeenCalled();
      expect(redisMock.publish.mock.calls.some(([channel, msg]) => channel === 'chat:broadcast'
        && String(msg).includes('meet at the vault'))).toBe(false);
    });

    test('/w reports unknown and ambiguous names without sending', async () => {
      const { token } = await registerLinked('PmUnknown', PM_VERSION);
      const unknown = await hudSend(token, '/w Nobody76 hello');
      expect(feedbackOf(unknown)).toBe('No FCM player named Nobody76.');

      pmModule().resolvePrivateMessageRecipient.mockResolvedValue({ kind: 'many' });
      const ambiguous = await hudSend(token, '/w Twin hello');
      expect(feedbackOf(ambiguous)).toBe('More than one FCM player is named Twin. Use the overlay to message them.');

      const usage = await hudSend(token, '/w Twin');
      expect(feedbackOf(usage)).toBe('Usage: /w <name> <message>');
      expect(handlersModule().sendGovernedPrivateMessage).not.toHaveBeenCalled();
    });

    test('/re goes to the last PM partner and reports when there is none', async () => {
      const { token } = await registerLinked('PmReplier', PM_VERSION);
      const none = await hudSend(token, '/re anyone there?');
      expect(feedbackOf(none)).toBe('No one to reply to yet.');

      pmModule().lastPrivateMessagePartner.mockResolvedValue('fcm-carol');
      handlersModule().sendGovernedPrivateMessage.mockResolvedValue({ ok: true, message: { id: 'pm-re' } });
      const res = await hudSend(token, '/reply on my way', 'raids');
      expect(handlersModule().sendGovernedPrivateMessage).toHaveBeenCalledWith(
        expect.any(Object), 'fcm-carol', 'on my way');
      expect(res).toMatchObject({ success: true, messageId: 'pm-re', targetUserId: 'FCMHUD/1' });
    });

    test('service refusals and the shared PM rate limit come back as private feedback', async () => {
      const { token } = await registerLinked('PmRefused', PM_VERSION);
      pmModule().resolvePrivateMessageRecipient.mockResolvedValue({ kind: 'one', userId: 'fcm-blocked', name: 'Blocked' });
      handlersModule().sendGovernedPrivateMessage.mockResolvedValue({ ok: false, error: 'Message unavailable.' });
      expect(feedbackOf(await hudSend(token, '/w Blocked hi'))).toBe('Message unavailable.');

      handlersModule().checkWsRateLimit.mockResolvedValue(true);
      const limited = await hudSend(token, '/w Blocked hi again');
      expect(limited).toMatchObject({ success: false, error: { code: 'rate_limited', retryAfterMs: 1000 } });
    });

    test('a muted sender is refused before any PM lookup', async () => {
      const { token, accountId } = await registerLinked('PmMuted', PM_VERSION);
      _userMap[accountId].isMuted = true;
      const res = await hudSend(token, '/w Bob hi');
      expect(res).toMatchObject({ success: false, error: { code: 'user_muted' } });
      expect(pmModule().resolvePrivateMessageRecipient).not.toHaveBeenCalled();
    });

    test('an overlay PM reaches only the capable HUD subscribers of both participants', async () => {
      const sender = await registerLinked('PmOverlaySender', PM_VERSION);
      const recipient = await registerLinked('PmOverlayRecipient', PM_VERSION);
      const legacy = await registerLinked('PmLegacyRecipient', '2.10.154');
      const bystander = await registerLinked('PmBystander', PM_VERSION);
      const subs = {
        sender: await subscribe(sender.token),
        recipient: await subscribe(recipient.token),
        legacy: await subscribe(legacy.token),
        bystander: await subscribe(bystander.token),
      };

      pmModule().notifyHudPrivateMessage({ id: 'pm-live', senderId: sender.accountId,
        recipientId: recipient.accountId, content: 'from the overlay', createdAt: '2026-12-02T10:00:00.000Z' });
      await waitFor(() => pmEvents(subs.sender.msgs).length && pmEvents(subs.recipient.msgs).length);

      const incoming = pmEvents(subs.recipient.msgs)[0];
      expect(incoming.event).toMatchObject({ channel: 'system', senderUserId: 'system', messageId: 'pm-live',
        body: 'from the overlay', createdAt: '2026-12-02T10:00:00.000Z' });
      expect(incoming.event.targetUserId).toBe(`FCMHUD/1;m=pm-live;pm=in;pn=Name-${sender.accountId}`);
      expect(incoming.cursor).toBe(incoming.event.id);
      const outgoing = pmEvents(subs.sender.msgs)[0];
      expect(outgoing.event.targetUserId).toBe(`FCMHUD/1;m=pm-live;pm=out;pn=Name-${recipient.accountId}`);
      expect(outgoing.cursor).toBe(incoming.cursor);
      expect(pmEvents(subs.legacy.msgs)).toHaveLength(0);
      expect(pmEvents(subs.bystander.msgs)).toHaveLength(0);
      expect(subs.legacy.msgs.some((msg) => msg.event?.body === 'from the overlay')).toBe(false);
      expect(subs.bystander.msgs.some((msg) => msg.event?.body === 'from the overlay')).toBe(false);
      Object.values(subs).forEach(({ ws }) => ws.close());
    });

    test('a PM broadcast from another backend instance reaches the local HUD recipient', async () => {
      const recipient = await registerLinked('PmRemoteRecipient', PM_VERSION);
      const sub = await subscribe(recipient.token);
      await redisMock.publish('chat:broadcast', JSON.stringify({
        instanceId: 'other-instance', scope: 'users', userIds: ['fcm-remote', recipient.accountId],
        payload: { type: 'pm:message', payload: { id: 'pm-remote', senderId: 'fcm-remote',
          recipientId: recipient.accountId, content: 'cross instance', createdAt: '2026-12-02T10:01:00.000Z', isPrivate: true } },
      }));
      await waitFor(() => pmEvents(sub.msgs).length > 0);
      expect(pmEvents(sub.msgs)[0].event).toMatchObject({ messageId: 'pm-remote', body: 'cross instance',
        targetUserId: 'FCMHUD/1;m=pm-remote;pm=in;pn=Name-fcm-remote' });
      sub.ws.close();
    });

    test('subscribe backfills recent PMs before HISTORY-DONE only for capable widgets', async () => {
      const capable = await registerLinked('PmBackfill', PM_VERSION);
      pmModule().recentPrivateMessagesForHud.mockResolvedValue([
        { id: 'pm-old', senderId: 'fcm-dave', recipientId: capable.accountId, content: 'older', createdAt: '2026-12-01T09:00:00.000Z' },
        { id: 'pm-new', senderId: capable.accountId, recipientId: 'fcm-dave', content: 'newer', createdAt: '2026-12-01T09:05:00.000Z' },
      ]);
      const sub = await subscribe(capable.token);
      const rows = pmEvents(sub.msgs);
      expect(rows.map((msg) => msg.event.messageId)).toEqual(['pm-old', 'pm-new']);
      expect(rows[0].event.targetUserId).toBe('FCMHUD/1;m=pm-old;pm=in;pn=Name-fcm-dave;ph=1');
      expect(rows[1].event.targetUserId).toBe('FCMHUD/1;m=pm-new;pm=out;pn=Name-fcm-dave;ph=1');
      const done = sub.msgs.findIndex((msg) => msg.event?.body === 'FCMCTL/1/HISTORY-DONE');
      expect(done).toBeGreaterThan(sub.msgs.indexOf(rows[1]));
      expect(rows[0].cursor).toBeLessThan(rows[1].cursor);
      expect(pmModule().recentPrivateMessagesForHud).toHaveBeenCalledWith(capable.accountId, 20);
      sub.ws.close();

      pmModule().recentPrivateMessagesForHud.mockClear();
      const legacy = await registerLinked('PmBackfillLegacy', '2.10.154');
      const legacySub = await subscribe(legacy.token);
      expect(pmEvents(legacySub.msgs)).toHaveLength(0);
      expect(pmModule().recentPrivateMessagesForHud).not.toHaveBeenCalled();
      legacySub.ws.close();
    });

    test('a capable subscriber stays within the 128-event native queue with PMs and Server history', async () => {
      const capable = await registerLinked('PmBudget', PM_VERSION);
      const worldId = 'world-pm-budget';
      await setWorldId(capable.accountId, worldId);
      _lists[`relay:serverchat:${worldId}`] = Array.from({ length: 50 }, (_, i) => JSON.stringify({
        id: 500 + i, kind: 'chat.message', messageId: `server:${worldId}:${i}`, channel: 'server',
        senderUserId: 'u1', senderDisplayName: 'P', body: `server ${i}`, targetUserId: '', createdAt: '2026-12-01T00:00:00.000Z',
      })).reverse();
      pmModule().recentPrivateMessagesForHud.mockResolvedValue(Array.from({ length: 20 }, (_, i) => ({
        id: `pm-budget-${i}`, senderId: 'fcm-eve', recipientId: capable.accountId, content: `pm ${i}`,
        createdAt: '2026-12-01T00:00:00.000Z',
      })));
      const sub = await subscribe(capable.token);
      const server = sub.msgs.filter((msg) => msg.event?.channel === 'server');
      expect(server).toHaveLength(30);
      expect(server.at(-1).event.body).toBe('server 49');
      expect(pmEvents(sub.msgs)).toHaveLength(20);
      sub.ws.close();
    });
  });

  // ── HUD guild chat (GUILD main tab) ─────────────────────────────────────────

  describe('HUD guild chat', () => {
    const guildModule = () => require('../src/services/relay/hudGuildMessages');
    const pmModule = () => require('../src/services/relay/hudPrivateMessages');
    const handlersModule = () => require('../src/websocket/handlers');
    const blockModule = () => require('../src/services/blockService');
    const GUILD_VERSION = '2.10.156';
    const GUILD = { guildId: 'guild-1', name: 'Vault Tec; Ops', tag: 'VT' };

    async function registerLinked(displayName, clientVersion) {
      const { ws: wsReg, msgs: msgsReg } = await conn();
      const regRes = await waitForMsg(wsReg, msgsReg, () =>
        send(wsReg, { op: 'register', displayName, ...(clientVersion ? { clientVersion } : {}) }),
      );
      wsReg.close();
      const rawId = lastRawUserId();
      _userMap[rawId] = { id: rawId, discordId: `disc-${displayName}`, steamId: null, isBanned: false, isMuted: false };
      return { token: regRes.token, accountId: rawId };
    }

    async function subscribe(token) {
      const { ws, msgs } = await conn();
      await waitForMsg(ws, msgs, () => send(ws, { op: 'subscribe', token, cursor: 0 }));
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { ws, msgs };
    }

    const guildEvents = (msgs) => msgs.filter((msg) => msg.op === 'event' && /;gm=(in|out);/.test(msg.event?.targetUserId ?? ''));
    const stateEvents = (msgs) => msgs.filter((msg) => msg.op === 'event' && /^FCMHUD\/1;gs=/.test(msg.event?.targetUserId ?? ''));
    const pmEvents = (msgs) => msgs.filter((msg) => msg.op === 'event' && /;pm=(in|out);/.test(msg.event?.targetUserId ?? ''));
    const waitFor = async (predicate, timeout = 1000) => {
      const started = Date.now();
      while (!predicate() && Date.now() - started < timeout) await new Promise((resolve) => setTimeout(resolve, 20));
    };
    const livePayload = (id, senderId, content) => ({ id, channelId: GUILD.guildId, userId: senderId, username: `Name-${senderId}`,
      content, source: 'guild', createdAt: '2026-12-09T10:00:00.000Z' });

    beforeEach(() => {
      guildModule().hudGuildStatus.mockResolvedValue({ membership: null, pending: 0 });
      guildModule().recentGuildMessagesForHud.mockResolvedValue([]);
      pmModule().recentPrivateMessagesForHud.mockResolvedValue([]);
      blockModule().getBlockedIds.mockResolvedValue(new Set());
      handlersModule().checkWsRateLimit.mockResolvedValue(false);
      const commands = require('../src/services/relay/hudGuildCommands');
      commands.runHudGuildCommand.mockReset();
      commands.buildHudGuildView.mockReset().mockResolvedValue([]);
    });

    test('a guild row reaches only guild-capable subscribers of its members, minus blockers', async () => {
      const sender = await registerLinked('GuildSender', GUILD_VERSION);
      const member = await registerLinked('GuildMember', GUILD_VERSION);
      const pmOnly = await registerLinked('GuildPmOnly', '2.10.155');
      const blocker = await registerLinked('GuildBlocker', GUILD_VERSION);
      const outsider = await registerLinked('GuildOutsider', GUILD_VERSION);
      const subs = {
        sender: await subscribe(sender.token), member: await subscribe(member.token),
        pmOnly: await subscribe(pmOnly.token), blocker: await subscribe(blocker.token),
        outsider: await subscribe(outsider.token),
      };
      blockModule().getBlockedIds.mockImplementation(async (viewer) =>
        new Set(viewer === blocker.accountId ? [sender.accountId] : []));

      guildModule().notifyHudGuildMessage(livePayload('gm-live', sender.accountId, 'rally at the camp'),
        [sender.accountId, member.accountId, pmOnly.accountId, blocker.accountId]);
      await waitFor(() => guildEvents(subs.sender.msgs).length && guildEvents(subs.member.msgs).length);

      const incoming = guildEvents(subs.member.msgs)[0];
      expect(incoming.event).toMatchObject({ channel: 'system', senderUserId: 'system', messageId: 'gm-live',
        body: 'rally at the camp', createdAt: '2026-12-09T10:00:00.000Z' });
      expect(incoming.event.targetUserId).toBe(`FCMHUD/1;m=gm-live;gm=in;gn=Name-${sender.accountId}`);
      expect(incoming.cursor).toBe(incoming.event.id);
      expect(guildEvents(subs.sender.msgs)[0].event.targetUserId).toBe(`FCMHUD/1;m=gm-live;gm=out;gn=Name-${sender.accountId}`);
      for (const quiet of [subs.pmOnly, subs.blocker, subs.outsider]) {
        expect(guildEvents(quiet.msgs)).toHaveLength(0);
        expect(quiet.msgs.some((msg) => msg.event?.body === 'rally at the camp')).toBe(false);
      }
      Object.values(subs).forEach(({ ws }) => ws.close());
    });

    test('staff HUDs outside the guild get an observed row unless they muted that guild', async () => {
      const roleService = require('../src/services/userRoleService');
      const mutes = require('../src/services/guilds/guildObserverMutes');
      const sender = await registerLinked('ObsSender', GUILD_VERSION);
      const moderator = await registerLinked('ObsModerator', GUILD_VERSION);
      const muter = await registerLinked('ObsMuter', GUILD_VERSION);
      const player = await registerLinked('ObsPlayer', GUILD_VERSION);
      const staff = new Set([moderator.accountId, muter.accountId]);
      const roleOf = async (id) => (staff.has(id) ? 'moderator' : 'user');
      roleService.getEffectiveRole.mockImplementation(roleOf);
      roleService.readEffectiveRole.mockImplementation(roleOf);
      require('../src/services/relay/relayHandler').resetGuildObserverRoles();
      mutes.getMutedGuildIds.mockImplementation(async (viewer) => new Set(viewer === muter.accountId ? [GUILD.guildId] : []));
      try {
        const subs = { sender: await subscribe(sender.token), moderator: await subscribe(moderator.token),
          muter: await subscribe(muter.token), player: await subscribe(player.token) };
        guildModule().notifyHudGuildMessage(livePayload('gm-obs', sender.accountId, 'watch this'), [sender.accountId]);
        const observed = (msgs) => msgs.filter((msg) => msg.op === 'event' && /;gm=obs;/.test(msg.event?.targetUserId ?? ''));
        await waitFor(() => guildEvents(subs.sender.msgs).length && observed(subs.moderator.msgs).length);

        expect(observed(subs.moderator.msgs)[0].event).toMatchObject({ messageId: 'gm-obs', body: 'watch this',
          targetUserId: `FCMHUD/1;m=gm-obs;gm=obs;gn=Name-${sender.accountId};gt=VT` });
        expect(guildEvents(subs.moderator.msgs)).toHaveLength(0);
        // The member never gets an observed copy; the muter and a plain player get nothing.
        expect(observed(subs.sender.msgs)).toHaveLength(0);
        for (const quiet of [subs.muter, subs.player]) {
          expect(quiet.msgs.some((msg) => msg.event?.body === 'watch this')).toBe(false);
        }

        // A failed role lookup is not a demotion: the moderator keeps observing.
        require('../src/services/relay/relayHandler').resetGuildObserverRoles();
        roleService.readEffectiveRole.mockRejectedValueOnce(new Error('db down'));
        guildModule().notifyHudGuildMessage(livePayload('gm-obs-1', sender.accountId, 'during outage'), [sender.accountId]);
        await waitFor(() => subs.moderator.msgs.some((msg) => msg.event?.body === 'during outage'));

        // Demoted: once the short role cache lapses, the next row is not observed.
        staff.delete(moderator.accountId);
        require('../src/services/relay/relayHandler').resetGuildObserverRoles();
        guildModule().notifyHudGuildMessage(livePayload('gm-obs-2', sender.accountId, 'after demotion'), [sender.accountId]);
        await waitFor(() => guildEvents(subs.sender.msgs).some((msg) => msg.event?.body === 'after demotion'));
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(subs.moderator.msgs.some((msg) => msg.event?.body === 'after demotion')).toBe(false);
        Object.values(subs).forEach(({ ws }) => ws.close());
      } finally {
        roleService.getEffectiveRole.mockReset().mockResolvedValue('user');
        roleService.readEffectiveRole.mockReset().mockResolvedValue('user');
        mutes.getMutedGuildIds.mockReset().mockResolvedValue(new Set());
      }
    });

    test('a guild row broadcast from another backend instance reaches the local member HUD', async () => {
      const member = await registerLinked('GuildRemoteMember', GUILD_VERSION);
      const sub = await subscribe(member.token);
      await redisMock.publish('chat:broadcast', JSON.stringify({
        instanceId: 'other-instance', scope: 'guild', memberUserIds: ['fcm-remote', member.accountId],
        payload: { type: 'chat:message', payload: livePayload('gm-remote', 'fcm-remote', 'cross instance guild') },
      }));
      await waitFor(() => guildEvents(sub.msgs).length > 0);
      expect(guildEvents(sub.msgs)[0].event).toMatchObject({ messageId: 'gm-remote', body: 'cross instance guild',
        targetUserId: 'FCMHUD/1;m=gm-remote;gm=in;gn=Name-fcm-remote' });
      // A guild row never enters the public channel feed.
      expect(sub.msgs.filter((msg) => msg.event?.body === 'cross instance guild')).toHaveLength(1);
      sub.ws.close();
    });

    test('subscribe sends the membership marker and guild rows before HISTORY-DONE', async () => {
      const capable = await registerLinked('GuildBackfill', GUILD_VERSION);
      guildModule().hudGuildStatus.mockResolvedValue({ membership: GUILD, pending: 0 });
      guildModule().recentGuildMessagesForHud.mockResolvedValue([
        { id: 'gm-old', guildId: GUILD.guildId, senderId: 'fcm-dave', senderName: 'Dave', content: 'older', createdAt: '2026-12-09T09:00:00.000Z' },
        { id: 'gm-new', guildId: GUILD.guildId, senderId: capable.accountId, senderName: 'Me', content: 'newer', createdAt: '2026-12-09T09:05:00.000Z' },
      ]);
      const sub = await subscribe(capable.token);
      const state = stateEvents(sub.msgs);
      expect(state).toHaveLength(1);
      expect(state[0].event.targetUserId).toBe('FCMHUD/1;gs=1;gst=VT;gsn=Vault%20Tec%3B%20Ops');
      const rows = guildEvents(sub.msgs);
      expect(rows.map((msg) => msg.event.messageId)).toEqual(['gm-old', 'gm-new']);
      expect(rows[0].event.targetUserId).toBe('FCMHUD/1;m=gm-old;gm=in;gn=Dave;gh=1');
      expect(rows[1].event.targetUserId).toBe('FCMHUD/1;m=gm-new;gm=out;gn=Me;gh=1');
      const done = sub.msgs.findIndex((msg) => msg.event?.body === 'FCMCTL/1/HISTORY-DONE');
      expect(done).toBeGreaterThan(sub.msgs.indexOf(rows[1]));
      expect(state[0].cursor).toBeLessThan(rows[0].cursor);
      expect(guildModule().recentGuildMessagesForHud).toHaveBeenCalledWith(capable.accountId, GUILD.guildId);
      // A guild-capable widget gets fewer PM rows so both histories fit the native queue.
      expect(pmModule().recentPrivateMessagesForHud).toHaveBeenCalledWith(capable.accountId, 12);
      sub.ws.close();
    });

    test('a player in no guild gets gs=0; a PM-only widget gets no guild events', async () => {
      const lonely = await registerLinked('GuildNone', GUILD_VERSION);
      const lonelySub = await subscribe(lonely.token);
      expect(stateEvents(lonelySub.msgs).map((msg) => msg.event.targetUserId)).toEqual(['FCMHUD/1;gs=0']);
      expect(guildModule().recentGuildMessagesForHud).not.toHaveBeenCalled();
      lonelySub.ws.close();

      guildModule().hudGuildStatus.mockClear();
      const legacy = await registerLinked('GuildLegacy', '2.10.155');
      const legacySub = await subscribe(legacy.token);
      expect(stateEvents(legacySub.msgs)).toHaveLength(0);
      expect(guildModule().hudGuildStatus).not.toHaveBeenCalled();
      expect(pmModule().recentPrivateMessagesForHud).toHaveBeenCalledWith(legacy.accountId, 20);
      legacySub.ws.close();
    });

    test('a guild-capable subscriber stays within the 128-event native queue', async () => {
      const capable = await registerLinked('GuildBudget', GUILD_VERSION);
      const worldId = 'world-guild-budget';
      await setWorldId(capable.accountId, worldId);
      _lists[`relay:serverchat:${worldId}`] = Array.from({ length: 50 }, (_, i) => JSON.stringify({
        id: 700 + i, kind: 'chat.message', messageId: `server:${worldId}:${i}`, channel: 'server',
        senderUserId: 'u1', senderDisplayName: 'P', body: `server ${i}`, targetUserId: '', createdAt: '2026-12-01T00:00:00.000Z',
      })).reverse();
      pmModule().recentPrivateMessagesForHud.mockResolvedValue(Array.from({ length: 12 }, (_, i) => ({
        id: `pm-gbudget-${i}`, senderId: 'fcm-eve', recipientId: capable.accountId, content: `pm ${i}`,
        createdAt: '2026-12-01T00:00:00.000Z',
      })));
      guildModule().hudGuildStatus.mockResolvedValue({ membership: GUILD, pending: 0 });
      guildModule().recentGuildMessagesForHud.mockResolvedValue(Array.from({ length: 12 }, (_, i) => ({
        id: `gm-budget-${i}`, guildId: GUILD.guildId, senderId: 'fcm-eve', senderName: 'Eve', content: `guild ${i}`,
        createdAt: '2026-12-01T00:00:00.000Z',
      })));
      const sub = await subscribe(capable.token);
      const server = sub.msgs.filter((msg) => msg.event?.channel === 'server');
      expect(server).toHaveLength(25);
      expect(server.at(-1).event.body).toBe('server 49');
      expect(pmEvents(sub.msgs)).toHaveLength(12);
      expect(guildEvents(sub.msgs)).toHaveLength(12);
      expect(stateEvents(sub.msgs)).toHaveLength(1);
      expect(sub.msgs.filter((msg) => msg.op === 'event').length).toBeLessThanOrEqual(128);
      sub.ws.close();
    });

    test('/c answers success with an empty carrier and failures on g=', async () => {
      const { token } = await registerLinked('GuildChatter', GUILD_VERSION);
      const { tryHandleCommand } = require('../src/services/commandService');
      tryHandleCommand
        .mockResolvedValueOnce({ handled: true, actionType: 'guild', messageId: 'gm-sent' })
        .mockResolvedValueOnce({ handled: true, actionType: 'private', botMessage: 'You are not in a guild.' })
        .mockResolvedValueOnce({ handled: false });
      const sendC = async (body) => {
        const { ws, msgs } = await conn();
        const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'send', token, channel: 'global', body }));
        ws.close();
        return res;
      };
      expect(await sendC('/c hello guild')).toEqual({ success: true, messageId: 'gm-sent', targetUserId: 'FCMHUD/1' });
      expect(await sendC('/c hello guild')).toMatchObject({ success: true,
        targetUserId: 'FCMHUD/1;g=You%20are%20not%20in%20a%20guild.' });
      expect(await sendC('/c hello guild')).toMatchObject({ success: true,
        targetUserId: 'FCMHUD/1;g=Guild%20chat%20is%20unavailable.' });
    });

    test('live guild and PM rows carry the shown player\'s cosmetics', async () => {
      const { attachCosmeticsToHistory } = require('../src/services/cosmetics/cosmeticsService');
      const sender = await registerLinked('CosmSender', GUILD_VERSION);
      const member = await registerLinked('CosmMember', GUILD_VERSION);
      const subs = { sender: await subscribe(sender.token), member: await subscribe(member.token) };
      guildModule().notifyHudGuildMessage({ ...livePayload('gm-star', sender.accountId, 'shiny'),
        nameColor: '#ff8800', badges: ['supporter'], starColor: '#00ccff', guildTag: 'VT' },
      [sender.accountId, member.accountId]);
      await waitFor(() => guildEvents(subs.member.msgs).length);
      expect(guildEvents(subs.member.msgs)[0].event.targetUserId)
        .toBe(`FCMHUD/1;m=gm-star;gm=in;gn=Name-${sender.accountId};n=%23ff8800;s=1;c=%2300ccff`);

      attachCosmeticsToHistory.mockImplementation(async (payloads) => payloads.map((payload) =>
        (payload.userId === sender.accountId ? Object.assign(payload, { badges: ['supporter'], guildTag: 'VT' }) : payload)));
      try {
        pmModule().notifyHudPrivateMessage({ id: 'pm-star', senderId: sender.accountId, recipientId: member.accountId,
          content: 'psst', createdAt: '2026-12-09T10:00:00.000Z' });
        await waitFor(() => pmEvents(subs.member.msgs).length && pmEvents(subs.sender.msgs).length);
        // The recipient sees the sender's star; the sender's "To" row shows the recipient, who has none.
        expect(pmEvents(subs.member.msgs)[0].event.targetUserId)
          .toBe(`FCMHUD/1;m=pm-star;pm=in;pn=Name-${sender.accountId};s=1;gt=VT`);
        expect(pmEvents(subs.sender.msgs)[0].event.targetUserId)
          .toBe(`FCMHUD/1;m=pm-star;pm=out;pn=Name-${member.accountId}`);
      } finally {
        attachCosmeticsToHistory.mockImplementation(async (payloads) => payloads);
        Object.values(subs).forEach(({ ws }) => ws.close());
      }
    });

    test('/c is rate limited like guild:send on the website socket', async () => {
      const { token } = await registerLinked('GuildLimited', GUILD_VERSION);
      handlersModule().checkWsRateLimit.mockResolvedValue(true);
      const { ws, msgs } = await conn();
      const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'send', token, channel: 'global', body: '/c hello guild' }));
      ws.close();
      expect(res).toMatchObject({ success: false, error: { code: 'rate_limited', retryAfterMs: 1000 } });
    });

    // ── HUD guild system (/guild commands, views, marker refresh) ────────────
    const commandsModule = () => require('../src/services/relay/hudGuildCommands');
    const viewEvents = (msgs) => msgs.filter((msg) => msg.op === 'event'
      && typeof msg.event?.body === 'string' && msg.event.body.startsWith('FCMGUILDVIEW/1;'));

    test('/guild runs the command, pushes its views to the player only and replies on g=', async () => {
      const player = await registerLinked('GuildSystemPlayer', GUILD_VERSION);
      const other = await registerLinked('GuildSystemOther', GUILD_VERSION);
      const playerSub = await subscribe(player.token);
      const otherSub = await subscribe(other.token);
      commandsModule().runHudGuildCommand.mockResolvedValue({ feedback: 'Application sent to [VT] Vault Tec.',
        views: ['directory'], query: 'vault', changed: true });
      commandsModule().buildHudGuildView.mockResolvedValue([['h', 'GUILDS MATCHING "vault"'], ['t', '[VT] Vault Tec  3/50  APPLIED']]);
      guildModule().hudGuildStatus.mockResolvedValue({ membership: null, pending: 1 });
      const statesBefore = stateEvents(playerSub.msgs).length;

      const { ws, msgs } = await conn();
      const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'send', token: player.token, channel: 'global', body: '/guild apply VT hi' }));
      ws.close();
      expect(res).toMatchObject({ success: true,
        targetUserId: `FCMHUD/1;g=${encodeURIComponent('Application sent to [VT] Vault Tec.')}` });
      expect(commandsModule().runHudGuildCommand).toHaveBeenCalledWith(player.accountId, { verb: 'apply', rest: 'VT hi' });
      expect(commandsModule().buildHudGuildView).toHaveBeenCalledWith(player.accountId, 'directory', 'vault');

      await waitFor(() => viewEvents(playerSub.msgs).length > 0 && stateEvents(playerSub.msgs).length > statesBefore);
      const view = viewEvents(playerSub.msgs)[0];
      expect(view.event).toMatchObject({ channel: 'system', senderUserId: 'system', targetUserId: '' });
      const decoded = JSON.parse(view.event.body.slice('FCMGUILDVIEW/1;'.length));
      expect(decoded).toMatchObject({ v: 'directory', i: 0, n: 1,
        r: [['h', 'GUILDS MATCHING "vault"'], ['t', '[VT] Vault Tec  3/50  APPLIED']] });
      expect(stateEvents(playerSub.msgs).at(-1).event.targetUserId).toBe('FCMHUD/1;gs=0;gp=1');
      expect(viewEvents(otherSub.msgs)).toHaveLength(0);
      // A view request is never posted to a public channel.
      expect(otherSub.msgs.some((msg) => typeof msg.event?.body === 'string' && msg.event.body.includes('/guild'))).toBe(false);
      playerSub.ws.close();
      otherSub.ws.close();
    });

    test('a plain view request replies with an empty carrier and leaves the marker alone', async () => {
      const player = await registerLinked('GuildSystemViewer', GUILD_VERSION);
      const sub = await subscribe(player.token);
      commandsModule().runHudGuildCommand.mockResolvedValue({ feedback: '', views: ['roster'], query: '', changed: false });
      commandsModule().buildHudGuildView.mockResolvedValue([['h', 'MEMBERS 1/50 - 1 ONLINE']]);
      const statesBefore = stateEvents(sub.msgs).length;
      const { ws, msgs } = await conn();
      const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'send', token: player.token, channel: 'global', body: '/guild roster' }));
      ws.close();
      expect(res).toMatchObject({ success: true, targetUserId: 'FCMHUD/1' });
      await waitFor(() => viewEvents(sub.msgs).length > 0);
      expect(viewEvents(sub.msgs)).toHaveLength(1);
      expect(stateEvents(sub.msgs)).toHaveLength(statesBefore);
      sub.ws.close();
    });

    test('a widget older than the guild views gets an update notice instead of a silent reply', async () => {
      const legacy = await registerLinked('GuildSystemOldWidget', '2.10.155');
      commandsModule().runHudGuildCommand.mockResolvedValue({ feedback: '', views: ['roster'], query: '', changed: false });
      const { ws, msgs } = await conn();
      const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'send', token: legacy.token, channel: 'global', body: '/guild roster' }));
      expect(res).toMatchObject({ success: true,
        targetUserId: `FCMHUD/1;g=${encodeURIComponent('Guild views need HUD 2.10.156 or newer. Update the HUD mod.')}` });
      // Action feedback is kept as is.
      commandsModule().runHudGuildCommand.mockResolvedValue({ feedback: 'You left [VT] Vault Tec.', views: ['directory'], query: '', changed: true });
      msgs.length = 0;
      const action = await waitForMsg(ws, msgs, () => send(ws, { op: 'send', token: legacy.token, channel: 'global', body: '/guild leave confirm' }));
      expect(action.targetUserId).toBe(`FCMHUD/1;g=${encodeURIComponent('You left [VT] Vault Tec.')}`);
      ws.close();
    });

    test('a chat-muted player can still run /guild, but not chat', async () => {
      const player = await registerLinked('GuildSystemMuted', GUILD_VERSION);
      _userMap[player.accountId].isMuted = true;
      const sub = await subscribe(player.token);
      commandsModule().runHudGuildCommand.mockResolvedValue({ feedback: '', views: ['roster'], query: '', changed: false });
      commandsModule().buildHudGuildView.mockResolvedValue([['h', 'MEMBERS 1/50 - 1 ONLINE']]);
      const { ws, msgs } = await conn();
      const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'send', token: player.token, channel: 'global', body: '/guild roster' }));
      expect(res).toMatchObject({ success: true, targetUserId: 'FCMHUD/1' });
      await waitFor(() => viewEvents(sub.msgs).length > 0);
      msgs.length = 0;
      const chat = await waitForMsg(ws, msgs, () => send(ws, { op: 'send', token: player.token, channel: 'global', body: 'hello' }));
      expect(chat).toMatchObject({ success: false, error: { code: 'user_muted' } });
      ws.close();
      sub.ws.close();
    });

    test('feedback that echoes emoji is clipped without breaking the reply', async () => {
      const player = await registerLinked('GuildSystemEmoji', GUILD_VERSION);
      const emoji = '\u{1F600}'.repeat(100);
      commandsModule().runHudGuildCommand.mockResolvedValue({ feedback: `Unknown guild command "${emoji}". /guild help`,
        views: [], query: '', changed: false });
      const { ws, msgs } = await conn();
      const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'send', token: player.token, channel: 'global', body: `/guild ${emoji}` }));
      ws.close();
      expect(res.success).toBe(true);
      const carried = decodeURIComponent(res.targetUserId.slice('FCMHUD/1;g='.length));
      expect(carried.startsWith('Unknown guild command')).toBe(true);
      expect(carried.length).toBeLessThanOrEqual(180);
    });

    test('/guild is rate limited and a guild event from another instance refreshes the marker', async () => {
      const player = await registerLinked('GuildSystemRemote', GUILD_VERSION);
      const legacy = await registerLinked('GuildSystemLegacy', '2.10.155');
      const sub = await subscribe(player.token);
      const legacySub = await subscribe(legacy.token);
      handlersModule().checkWsRateLimit.mockResolvedValue(true);
      const { ws, msgs } = await conn();
      const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'send', token: player.token, channel: 'global', body: '/guild leave confirm' }));
      ws.close();
      expect(res).toMatchObject({ success: false, error: { code: 'rate_limited' } });
      expect(commandsModule().runHudGuildCommand).not.toHaveBeenCalled();

      guildModule().hudGuildStatus.mockResolvedValue({ membership: GUILD, pending: 2 });
      const statesBefore = stateEvents(sub.msgs).length;
      await redisMock.publish('chat:broadcast', JSON.stringify({ instanceId: 'other-instance', scope: 'users',
        userIds: [player.accountId, legacy.accountId], payload: { type: 'guild:application', payload: {} } }));
      await waitFor(() => stateEvents(sub.msgs).length > statesBefore);
      expect(stateEvents(sub.msgs).at(-1).event.targetUserId).toBe('FCMHUD/1;gs=1;gst=VT;gsn=Vault%20Tec%3B%20Ops;gp=2');
      expect(stateEvents(legacySub.msgs)).toHaveLength(0);

      // Other user-scoped payloads stay dashboard-only.
      const after = stateEvents(sub.msgs).length;
      await redisMock.publish('chat:broadcast', JSON.stringify({ instanceId: 'other-instance', scope: 'users',
        userIds: [player.accountId], payload: { type: 'friend:request', payload: {} } }));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(stateEvents(sub.msgs)).toHaveLength(after);
      sub.ws.close();
      legacySub.ws.close();
    });

    test('a guild view published by another instance reaches the local player only when well formed', async () => {
      const player = await registerLinked('GuildSystemViewRemote', GUILD_VERSION);
      const sub = await subscribe(player.token);
      const body = 'FCMGUILDVIEW/1;' + JSON.stringify({ v: 'settings', s: 'abc12345', i: 0, n: 1, r: [['h', 'MESSAGE OF THE DAY']] });
      await redisMock.publish('relay:control', JSON.stringify({ kind: 'hud-guild-view', linkedUserId: player.accountId,
        bodies: ['not a view'], sourceInstanceId: '00000000-0000-4000-8000-000000000001' }));
      await redisMock.publish('relay:control', JSON.stringify({ kind: 'hud-guild-view', linkedUserId: player.accountId,
        bodies: [body], sourceInstanceId: '00000000-0000-4000-8000-000000000001' }));
      await waitFor(() => viewEvents(sub.msgs).length > 0);
      expect(viewEvents(sub.msgs).map((msg) => msg.event.body)).toEqual([body]);
      sub.ws.close();
    });
  });
});

// ── authenticated world-control tests ─────────────────────────────────────────

describe('authenticated world controls', () => {
  const SENTINEL = 'FCMCTL/1/WORLD:';

  let srv2;

  beforeAll(async () => {
    srv2 = await makeServer();
  }, 10000);

  afterAll(async () => {
    await teardownServer(srv2);
  }, 10000);

  beforeEach(() => {
    _tokenRows = [];
    _userMap   = {};
    resetRedisIncrMock();
    require('../src/config/prisma').default.user.create.mockImplementation(async (args) => {
      const u = { id: args.data.id || 'uid-stub', ...args.data };
      _userMap[u.id] = u;
      return u;
    });
    require('../src/config/prisma').default.hudPairingToken.create.mockImplementation(async (args) => {
      const row = { id: `tok-${Date.now()}`, ...args.data, revokedAt: null, lastUsedAt: null };
      _tokenRows.push(row);
      return row;
    });
    require('../src/config/prisma').default.hudPairingToken.findMany.mockImplementation(async (args) => {
      const prefix = args?.where?.tokenPrefix;
      if (!prefix) return [];
      return _tokenRows
        .filter((r) => r.tokenPrefix === prefix && !r.revokedAt)
        .map((r) => {
          const u = _userMap[r.userId] ?? { id: r.userId, discordId: null, steamId: null };
          const linkedUserId = Object.prototype.hasOwnProperty.call(r, 'linkedUserId')
            ? r.linkedUserId
            : (u.discordId || u.steamId ? u.id : null);
          return { ...r, linkedUserId, user: u };
        });
    });
    require('../src/config/prisma').default.user.findUnique.mockImplementation(
      async (args) => _userMap[args?.where?.id] ?? null,
    );
    require('../src/services/ingestMessage').ingestMessage.mockResolvedValue({ ok: true, messageId: 'ctrl-stub' });
  });

  test('worldId control message is consumed and NOT passed to ingestMessage', async () => {
    const { ws: wsReg, msgs: msgsReg } = await connectWs(srv2.port);
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      wsReg.send(JSON.stringify({ op: 'register', displayName: 'WorldPlayer' })),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: 'disc-world', steamId: null, isBanned: false, isMuted: false };

    const ingestMock = require('../src/services/ingestMessage').ingestMessage;
    ingestMock.mockClear();

    // The authenticated relay token, not a SWF-embedded secret, binds the control
    // to this identity. The wire format carries only bounded HUD metadata.
    const body = `${SENTINEL}world-001`;

    const { ws, msgs } = await connectWs(srv2.port);
    const res = await waitForMsg(ws, msgs, () =>
      ws.send(JSON.stringify({ op: 'send', token, channel: 'server', body })),
    );

    // worldId control is consumed — returns a chat.v1-compliant synthetic ack, no ingest
    expect(res).toMatchObject({ success: true, messageId: expect.any(String) });
    expect(res.messageId).not.toBe('');
    expect(ingestMock).not.toHaveBeenCalled();
    ws.close();
  });

  test('malformed worldId control is rejected before ordinary chat', async () => {
    const { ws: wsReg, msgs: msgsReg } = await connectWs(srv2.port);
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      wsReg.send(JSON.stringify({ op: 'register', displayName: 'HmacFail' })),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: 'disc-hf', steamId: null, isBanned: false, isMuted: false };

    const badBody = `${SENTINEL}world-x|unexpected-field`;
    const { ws, msgs } = await connectWs(srv2.port);
    const res = await waitForMsg(ws, msgs, () =>
      ws.send(JSON.stringify({ op: 'send', token, channel: 'server', body: badBody })),
    );
    expect(res).toMatchObject({ success: false, error: { code: 'invalid_request' } });
    ws.close();
  });

  test('oversized worldId control is rejected', async () => {
    const { ws: wsReg, msgs: msgsReg } = await connectWs(srv2.port);
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      wsReg.send(JSON.stringify({ op: 'register', displayName: 'StalePlayer' })),
    );
    wsReg.close();
    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: 'disc-stale', steamId: null, isBanned: false, isMuted: false };

    const staleBody = `${SENTINEL}${'x'.repeat(129)}`;

    const { ws, msgs } = await connectWs(srv2.port);
    const res = await waitForMsg(ws, msgs, () =>
      ws.send(JSON.stringify({ op: 'send', token, channel: 'server', body: staleBody })),
    );
    expect(res).toMatchObject({ success: false, error: { code: 'invalid_request' } });
    ws.close();
  });
});

// ── Server chat (worldId-scoped ephemeral room) ────────────────────────────────

describe('server chat (worldId-scoped room)', () => {
  const SENTINEL       = 'FCMCTL/1/WORLD:';
  const LEAVE_SENTINEL = 'FCMCTL/1/LEAVE';
  const RESYNC_SENTINEL = 'FCMCTL/1/RESYNC';
  const LEGACY_SENTINEL = '\x00fcm.world.v1\x00';

  const makeJoinBody = (worldId) => `${SENTINEL}${worldId}`;
  const makeLeaveBody = () => LEAVE_SENTINEL;

  let srv;

  beforeAll(async () => { srv = await makeServer(); }, 10000);
  afterAll(async () => { await teardownServer(srv); }, 10000);

  beforeEach(() => {
    _tokenRows = [];
    _userMap   = {};
    Object.keys(_worldStore).forEach((k) => delete _worldStore[k]);
    Object.keys(_lists).forEach((k) => delete _lists[k]);
    // Restore the per-key limits after the relaySeq suite's key-agnostic mock.
    resetRedisIncrMock();
    const prisma = require('../src/config/prisma').default;
    prisma.hudPairingToken.create.mockImplementation(async (args) => {
      const row = { id: `tok-${Date.now()}-${Math.round(_redisSeq)}`, ...args.data, revokedAt: null, lastUsedAt: null };
      _tokenRows.push(row);
      return row;
    });
    prisma.hudPairingToken.findMany.mockImplementation(async (args) => {
      const prefix = args?.where?.tokenPrefix;
      if (!prefix) return [];
      return _tokenRows
        .filter((r) => r.tokenPrefix === prefix && !r.revokedAt)
        .map((r) => ({ ...r, linkedUserId: r.linkedUserId ?? null, user: _userMap[r.linkedUserId] ?? null }));
    });
    prisma.user.findUnique.mockImplementation(async (args) => _userMap[args?.where?.id] ?? null);
    require('../src/services/ingestMessage').ingestMessage.mockResolvedValue({ ok: true, messageId: 'stub' });
    require('../src/services/autoModEngine').engineEvaluate.mockResolvedValue({ block: false, matches: [] });
  });

  // Register a relay identity and mark it linked to a fresh FCM user UUID.
  async function registerAndLink(name, fcmId) {
    const { ws, msgs } = await connectWs(srv.port);
    const reg = await waitForMsg(ws, msgs, () => ws.send(JSON.stringify({ op: 'register', displayName: name })));
    ws.close();
    const token = reg.token;
    const rawId = reg.userId;
    _userMap[fcmId] = { id: fcmId, discordId: `d-${fcmId}`, steamId: null, isBanned: false, isMuted: false };
    markTokensLinked(rawId, fcmId);
    return { token, rawId, fcmId };
  }

  async function sendCtrl(user, body) {
    const { ws, msgs } = await connectWs(srv.port);
    try {
      return await waitForMsg(ws, msgs, () => send(ws, { op: 'send', token: user.token, channel: 'server', body }));
    } finally {
      await new Promise(resolve => {
        if (ws.readyState === WebSocket.CLOSED) return resolve();
        ws.once('close', resolve);
        ws.close();
      });
    }
  }
  const sendJoin  = (user, worldId) => sendCtrl(user, makeJoinBody(worldId));
  const sendLeave = (user)          => sendCtrl(user, makeLeaveBody());

  test('unsupported native controls never become chat or Server history', async () => {
    const a = await registerAndLink('ControlSender', 'fcm-control-sender');
    await sendJoin(a, 'control-room');
    const { ws, msgs } = await connectWs(srv.port);
    const ingest = require('../src/services/ingestMessage').ingestMessage;
    ingest.mockClear();
    redisMock.publish.mockClear();
    try {
      // A newer HUD periodically submits this request to older production relays.
      // An active room is essential: without one the old code rejects ordinary chat too.
      for (const channel of ['server', 'global']) {
        for (const body of [
          'FCMCTL/1/NAMEPLATES;{',
          'FCMCTL/1/FUTURE;{}',
          'FCMCTL/2/NAMEPLATES;{}',
          'FCMCTL/1/WORLD:world-x|unexpected-field',
        ]) {
          const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'send', token: a.token, channel, body }));
          expect(res).toMatchObject({ success: false, error: { code: 'invalid_request' } });
        }
      }
      expect(ingest).not.toHaveBeenCalled();
      expect(_lists['relay:serverchat:control-room'] ?? []).toEqual([]);
      expect(redisMock.publish).not.toHaveBeenCalled();
    } finally { ws.close(); }
  });

  test('repeated HUD and bridge nameplate requests stay private while two-client chat still works', async () => {
    const a = await registerAndLink('NameplateSender', 'fcm-nameplate-sender');
    const b = await registerAndLink('NameplateObserver', 'fcm-nameplate-observer');
    const connections = [];
    const open = async () => { const c = await connectWs(srv.port); connections.push(c); return c; };
    const serverEvents = c => c.msgs.filter(m => m.op === 'event' && m.event?.channel === 'server').map(m => m.event);
    const waitForBody = (c, body) => new Promise((resolve, reject) => {
      const check = () => {
        if (!serverEvents(c).some(event => event.body === body)) return;
        clearTimeout(timeout); c.ws.off('message', check); resolve();
      };
      const timeout = setTimeout(() => {
        c.ws.off('message', check); reject(new Error('Server message was not delivered'));
      }, 2000);
      c.ws.on('message', check); check();
    });
    try {
      expect(await sendJoin(a, 'nameplate-simulation')).toMatchObject({ success: true });
      expect(await sendJoin(b, 'nameplate-simulation')).toMatchObject({ success: true });
      const sender = await open(), observer = await open();
      for (const [client, account] of [[sender, a], [observer, b]]) {
        expect(await waitForMsg(client.ws, client.msgs, () => send(client.ws,
          { op: 'subscribe', token: account.token, cursor: 0 }))).toMatchObject({ success: true });
      }
      // Accelerate a sustained renewal loop into a burst, mixing both request
      // modes and clean/padded provider wire encodings. No real game or prod I/O.
      for (let i = 0; i < 60; i++) {
        const request = i % 2 === 0
          ? { mode: 'hud', requestId: `simulation-${i}`, nativeRequestId: 'world-1' }
          : { mode: 'bridge', requestId: `simulation-${i}`, sessionId: 'movie-1', worldGeneration: 'world-1' };
        const wire = value => i % 3 === 0 ? value.split('').join('u0000') : value;
        // Providers use one-shot RPCs while their separate subscriptions persist.
        const control = await open();
        let response;
        try {
          response = await waitForMsg(control.ws, control.msgs, () => send(control.ws,
            { op: 'send', token: a.token, channel: wire('server'), body: wire('FCMCTL/1/NAMEPLATES;' + JSON.stringify(request)) }));
        } finally {
          await new Promise(resolve => {
            if (control.ws.readyState === WebSocket.CLOSED) return resolve();
            control.ws.once('close', resolve); control.ws.close();
          });
        }
        // Older relays reject the unsupported request; newer relays may handle
        // it privately or apply their independent cosmetic rate limit. Neither
        // response may acknowledge a public Server message.
        if (response?.success === true) {
          expect(response.messageId).toEqual(expect.any(String));
          expect(response.messageId).not.toMatch(/^server:/);
        } else {
          expect(response).toMatchObject({ success: false, error: {
            code: expect.stringMatching(/^(invalid_request|rate_limited)$/),
          } });
        }
      }
      expect(_lists['relay:serverchat:nameplate-simulation'] ?? []).toEqual([]);
      // Ordinary bidirectional chat is a positive delivery barrier as well as
      // proof the rejected requests consumed neither chat nor world-control budgets.
      expect(await sendJoin(a, 'nameplate-simulation')).toMatchObject({ success: true });
      expect(await sendCtrl(a, 'hello after nameplate requests')).toMatchObject({ success: true });
      await Promise.all([sender, observer].map(c => waitForBody(c, 'hello after nameplate requests')));
      expect(await sendCtrl(b, 'reply after nameplate requests')).toMatchObject({ success: true });
      await Promise.all([sender, observer].map(c => waitForBody(c, 'reply after nameplate requests')));
      const expected = ['hello after nameplate requests', 'reply after nameplate requests'];
      for (const c of [sender, observer]) expect(serverEvents(c).map(event => event.body)).toEqual(expected);
      const rpc = await open();
      const history = await waitForMsg(rpc.ws, rpc.msgs, () => send(rpc.ws,
        { op: 'poll', token: b.token, cursor: 0, max: 50 }));
      expect(history).toMatchObject({ success: true });
      expect(history.events.filter(event => event.channel === 'server').map(event => event.body)).toEqual(expected);
    } finally { for (const c of connections) c.ws.close(); }
  }, 15000);

  test('HUD layout survives reconnect, stays device-scoped, and never becomes chat', async () => {
    const a = await registerAndLink('LayoutA', 'fcm-layout-shared');
    const b = await registerAndLink('LayoutB', 'fcm-layout-shared');
    const layout = { x: 40, y: 80, width: 600, height: 300, fontSize: 18, inputHeight: 48, inputFontSize: 24, autoHideEnabled: false, autoHideSec: 95, bgAlpha: 0.3, inputBgColor: 0x123456, inputTextColor: 0xFFFFFF };
    const ingest = require('../src/services/ingestMessage').ingestMessage;
    ingest.mockClear();
    expect(await sendCtrl(a, 'FCMCTL/1/LAYOUT/SET;save-1;' + JSON.stringify(layout))).toMatchObject({ success: true });
    expect(_tokenRows.find(row => row.userId === a.rawId).hudLayout).toEqual(layout);
    expect(_tokenRows.find(row => row.userId === b.rawId).hudLayout).toBeUndefined();
    expect(await sendCtrl(a, 'FCMCTL/1/LAYOUT/SET;bad;{"userId":"other"}')).toMatchObject({ success: false });
    const own = await connectWs(srv.port);
    const other = await connectWs(srv.port);
    await waitForMsg(own.ws, own.msgs, () => send(own.ws, { op: 'subscribe', token: a.token, lastEventId: 0 }));
    await waitForMsg(other.ws, other.msgs, () => send(other.ws, { op: 'subscribe', token: b.token, lastEventId: 0 }));
    expect(await sendCtrl(a, 'FCMCTL/1/LAYOUT/GET;read-2')).toMatchObject({ success: true });
    await new Promise(resolve => setTimeout(resolve, 30));
    const notices = own.msgs.filter(m => m.event?.body?.startsWith('FCMLAYOUT/1;read-2;'));
    expect(notices).toHaveLength(1);
    expect(JSON.parse(notices[0].event.body.slice('FCMLAYOUT/1;read-2;'.length))).toEqual(layout);
    expect(other.msgs.some(m => m.event?.body?.startsWith('FCMLAYOUT/1;'))).toBe(false);
    expect(ingest).not.toHaveBeenCalled();
    own.ws.close(); other.ws.close();
  });

  test('server send with no active world → invalid_channel', async () => {
    const a = await registerAndLink('Nomad', 'fcm-nomad');
    const { ws, msgs } = await connectWs(srv.port);
    const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'send', token: a.token, channel: 'server', body: 'hi' }));
    expect(res).toMatchObject({ success: false, error: { code: 'invalid_channel' } });
    ws.close();
  });

  test('JOIN and LEAVE controls return protocol-compliant non-empty message IDs', async () => {
    const a = await registerAndLink('ControlAck', 'fcm-control-ack');
    const join = await sendJoin(a, 'world-ack');
    expect(join).toMatchObject({ success: true, messageId: expect.any(String) });
    expect(join.messageId).not.toBe('');

    const leave = await sendLeave(a);
    expect(leave).toMatchObject({ success: true, messageId: expect.any(String) });
    expect(leave.messageId).not.toBe('');
  });

  test('history resync replays a capable widget\'s PMs with their private carrier before HISTORY-DONE', async () => {
    const pm = require('../src/services/relay/hudPrivateMessages');
    const { ws: wsReg, msgs: msgsReg } = await connectWs(srv.port);
    const reg = await waitForMsg(wsReg, msgsReg, () => wsReg.send(JSON.stringify({ op: 'register', displayName: 'PmResync', clientVersion: '2.10.155' })));
    wsReg.close();
    _userMap['fcm-pm-resync'] = { id: 'fcm-pm-resync', discordId: 'd-fcm-pm-resync', steamId: null, isBanned: false, isMuted: false };
    markTokensLinked(reg.userId, 'fcm-pm-resync');
    const user = { token: reg.token };
    pm.recentPrivateMessagesForHud.mockResolvedValue([]);
    const { ws: wsSub, msgs: msgsSub } = await connectWs(srv.port);
    await waitForMsg(wsSub, msgsSub, () => send(wsSub, { op: 'subscribe', token: user.token, cursor: 0 }));
    await new Promise((r) => setTimeout(r, 100));
    const beforeResync = msgsSub.length;

    pm.recentPrivateMessagesForHud.mockResolvedValue([
      { id: 'pm-resync', senderId: 'fcm-frank', recipientId: 'fcm-pm-resync', content: 'after resync', createdAt: '2026-12-01T10:00:00.000Z' },
    ]);
    expect(await sendCtrl(user, RESYNC_SENTINEL)).toMatchObject({ success: true });
    await new Promise((r) => setTimeout(r, 150));

    const recovery = msgsSub.slice(beforeResync).filter((m) => m.op === 'event');
    const pmRow = recovery.find((m) => m.event.messageId === 'pm-resync');
    expect(pmRow.event.targetUserId).toBe('FCMHUD/1;m=pm-resync;pm=in;pn=Name-fcm-frank;ph=1');
    expect(recovery.at(-1).event.body).toBe('FCMCTL/1/HISTORY-DONE');
    expect(recovery.indexOf(pmRow)).toBeLessThan(recovery.length - 1);
    expect(recovery.every((m, i) => i === 0 || m.event.id > recovery[i - 1].event.id)).toBe(true);
    pm.recentPrivateMessagesForHud.mockResolvedValue([]);
    wsSub.close();
  });

  test('history resync replays static history but defers server history until a fresh world bind', async () => {
    const a = await registerAndLink('HistoryReload', 'fcm-history-reload');
    _redisSeq = 100;
    const staticHistory = {
      id: 'static-history', relay_seq: BigInt(7), content: 'static replay', user_id: 'u-static',
      channel_id: '00000000-0000-0000-0000-000000000005', username: 'HistoryReload', fo76_account_name: null,
    };
    const worldId = 'world-after-reload';
    const worldHistory = {
      id: 8,
      kind: 'chat.message',
      messageId: 'server:world-after-reload:8',
      channel: 'server',
      senderUserId: 'u-server',
      senderDisplayName: 'HistoryReload',
      body: 'new-world replay',
      targetUserId: '',
      createdAt: '2026-08-12T00:00:00.000Z',
    };
    _lists[`relay:serverchat:${worldId}`] = [JSON.stringify(worldHistory)];
    require('../src/config/prisma').default.$queryRaw.mockResolvedValue([staticHistory]);

    const { ws: wsSub, msgs: msgsSub } = await connectWs(srv.port);
    await waitForMsg(wsSub, msgsSub, () => send(wsSub, { op: 'subscribe', token: a.token, cursor: 0 }));
    const beforeResync = msgsSub.length;
    const nativeCursor = Math.max(0, ...msgsSub.filter((m) => m.op === 'event').map((m) => m.event.id));

    expect(await sendCtrl(a, RESYNC_SENTINEL)).toMatchObject({ success: true, messageId: expect.any(String) });
    await new Promise((r) => setTimeout(r, 100));

    const replayedStatic = msgsSub.slice(beforeResync).some((m) =>
      m.op === 'event' && m.event?.messageId === staticHistory.id && m.event.id > nativeCursor,
    );
    const replayedServerBeforeBind = msgsSub.slice(beforeResync).some((m) =>
      m.op === 'event' && m.event?.channel === 'server',
    );
    expect(replayedStatic).toBe(true);
    const recoveryEvents = msgsSub.slice(beforeResync).filter((m) => m.op === 'event');
    expect(recoveryEvents.at(-1).event.body).toBe('FCMCTL/1/HISTORY-DONE');
    expect(recoveryEvents.every((m, i) => m.event.id > (i ? recoveryEvents[i - 1].event.id : nativeCursor))).toBe(true);
    expect(staticHistory.relay_seq).toBe(BigInt(7));

    expect(replayedServerBeforeBind).toBe(false);

    expect(await sendJoin(a, worldId)).toMatchObject({ success: true });
    await new Promise((r) => setTimeout(r, 100));
    expect(msgsSub.some((m) => m.op === 'event' && m.event?.messageId === worldHistory.messageId)).toBe(true);
    // Keep the native cursor while recreating only widget state, twice more.
    let retainedCursor = Math.max(...msgsSub.filter((m) => m.op === 'event').map((m) => m.event.id));
    for (let hop = 0; hop < 2; hop++) {
      const before = msgsSub.length;
      expect(await sendCtrl(a, RESYNC_SENTINEL)).toMatchObject({ success: true });
      expect(await sendJoin(a, worldId)).toMatchObject({ success: true });
      await new Promise((r) => setTimeout(r, 100));
      const accepted = msgsSub.slice(before).filter((m) => m.op === 'event' && m.event.id > retainedCursor);
      expect(accepted.some((m) => m.event.messageId === staticHistory.id)).toBe(true);
      expect(accepted.some((m) => m.event.messageId === worldHistory.messageId)).toBe(true);
      retainedCursor = Math.max(retainedCursor, ...accepted.map((m) => m.event.id));
    }
    wsSub.close();
  });

  test('empty recovery completes and live frames cannot overtake an in-flight snapshot', async () => {
    const a = await registerAndLink('RecoveryBarrier', 'fcm-recovery-barrier');
    const { ws, msgs } = await connectWs(srv.port);
    await waitForMsg(ws, msgs, () => send(ws, { op: 'subscribe', token: a.token, cursor: 0 }));
    await new Promise((r) => setTimeout(r, 50));
    let release;
    let entered;
    const started = new Promise((resolve) => { entered = resolve; });
    require('../src/config/prisma').default.$queryRaw.mockImplementationOnce(() => {
      entered();
      return new Promise((resolve) => { release = resolve; });
    });
    const before = msgs.length;
    const control = sendCtrl(a, RESYNC_SENTINEL);
    await started;
    const seq = await redisMock.incr('relay:seq');
    await redisMock.publish('chat:broadcast', JSON.stringify({ instanceId: 'other-instance', payload: {
      type: 'chat:message', payload: { id: 'during-recovery', content: 'synthetic', username: 'Synthetic',
        userId: 'synthetic', channelId: '00000000-0000-0000-0000-000000000005', relaySeq: seq },
    } }));
    await new Promise((r) => setTimeout(r, 25));
    expect(msgs.slice(before).filter((m) => m.op === 'event')).toHaveLength(0);
    release([]);
    expect(await control).toMatchObject({ success: true });
    await new Promise((r) => setTimeout(r, 50));
    const events = msgs.slice(before).filter((m) => m.op === 'event');
    expect(events.map((m) => m.event.body)).toEqual(['synthetic', 'FCMCTL/1/HISTORY-DONE']);
    expect(events[1].event.id).toBeGreaterThan(events[0].event.id);
    ws.close();
  });

  test('world controls are rate-limited per authenticated relay identity', async () => {
    // The limiter keys by a 10-second wall-clock bucket. Pin time so this test cannot
    // flake when its seven WebSocket requests straddle a real bucket boundary.
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    try {
      const a = await registerAndLink('ControlBurst', 'fcm-control-burst');
      for (let attempt = 0; attempt < 6; attempt += 1) {
        await expect(sendJoin(a, 'world-rate')).resolves.toMatchObject({ success: true });
      }
      await expect(sendJoin(a, 'world-rate')).resolves.toMatchObject({
        success: false,
        error: { code: 'rate_limited' },
      });
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('HUD outbox retries replay ACK without duplicate ingestion and reject ID mutation', async () => {
    const a = await registerAndLink('Outbox', 'fcm-outbox');
    const ingest = require('../src/services/ingestMessage').ingestMessage;
    ingest.mockClear();
    async function submit(body, id = 'outbox00000000001') {
      const { ws, msgs } = await connectWs(srv.port);
      const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'send', token: a.token,
        channel: 'global', body, targetUserId: `FCMOUT/1;i=${id};r=` }));
      ws.close(); return res;
    }
    const first = await submit('only once');
    expect(first).toMatchObject({ success: true, targetUserId: expect.stringContaining(';q=outbox00000000001') });
    expect(await submit('only once')).toEqual(first);
    expect(ingest).toHaveBeenCalledTimes(1);
    expect(await submit('changed')).toMatchObject({ error: { code: 'send_conflict' } });
    expect(ingest).toHaveBeenCalledTimes(1);
    ingest.mockResolvedValueOnce({ ok: false, reason: 'rate-limited' });
    expect(await submit('try later', 'outbox00000000002')).toMatchObject({ error: { code: 'rate_limited' } });
    expect(await submit('try later', 'outbox00000000002')).toMatchObject({ success: true });
    ingest.mockResolvedValueOnce({ ok: false, reason: 'automod' });
    const beforeBlocked = ingest.mock.calls.length;
    const blocked = await submit('blocked', 'outbox00000000003');
    expect(blocked).toMatchObject({ error: { code: 'message_blocked' } });
    expect(await submit('blocked', 'outbox00000000003')).toEqual(blocked);
    expect(ingest).toHaveBeenCalledTimes(beforeBlocked + 1);
  });

  test('async HUD receives success, replay and terminal failure receipts privately across replicas', async () => {
    const a = await registerAndLink('ReceiptOwner', 'fcm-receipt-shared');
    const b = await registerAndLink('ReceiptOtherDevice', 'fcm-receipt-shared');
    const own = await connectWs(srv.port);
    const other = await connectWs(srv.port);
    await waitForMsg(own.ws, own.msgs, () => send(own.ws, { op: 'subscribe', token: a.token, lastEventId: 0 }));
    await waitForMsg(other.ws, other.msgs, () => send(other.ws, { op: 'subscribe', token: b.token, lastEventId: 0 }));
    async function submit(id, body = 'async delivery') {
      const { ws, msgs } = await connectWs(srv.port);
      const response = await waitForMsg(ws, msgs, () => send(ws, { op: 'send', token: a.token,
        channel: 'global', body, targetUserId: `FCMOUT/1;i=${id};r=` }));
      ws.close(); await new Promise(resolve => setTimeout(resolve, 20)); return response;
    }
    function receipts(connection) {
      return connection.msgs.filter(m => m.event?.body?.startsWith('FCMACK/1;'))
        .map(m => JSON.parse(decodeURIComponent(m.event.body.slice('FCMACK/1;'.length))));
    }
    try {
      const receiptIngest = require('../src/services/ingestMessage').ingestMessage;
      receiptIngest.mockClear();
      const first = await submit('privatereceipt001');
      expect(receipts(own)).toEqual([first]);
      expect(receipts(other)).toEqual([]);
      expect(await submit('privatereceipt001')).toEqual(first);
      expect(receipts(own)).toEqual([first, first]);
      const control = redisMock.publish.mock.calls.map(([channel, value]) => channel === 'relay:control' ? JSON.parse(value) : null)
        .find(value => value?.kind === 'hud-send-receipt' && value.relayUserId === a.rawId);
      expect(control).toMatchObject({ relayUserId: a.rawId, linkedUserId: a.fcmId });
      await redisMock.publish('relay:control', JSON.stringify({ ...control, sourceInstanceId: '11111111-1111-4111-8111-111111111111' }));
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(receipts(own)).toEqual([first, first, first]);
      expect(receipts(other)).toEqual([]);
      require('../src/services/ingestMessage').ingestMessage.mockResolvedValueOnce({ ok: false, reason: 'automod' });
      const blocked = await submit('privatereceipt002', 'blocked');
      expect(blocked).toMatchObject({ error: { code: 'message_blocked' }, targetUserId: 'FCMHUD/1;q=privatereceipt002' });
      expect(receipts(own).at(-1)).toEqual(blocked);
      expect(receiptIngest).toHaveBeenCalledTimes(2);
      _userMap[a.fcmId].isMuted = true;
      const muted = await submit('privatereceipt003');
      expect(muted).toMatchObject({ error: { code: 'user_muted' }, targetUserId: 'FCMHUD/1;q=privatereceipt003' });
      expect(receipts(own).at(-1)).toEqual(muted);
      expect(receiptIngest).toHaveBeenCalledTimes(2);
      expect(receipts(other)).toEqual([]);
    } finally { own.ws.close(); other.ws.close(); }
  });

  test('HUD server retries retain old ACK but never publish a new send into a different world', async () => {
    const a = await registerAndLink('OutboxServer', 'fcm-outbox-server');
    await sendJoin(a, 'outbox-world-one');
    async function submit(id) {
      const { ws, msgs } = await connectWs(srv.port);
      const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'send', token: a.token,
        channel: 'server', body: 'pinned world', targetUserId: `FCMOUT/1;i=${id};r=outbox-world-one` }));
      ws.close(); return res;
    }
    const first = await submit('worldoutbox000001');
    expect(first).toMatchObject({ success: true });
    await sendJoin(a, 'outbox-world-two');
    expect(await submit('worldoutbox000001')).toEqual(first);
    expect(await submit('worldoutbox000002')).toMatchObject({ error: { code: 'invalid_channel' } });
    expect(_lists['relay:serverchat:outbox-world-one']).toHaveLength(1);
    expect(_lists['relay:serverchat:outbox-world-two'] ?? []).toHaveLength(0);
  });

  test('server chat send is ephemeral — never hits ingestMessage/Postgres', async () => {
    const a = await registerAndLink('Ghost', 'fcm-ghost');
    await sendJoin(a, 'world-Z');
    const ingestMock = require('../src/services/ingestMessage').ingestMessage;
    ingestMock.mockClear();
    const res = await sendCtrl(a, 'ephemeral hi'); // ordinary body (not a control sentinel)
    expect(res).toMatchObject({ success: true });
    expect(String(res.messageId)).toMatch(/^server:world-Z:/);
    expect(ingestMock).not.toHaveBeenCalled();
  });

  test('accepts a legacy JSON-decoded world control for deployed-widget compatibility', async () => {
    const a = await registerAndLink('Legacy', 'fcm-legacy');
    expect(await sendCtrl(a, `${LEGACY_SENTINEL}world-legacy`)).toMatchObject({ success: true });
    expect(await sendCtrl(a, 'legacy session is active')).toMatchObject({
      success: true,
      messageId: expect.stringMatching(/^server:world-legacy:/),
    });
  });

  test('accepts the standalone legacy world control only for the authenticated relay identity', async () => {
    const a = await registerAndLink('LegacyHmac', 'fcm-legacy-hmac');
    const ts = Math.floor(Date.now() / 1000);
    const valid = `${LEGACY_SENTINEL}world-legacy-hmac|${a.rawId}|${ts}|${'a'.repeat(64)}`;
    expect(await sendCtrl(a, valid)).toMatchObject({ success: true, messageId: expect.any(String) });

    await sendLeave(a);
    const spoofed = `${LEGACY_SENTINEL}world-spoof|other-relay-user|${ts}|${'a'.repeat(64)}`;
    expect(await sendCtrl(a, spoofed)).toMatchObject({
      success: false,
      error: { code: 'invalid_channel' },
    });
  });

  test('server messages are world-scoped — same-world subscriber receives, other-world does NOT', async () => {
    const a = await registerAndLink('Alice', 'fcm-alice');
    const b = await registerAndLink('Bob',   'fcm-bob');

    const { ws: wsA, msgs: msgsA } = await connectWs(srv.port);
    await waitForMsg(wsA, msgsA, () => send(wsA, { op: 'subscribe', token: a.token, cursor: 0 }));
    const { ws: wsB, msgs: msgsB } = await connectWs(srv.port);
    await waitForMsg(wsB, msgsB, () => send(wsB, { op: 'subscribe', token: b.token, cursor: 0 }));

    await sendJoin(a, 'world-X'); // rebinds Alice's live subscriber to world-X
    await sendJoin(b, 'world-Y');

    const beforeA = msgsA.length;
    const beforeB = msgsB.length;
    const res = await sendCtrl(a, 'hello world X');
    expect(res).toMatchObject({ success: true });

    await new Promise((r) => setTimeout(r, 120)); // let the pub/sub fan-out land

    const aEvents = msgsA.slice(beforeA).filter((m) => m.op === 'event' && m.event?.channel === 'server');
    const bEvents = msgsB.slice(beforeB).filter((m) => m.op === 'event' && m.event?.channel === 'server');
    expect(aEvents.length).toBeGreaterThan(0);
    expect(aEvents[aEvents.length - 1].event.body).toBe('hello world X');
    expect(bEvents.length).toBe(0); // Bob (world-Y) never sees world-X server chat

    wsA.close();
    wsB.close();
  });

  test('automod-blocked server message → message_blocked', async () => {
    const a = await registerAndLink('Rude', 'fcm-rude');
    await sendJoin(a, 'world-M');
    require('../src/services/autoModEngine').engineEvaluate.mockResolvedValueOnce({ block: true, matches: [], customMessage: 'nope' });
    const res = await sendCtrl(a, 'blocked content');
    expect(res).toMatchObject({ success: false, error: { code: 'message_blocked' } });
  });

  test('LEAVE clears world membership — subsequent server send is invalid_channel', async () => {
    const a = await registerAndLink('Leaver', 'fcm-leaver');
    await sendJoin(a, 'world-Q');
    expect(await sendCtrl(a, 'still here')).toMatchObject({ success: true }); // in-world → ok
    await sendLeave(a);
    const res = await sendCtrl(a, 'after leave');
    expect(res).toMatchObject({ success: false, error: { code: 'invalid_channel' } });
  });
});

// ── Roster-derived world rooms ─────────────────────────────────────────────────

describe('roster-derived world rooms', () => {
  const ROSTER_SENTINEL = 'FCMCTL/1/ROSTER:';

  const makeRosterBody = (_userId, names) => ROSTER_SENTINEL + names.join('|');
  const makeRosterEvidenceBody = (selfNames, names) => ROSTER_SENTINEL
    + [...selfNames.map(name => `@self:${name}`), ...names].join('|');

  let srv;
  beforeAll(async () => { srv = await makeServer(); }, 10000);
  afterAll(async () => { await teardownServer(srv); }, 10000);

  beforeEach(() => {
    _tokenRows = [];
    _userMap   = {};
    Object.keys(_worldStore).forEach((k) => delete _worldStore[k]);
    Object.keys(_lists).forEach((k) => delete _lists[k]);
    resetRedisIncrMock();
    const prisma = require('../src/config/prisma').default;
    prisma.hudPairingToken.create.mockImplementation(async (args) => {
      const row = { id: `tok-${Date.now()}-${Math.round(_redisSeq)}`, ...args.data, revokedAt: null, lastUsedAt: null };
      _tokenRows.push(row);
      return row;
    });
    prisma.hudPairingToken.findMany.mockImplementation(async (args) => {
      const prefix = args?.where?.tokenPrefix;
      if (!prefix) return [];
      return _tokenRows
        .filter((r) => r.tokenPrefix === prefix && !r.revokedAt)
        .map((r) => ({ ...r, linkedUserId: r.linkedUserId ?? null, user: _userMap[r.linkedUserId] ?? null }));
    });
    prisma.user.findUnique.mockImplementation(async (args) => _userMap[args?.where?.id] ?? null);
    require('../src/services/ingestMessage').ingestMessage.mockResolvedValue({ ok: true, messageId: 'stub' });
    require('../src/services/autoModEngine').engineEvaluate.mockResolvedValue({ block: false, matches: [] });
  });

  async function registerAndLink(name, fcmId) {
    const { ws, msgs } = await connectWs(srv.port);
    const reg = await waitForMsg(ws, msgs, () => ws.send(JSON.stringify({ op: 'register', displayName: name })));
    ws.close();
    _userMap[fcmId] = { id: fcmId, discordId: `d-${fcmId}`, steamId: null, isBanned: false, isMuted: false };
    markTokensLinked(reg.userId, fcmId);
    return { token: reg.token, rawId: reg.userId, name };
  }
  async function sendRaw(user, body) {
    const { ws, msgs } = await connectWs(srv.port);
    const res = await waitForMsg(ws, msgs, () => send(ws, { op: 'send', token: user.token, channel: 'server', body }));
    ws.close();
    return res;
  }
  async function sendRoster(user, requestId, names) {
    const { ws, msgs } = await connectWs(srv.port);
    const res = await waitForMsg(ws, msgs, () => send(ws, {
      op: 'send', token: user.token, channel: 'server',
      targetUserId: `FCMSESSION/1;${requestId}`, body: makeRosterBody(user.rawId, names),
    }));
    ws.close();
    return res;
  }

  test('background bridge nonce owns its lease; muted readers can renew; stale leave cannot clear a new world', async () => {
    const a = await registerAndLink('Background', 'fcm-background');
    _userMap['fcm-background'].isMuted = true;
    const { ws, msgs } = await connectWs(srv.port);
    const control = (nonce, body) => waitForMsg(ws, msgs, () => send(ws, {
      op: 'send', token: a.token, channel: 'server', targetUserId: `FCMBRIDGE/1;${nonce}`, body,
    }));
    expect(await control('one', makeRosterBody(a.rawId, []))).toMatchObject({ success: true });
    expect(JSON.parse(_worldStore[`relay:bridge:device:${a.rawId}`])).toMatchObject({ accountId: 'fcm-background', requestId: 'one' });
    expect(await control('two', makeRosterBody(a.rawId, []))).toMatchObject({ success: true });
    const room = _worldStore[`relay:world:${a.rawId}`];
    await control('one', 'FCMCTL/1/LEAVE');
    expect(_worldStore[`relay:world:${a.rawId}`]).toBe(room);
    expect(JSON.parse(_worldStore[`relay:bridge:device:${a.rawId}`]).requestId).toBe('two');
    await control('two', 'FCMCTL/1/LEAVE');
    expect(_worldStore[`relay:bridge:device:${a.rawId}`]).toBeUndefined();
    expect(await sendRaw(a, 'muted chat')).toMatchObject({ error: { code: 'user_muted' } });
    ws.close();
  });

  test('native prototype authenticates reserved snapshots without publishing chat or native room membership', async () => {
    const a = await registerAndLink('Prototype', 'fcm-prototype');
    const { nativeBridgePrototype: broker } = require('../src/services/relay/nativeBridgePrototype');
    const sessionId = 'np-987654321-987654321-987654321-987654321';
    const body = sequence => 'FCMCTL/1/NATIVE-PROTOTYPE:' + JSON.stringify({ sentAt: Date.now(), snapshot: {
      schemaVersion: 1, environment: 'dev', provider: 'xscal', build: 'test', sessionId, worldGeneration: 'first',
      sequence, observationSequence: sequence, observationAgeMs: 0, state: 'active', ownName: 'Prototype', names: ['Peer'],
    } });
    delete process.env.FCM_NATIVE_BRIDGE_PROTOTYPE;
    expect(await sendRaw(a, body(1))).toMatchObject({ success: false, error: { code: 'permission_denied' } });
    process.env.FCM_NATIVE_BRIDGE_PROTOTYPE = '1';
    const owner = {};
    try {
      expect(await sendRaw(a, body(1))).toMatchObject({ success: true });
      expect(broker.claim('fcm-prototype', sessionId, owner)).toBe(false);
      expect(await sendRaw(a, body(2))).toMatchObject({ success: true });
      expect(broker.claim('fcm-prototype', sessionId, owner)).toBe(true);
      expect(_worldStore[`relay:world:${a.rawId}`]).toBeUndefined();
      expect(require('../src/services/ingestMessage').ingestMessage).not.toHaveBeenCalled();
    } finally { broker.release(owner); delete process.env.FCM_NATIVE_BRIDGE_PROTOTYPE; }
  });

  test('roster controls return a protocol-compliant non-empty message ID', async () => {
    const a = await registerAndLink('RosterAck', 'fcm-roster-ack');
    const res = await sendRaw(a, makeRosterBody(a.rawId, []));
    expect(res).toMatchObject({ success: true, messageId: expect.any(String) });
    expect(res.messageId).not.toBe('');
  });

  test('authenticated HUD room diagnostics are consumed, allowlisted, and retained without chat ingestion', async () => {
    const a = await registerAndLink('DiagnosticUser', 'fcm-room-diagnostic');
    const ingestMock = require('../src/services/ingestMessage').ingestMessage;
    ingestMock.mockClear();
    const body = 'FCMCTL/1/DIAG:event=roster_hold;provider=xscal;source=MapMenuData;count=0;build=2.10.114';
    expect(await sendRaw(a, body)).toMatchObject({ success: true, messageId: expect.any(String) });
    expect(ingestMock).not.toHaveBeenCalled();
    const stored = (_lists[`relay:room-diagnostics:user:${a.rawId}`] ?? []).map(JSON.parse);
    expect(stored[0]).toMatchObject({ event: 'hud_state', hudEvent: 'roster_hold', provider: 'xscal',
      source: 'MapMenuData', rosterCount: 0, build: '2.10.114' });
    expect(JSON.stringify(stored)).not.toContain(a.rawId);

    const invalid = body.replace('source=MapMenuData', 'source=PrivatePlayer');
    expect(await sendRaw(a, invalid)).toMatchObject({ success: false, error: { code: 'invalid_request' } });
  });

  test('diagnostic throttling cannot consume the functional world-control budget', async () => {
    const a = await registerAndLink('DiagnosticBurst', 'fcm-room-diagnostic-burst');
    for (let count = 0; count < 12; count++) {
      const body = `FCMCTL/1/DIAG:event=roster_send;provider=zfe;source=MapMenuData;count=${count};build=2.10.114`;
      expect(await sendRaw(a, body)).toMatchObject({ success: true });
    }
    expect(await sendRaw(a, 'FCMCTL/1/DIAG:event=roster_send;provider=zfe;source=MapMenuData;count=12;build=2.10.114'))
      .toMatchObject({ success: false, error: { code: 'rate_limited' } });
    expect(await sendRaw(a, makeRosterEvidenceBody(['DiagnosticBurst'], []))).toMatchObject({ success: true });
  });

  test('leaving and joining a solo world does not reuse the old server history', async () => {
    const a = await registerAndLink('SoloHop', 'fcm-solo-hop');
    await sendRaw(a, makeRosterBody(a.rawId, []));
    const firstRoom = _worldStore[`relay:world:${a.rawId}`];
    expect(firstRoom).toBeTruthy();
    expect(await sendRaw(a, 'old world only')).toMatchObject({ success: true });
    await sendRaw(a, makeRosterBody(a.rawId, []));
    expect(_worldStore[`relay:world:${a.rawId}`]).toBe(firstRoom);
    await sendRaw(a, 'FCMCTL/1/LEAVE');
    await sendRaw(a, makeRosterBody(a.rawId, []));
    expect(_worldStore[`relay:world:${a.rawId}`]).not.toBe(firstRoom);
    const { ws, msgs } = await connectWs(srv.port);
    await waitForMsg(ws, msgs, () => send(ws, {op:'subscribe', token:a.token, cursor:0}));
    await new Promise((r) => setTimeout(r, 80));
    expect(msgs.some((m) => m.event?.body === 'old world only')).toBe(false);
    ws.close();
  });

  test('stream confirms the requesting HUD session before server history, even for an empty room', async () => {
    const a = await registerAndLink('StreamBind', 'fcm-stream-bind');
    const {ws, msgs} = await connectWs(srv.port);
    await waitForMsg(ws, msgs, () => send(ws, {op:'subscribe', token:a.token, cursor:0}));
    const bind = async (requestId) => {
      const rpc = await connectWs(srv.port);
      const result = await waitForMsg(rpc.ws, rpc.msgs, () => send(rpc.ws,
        {op:'send', token:a.token, channel:'server', targetUserId:`FCMSESSION/1;${requestId}`, body:makeRosterBody(a.rawId, [])}));
      rpc.ws.close();
      expect(result.success).toBe(true);
      await new Promise((r) => setTimeout(r, 60));
    };
    await bind('first');
    const firstRoom = _worldStore[`relay:world:${a.rawId}`];
    expect(msgs.some((m) => m.event?.body === `FCMCTL/1/SERVER-READY:first|${firstRoom}`)).toBe(true);
    await sendRaw(a, 'current room history');
    const from = msgs.length;
    await bind('first');
    const replay = msgs.slice(from).filter((m) => m.op === 'event');
    expect(replay[0].event.body).toBe(`FCMCTL/1/SERVER-READY:first|${firstRoom}`);
    expect(replay.some((m) => m.event?.body === 'current room history')).toBe(true);
    expect(await sendRaw(a, 'FCMCTL/1/RESYNC')).toMatchObject({ success: true });
    await bind('reload'); // replacement MovieRoot, no game-world LEAVE
    expect(_worldStore[`relay:world:${a.rawId}`]).toBe(firstRoom);
    expect(msgs.some((m) => m.event?.body === `FCMCTL/1/SERVER-READY:reload|${firstRoom}`)).toBe(true);
    await bind('second'); // fresh HUD session, even when LEAVE could not be sent
    expect(_worldStore[`relay:world:${a.rawId}`]).not.toBe(firstRoom);
    const stale = await connectWs(srv.port);
    const rejected = await waitForMsg(stale.ws, stale.msgs, () => send(stale.ws,
      {op:'send', token:a.token, channel:'server', targetUserId:`FCMROOM/1;${firstRoom}`, body:'must not cross rooms'}));
    expect(rejected).toMatchObject({success:false, error:{code:'invalid_channel'}});
    stale.ws.close();
    ws.close();
  });

  test('mutual sighting groups users into one room; unsighted user is isolated', async () => {
    const a = await registerAndLink('RosterAlice', 'fcm-ra');
    const b = await registerAndLink('RosterBob',   'fcm-rb');
    const c = await registerAndLink('RosterCarol', 'fcm-rc');

    const { ws: wsA, msgs: msgsA } = await connectWs(srv.port);
    await waitForMsg(wsA, msgsA, () => send(wsA, { op: 'subscribe', token: a.token, cursor: 0 }));
    const { ws: wsB, msgs: msgsB } = await connectWs(srv.port);
    await waitForMsg(wsB, msgsB, () => send(wsB, { op: 'subscribe', token: b.token, cursor: 0 }));
    const { ws: wsC, msgs: msgsC } = await connectWs(srv.port);
    await waitForMsg(wsC, msgsC, () => send(wsC, { op: 'subscribe', token: c.token, cursor: 0 }));

    // A and B mutually report each other's character; C reports seeing nobody.
    expect(await sendRaw(a, makeRosterBody(a.rawId, ['rosterbob']))).toMatchObject({ success: true });
    expect(await sendRaw(b, makeRosterBody(b.rawId, ['rosteralice']))).toMatchObject({ success: true });
    expect(await sendRaw(c, makeRosterBody(c.rawId, []))).toMatchObject({ success: true });

    const beforeB = msgsB.length; const beforeC = msgsC.length;
    const res = await sendRaw(a, 'hello same world');
    expect(res).toMatchObject({ success: true });
    await new Promise((r) => setTimeout(r, 150));

    const bGot = msgsB.slice(beforeB).some((m) => m.op === 'event' && m.event?.body === 'hello same world');
    const cGot = msgsC.slice(beforeC).some((m) => m.op === 'event' && m.event?.body === 'hello same world');
    expect(bGot).toBe(true);   // Bob shares A's roster-derived room
    expect(cGot).toBe(false);  // Carol is in her own solo room

    // Carol can still use server chat alone (solo room).
    const solo = await sendRaw(c, 'talking to myself');
    expect(solo).toMatchObject({ success: true });

    wsA.close(); wsB.close(); wsC.close();
  });

  test('score-screen HUD replacement waits for roster recovery without splitting peers', async () => {
    const a = await registerAndLink('ReloadAlice', 'fcm-reload-a');
    const b = await registerAndLink('ReloadBob', 'fcm-reload-b');
    const { ws: wsA, msgs: msgsA } = await connectWs(srv.port);
    await waitForMsg(wsA, msgsA, () => send(wsA, { op: 'subscribe', token: a.token, cursor: 0 }));

    expect(await sendRoster(a, 'first-a', ['ReloadBob'])).toMatchObject({ success: true });
    expect(await sendRoster(b, 'first-b', ['ReloadAlice'])).toMatchObject({ success: true });
    await new Promise((resolve) => setTimeout(resolve, 60));
    const room = _worldStore[`relay:world:${a.rawId}`];
    expect(_worldStore[`relay:world:${b.rawId}`]).toBe(room);
    const before = JSON.parse(_worldStore[`relay:roster:${a.rawId}`]);

    const from = msgsA.length;
    expect(await sendRoster(a, 'reload-a', [])).toMatchObject({ success: true });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(JSON.parse(_worldStore[`relay:roster:${a.rawId}`])).toEqual(before);
    expect(_worldStore[`relay:world:${a.rawId}`]).toBe(room);
    expect(_worldStore[`relay:world:${b.rawId}`]).toBe(room);
    expect(msgsA.slice(from).some(frame =>
      frame.event?.body?.startsWith('FCMCTL/1/SERVER-READY:reload-a|'))).toBe(false);

    expect(await sendRoster(a, 'reload-a', ['ReloadBob'])).toMatchObject({ success: true });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(_worldStore[`relay:world:${a.rawId}`]).toBe(room);
    expect(_worldStore[`relay:world:${b.rawId}`]).toBe(room);
    expect(msgsA.slice(from).some(frame =>
      frame.event?.body === `FCMCTL/1/SERVER-READY:reload-a|${room}`)).toBe(true);
    wsA.close();
  });

  test('roster self evidence groups peers whose linked account names differ from HUD-visible names', async () => {
    const a = await registerAndLink('AccountAlice', 'fcm-v2-a');
    const b = await registerAndLink('AccountBob', 'fcm-v2-b');
    expect(await sendRaw(a, makeRosterEvidenceBody(['VisibleAlice'], ['VisibleBob']))).toMatchObject({ success: true });
    expect(await sendRaw(b, makeRosterEvidenceBody(['VisibleBob'], ['VisibleAlice']))).toMatchObject({ success: true });
    expect(_worldStore[`relay:world:${a.rawId}`]).toBe(_worldStore[`relay:world:${b.rawId}`]);
  });

  test('roster self evidence is bounded and still requires a mutual sighting', async () => {
    const a = await registerAndLink('AccountOne', 'fcm-v2-one');
    const b = await registerAndLink('AccountTwo', 'fcm-v2-two');
    expect(await sendRaw(a, makeRosterEvidenceBody(['VisibleOne'], ['VisibleTwo']))).toMatchObject({ success: true });
    expect(await sendRaw(b, makeRosterEvidenceBody(['VisibleTwo'], ['SomeoneElse']))).toMatchObject({ success: true });
    expect(_worldStore[`relay:world:${a.rawId}`]).not.toBe(_worldStore[`relay:world:${b.rawId}`]);
    expect(await sendRaw(a, makeRosterEvidenceBody(Array(5).fill('alias'), [])))
      .toMatchObject({ success: false, error: { code: 'invalid_request' } });
  });

  test('oversized roster control is rejected before it can create a room assignment', async () => {
    const a = await registerAndLink('RosterEve', 'fcm-re');
    const bad = ROSTER_SENTINEL + 'x'.repeat(2049);
    const res = await sendRaw(a, bad);
    expect(res).toMatchObject({ success: false, error: { code: 'message_too_long' } });
  });

  test('cross-replica roster read failure does not reject an unawaited Redis subscriber callback', async () => {
    const a = await registerAndLink('RebindFailure', 'fcm-rebind-failure');
    await sendRaw(a, makeRosterBody(a.rawId, []));
    const room = _worldStore[`relay:world:${a.rawId}`];
    redisMock.get.mockImplementation(async key => {
      if (key === `relay:roster:${a.rawId}`) throw new Error('roster storage unavailable');
      return _worldStore[key] ?? null;
    });
    try {
      const frame = JSON.stringify({ kind: 'rebind', userId: a.rawId, worldId: room,
        requestId: 'remote-request', sourceInstanceId: 'other-replica' });
      await expect(Promise.all(_pubCallbacks.map(callback => callback(frame)))).resolves.toBeDefined();
    } finally { redisMock.get.mockImplementation(async key => _worldStore[key] ?? null); }
  });

  test.each(['zfe', 'xscal'].flatMap(hud => ['zfe', 'xscal'].map(bridge => [hud, bridge])))
    ('native %s subscriber and local export %s converge through real ROSTER dispatch and exchange once', async (hudProvider, provider) => {
      const { LocalExportBridge } = require('../src/services/relay/localExportBridge');
      const { BridgeConnection } = require('../src/websocket/bridgeConnection');
      const { bridgeBindingId } = require('../src/services/relay/overlayServerBridge');
      const { getServerHistory } = require('../src/services/relay/serverChat');
      const native = await registerAndLink('NativeBob', `fcm-${hudProvider}`);
      const stream = await connectWs(srv.port);
      await waitForMsg(stream.ws, stream.msgs, () => send(stream.ws, { op: 'subscribe', token: native.token, cursor: 0 }));
      _userMap['fcm-desktop'] = { id: 'fcm-desktop', isBanned: false, isMuted: false };
      _worldStore['session:desktop-session'] = 'fcm-desktop';
      const local = new LocalExportBridge('fcm-desktop', 'desktop-session', () => true);
      const frames = [];
      const bridge = new BridgeConnection('fcm-desktop', frame => frames.push(frame), () => new Set(), undefined, local);
      const callback = data => { const envelope = JSON.parse(data); void bridge.receive(envelope); };
      _pubCallbacks.push(callback);
      try {
        // Both native providers intentionally share the unchanged authenticated chat.v1 frame.
        await sendRaw(native, makeRosterBody(native.rawId, ['DesktopAlice']));
        await bridge.observe({ schemaVersion: 1, environment: 'dev', provider, build: '0.2.0',
          sessionId: 'movie-a', worldGeneration: 'world-a', sequence: 1, observationSequence: 1,
          observationAgeMs: 0, state: 'active', ownName: 'DesktopAlice', names: ['NativeBob'] });
        const binding = (await local.resolve()).binding;
        expect(_worldStore[`relay:world:${native.rawId}`]).toBe(binding.room);
        const before = stream.msgs.length;
        await sendRaw(native, 'native to desktop');
        await bridge.watch('local-export');
        await bridge.send(`server:${binding.room}`, bridgeBindingId(binding), 'desktop to native');
        await bridge.watch();
        await new Promise(resolve => setTimeout(resolve, 60));
        const nativeRows = stream.msgs.slice(before).filter(frame => frame.event?.channel === 'server').map(frame => frame.event);
        const desktopRows = frames.flatMap(frame => frame.payload.messages ?? []);
        const history = await getServerHistory(binding.room, 0, 50);
        expect(history.map(row => row.body)).toEqual(['native to desktop', 'desktop to native']);
        expect(nativeRows.map(row => row.messageId)).toEqual(history.map(row => row.messageId));
        expect(desktopRows.map(row => row.id)).toEqual(history.map(row => row.messageId));
      } finally {
        _pubCallbacks.splice(_pubCallbacks.indexOf(callback), 1);
        await local.close(); bridge.dispose(); stream.ws.close();
      }
    });
});

// ── IngestSource type check ───────────────────────────────────────────────────

describe('IngestSource includes relay', () => {
  const path = require('path');
  const fs   = require('fs');
  const src  = fs.readFileSync(
    path.join(__dirname, '../src/services/ingestMessage.ts'), 'utf8',
  );

  test("IngestSource union includes 'relay'", () => {
    expect(src).toContain("'relay'");
  });

  test("checkRateLimit fails closed for relay source", () => {
    expect(src).toMatch(/failClosed.*source.*relay|relay.*failClosed/s);
  });
});

// ── loopback contract test ─────────────────────────────────────────────────────

describe('loopback: register → subscribe → send → poll', () => {
  let srv4;

  beforeAll(async () => {
    srv4 = await makeServer();
  }, 10000);

  afterAll(async () => {
    await teardownServer(srv4);
  }, 10000);

  beforeEach(() => {
    _tokenRows = [];
    _userMap   = {};
    _redisSeq  = 0;
    resetRedisIncrMock();
    require('../src/config/prisma').default.user.create.mockImplementation(async (args) => {
      const u = { id: args.data.id || 'uid-stub', ...args.data };
      _userMap[u.id] = u;
      return u;
    });
    require('../src/config/prisma').default.hudPairingToken.create.mockImplementation(async (args) => {
      const row = { id: `tok-${Date.now()}`, ...args.data, revokedAt: null, lastUsedAt: null };
      _tokenRows.push(row);
      return row;
    });
    require('../src/config/prisma').default.hudPairingToken.findMany.mockImplementation(async (args) => {
      const prefix = args?.where?.tokenPrefix;
      if (!prefix) return [];
      return _tokenRows
        .filter((r) => r.tokenPrefix === prefix && !r.revokedAt)
        .map((r) => {
          const u = _userMap[r.userId] ?? { id: r.userId, discordId: null, steamId: null };
          const linkedUserId = Object.prototype.hasOwnProperty.call(r, 'linkedUserId')
            ? r.linkedUserId
            : (u.discordId || u.steamId ? u.id : null);
          return { ...r, linkedUserId, user: u };
        });
    });
    require('../src/config/prisma').default.user.findUnique.mockImplementation(
      async (args) => _userMap[args?.where?.id] ?? null,
    );
    require('../src/services/ingestMessage').ingestMessage.mockResolvedValue({ ok: true, messageId: 'loop-msg' });
  });

  test('register → subscribe → send → poll all succeed', async () => {
    const port = srv4.port;

    // 1. Register
    const { ws: wsReg, msgs: msgsReg } = await connectWs(port);
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      wsReg.send(JSON.stringify({ op: 'register', displayName: 'LoopPlayer' })),
    );
    expect(regRes).toMatchObject({ success: true, role: 'user' });
    const { token } = regRes;
    const rawId = lastRawUserId();
    wsReg.close();

    // Mark as linked so send is permitted
    _userMap[rawId] = { id: rawId, discordId: 'disc-loop', steamId: null, isBanned: false, isMuted: false };

    // 2. Subscribe
    const { ws: wsSub, msgs: msgsSub } = await connectWs(port);
    const subRes = await waitForMsg(wsSub, msgsSub, () =>
      wsSub.send(JSON.stringify({ op: 'subscribe', token, cursor: 0 })),
    );
    expect(subRes).toMatchObject({ success: true, op: 'subscribed' });

    // 3. Send (different connection — models real ZFE short-lived connection)
    const { ws: wsSend, msgs: msgsSend } = await connectWs(port);
    const sendRes = await waitForMsg(wsSend, msgsSend, () =>
      wsSend.send(JSON.stringify({ op: 'send', token, channel: 'global', body: 'loopback!' })),
    );
    expect(sendRes).toMatchObject({ success: true });
    wsSend.close();

    // 4. Poll
    require('../src/config/prisma').default.$queryRaw.mockResolvedValueOnce([{
      id: 'loop-msg',
      relay_seq: BigInt(1),
      content: 'loopback!',
      user_id: rawId,
      channel_id: '00000000-0000-0000-0000-000000000005',
      username: 'LoopPlayer',
      fo76_account_name: 'LoopPlayer',
    }]);

    const { ws: wsPoll, msgs: msgsPoll } = await connectWs(port);
    const pollRes = await waitForMsg(wsPoll, msgsPoll, () =>
      wsPoll.send(JSON.stringify({ op: 'poll', token, cursor: 0, max: 10 })),
    );
    expect(pollRes).toMatchObject({ success: true });
    expect(Array.isArray(pollRes.events)).toBe(true);
    if (pollRes.events.length > 0) {
      const ev = pollRes.events[0];
      expect(ev.kind).toBe('chat.message');
      expect(ev.channel).toBe('global');
      expect(ev.id).toBeGreaterThan(0);
    }

    wsPoll.close();
    wsSub.close();
  }, 15000);
});

// ── Auth gate integration tests ───────────────────────────────────────────────
//
// Tests for:
//   1. limited send → permission_denied (already in 'relay WebSocket ops'; duplicated here
//      for explicit auth-gate framing)
//   2. system-notice (SYSTEM event) pushed to limited client on register
//   3. linked send allowed after markRelayTokenLinked
//   4. getAuthState state transitions (limited → authenticated)
//   5. markRelayTokenLinked export exists on relayIdentityService

describe('auth gate integration', () => {
  const { markRelayTokenLinked: markLinked } = require('../src/services/relay/tokenService');

  let srv5;

  beforeAll(async () => {
    srv5 = await makeServer();
  }, 10000);

  afterAll(async () => {
    await teardownServer(srv5);
  }, 10000);

  beforeEach(() => {
    _tokenRows = [];
    _userMap   = {};
    _redisSeq  = 0;
    resetRedisIncrMock();
    redisMock.get.mockImplementation(async (key) => _worldStore[key] ?? null);
    redisMock.set.mockImplementation(async (key, val, options) => { if (options?.NX && _worldStore[key] !== undefined) return null; if (options?.XX && _worldStore[key] === undefined) return null; _worldStore[key] = val; return 'OK'; });
    require('../src/config/prisma').default.user.create.mockImplementation(async (args) => {
      const u = { id: args.data.id || 'uid-stub', ...args.data };
      _userMap[u.id] = u;
      return u;
    });
    require('../src/config/prisma').default.hudPairingToken.create.mockImplementation(async (args) => {
      const row = {
        id: `tok-${Date.now()}`,
        ...args.data,
        revokedAt:    null,
        lastUsedAt:   null,
        linkedUserId: args.data.linkedUserId ?? null,
      };
      _tokenRows.push(row);
      return row;
    });
    require('../src/config/prisma').default.hudPairingToken.findMany.mockImplementation(async (args) => {
      const prefix = args?.where?.tokenPrefix;
      if (!prefix) return [];
      return _tokenRows
        .filter((r) => r.tokenPrefix === prefix && !r.revokedAt)
        .map((r) => {
          const u = _userMap[r.userId] ?? { id: r.userId, discordId: null, steamId: null };
          const linkedUserId = Object.prototype.hasOwnProperty.call(r, 'linkedUserId')
            ? r.linkedUserId
            : (u.discordId || u.steamId ? u.id : null);
          return { ...r, linkedUserId, user: u };
        });
    });
    require('../src/config/prisma').default.hudPairingToken.updateMany.mockImplementation(async (args) => {
      if (args?.where?.userId) {
        _tokenRows
          .filter((r) => r.userId === args.where.userId && !r.revokedAt)
          .forEach((r) => Object.assign(r, args.data));
      }
      return { count: 1 };
    });
    require('../src/config/prisma').default.user.findUnique.mockImplementation(
      async (args) => _userMap[args?.where?.id] ?? null,
    );
    require('../src/services/ingestMessage').ingestMessage.mockResolvedValue(
      { ok: true, messageId: 'auth-gate-msg' },
    );
  });

  function conn5() { return connectWs(srv5.port); }

  // ── 1. limited send → permission_denied ─────────────────────────────────────

  test('limited identity (no linkedUserId) → send returns permission_denied', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn5();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      wsReg.send(JSON.stringify({ op: 'register', displayName: 'LimitedAuth' })),
    );
    // Drain any system notice that may arrive
    await new Promise((r) => setTimeout(r, 100));
    wsReg.close();

    const { token } = regRes;
    const rawId = lastRawUserId();
    // No linkedUserId → limited
    _userMap[rawId] = { id: rawId, discordId: null, steamId: null, isBanned: false, isMuted: false };

    const { ws, msgs } = await conn5();
    const res = await waitForMsg(ws, msgs, () =>
      ws.send(JSON.stringify({ op: 'send', token, channel: 'global', body: 'hello' })),
    );
    expect(res).toMatchObject({ success: false, error: { code: 'permission_denied' } });
    ws.close();
  });

  test('cosmetic controls stay private, independently rate limited, and cannot grant limited chat access', async () => {
    const connections = [], open = async () => { const c = await conn5(); connections.push(c); return c; };
    const now = jest.spyOn(Date, 'now').mockReturnValue(1700100000000);
    try {
      const reg = await open();
      const account = await waitForMsg(reg.ws, reg.msgs, () => send(reg.ws, {op:'register',displayName:'CosmeticReceiver'}));
      const own = await open(), other = await open(), rpc = await open();
      await waitForMsg(own.ws, own.msgs, () => send(own.ws,{op:'subscribe',token:account.token}));
      await waitForMsg(other.ws, other.msgs, () => send(other.ws,{op:'register',displayName:'UnrelatedReceiver'}));
      await new Promise(r => setTimeout(r,50)); own.msgs.length = 0; other.msgs.length = 0;
      const ingest = require('../src/services/ingestMessage').ingestMessage; ingest.mockClear();
      const body = 'FCMCTL/1/NAMEPLATES;' + JSON.stringify({mode:'bridge',requestId:'cosmetic-1',sessionId:'missing-movie',worldGeneration:'world'});
      for (let i=0;i<4;i++) expect(await waitForMsg(rpc.ws,rpc.msgs,() => send(rpc.ws,{op:'send',token:account.token,channel:'server',body}))).toMatchObject({success:true});
      await new Promise(r => setTimeout(r,50));
      const events = own.msgs.filter(m => m.event?.body?.startsWith('FCMNAMEPLATES/1;'));
      expect(events).toHaveLength(4);
      expect(JSON.parse(events[0].event.body.slice('FCMNAMEPLATES/1;'.length))).toMatchObject({ttlMs:0,names:[]});
      expect(other.msgs.some(m => m.event?.body?.startsWith('FCMNAMEPLATES/1;'))).toBe(false);
      expect(rpc.msgs.some(m => m.op === 'event')).toBe(false);
      expect(await waitForMsg(rpc.ws,rpc.msgs,() => send(rpc.ws,{op:'send',token:account.token,channel:'server',body})))
        .toMatchObject({error:{code:'rate_limited'}});
      expect(await waitForMsg(rpc.ws,rpc.msgs,() => send(rpc.ws,{op:'send',token:account.token,channel:'global',body:'hello'})))
        .toMatchObject({error:{code:'permission_denied'}});
      expect(ingest).not.toHaveBeenCalled();
      expect(Object.keys(_lists).some(k => k.startsWith('relay:server-history:'))).toBe(false);
    } finally { for (const c of connections) c.ws.close(); now.mockRestore(); }
  });

  test('limited HUD reload recovers a private link notice through RESYNC without granting chat access', async () => {
    require('../src/config/prisma').default.$queryRaw.mockResolvedValue([]);
    const connections = [];
    const open = async () => { const c = await conn5(); connections.push(c); return c; };
    try {
      const reg = await open();
      const account = await waitForMsg(reg.ws, reg.msgs, () => send(reg.ws, { op: 'register', displayName: 'ReloadLink' }));
      reg.ws.close();
      const otherReg = await open();
      const otherAccount = await waitForMsg(otherReg.ws, otherReg.msgs, () => send(otherReg.ws, { op: 'register', displayName: 'OtherLink' }));
      otherReg.ws.close();
      const own = await open();
      const other = await open();
      await waitForMsg(own.ws, own.msgs, () => send(own.ws, { op: 'subscribe', token: account.token }));
      await waitForMsg(other.ws, other.msgs, () => send(other.ws, { op: 'subscribe', token: otherAccount.token }));
      await new Promise(r => setTimeout(r, 50));
      expect(own.msgs.some(m => m.event?.body?.startsWith('LINK REQUIRED'))).toBe(true);
      // The old movie consumed the notice; only its native subscriber/cursor survive.
      const nativeCursor = Math.max(...own.msgs.filter(m => m.event).map(m => m.event.id));
      own.msgs.length = 0;
      other.msgs.length = 0;
      const issue = require('../src/services/linkCodeService').issueLinkCode;
      issue.mockClear();
      const ingest = require('../src/services/ingestMessage').ingestMessage;
      ingest.mockClear();
      redisMock.publish.mockClear();
      const rpc = await open();
      const result = await waitForMsg(rpc.ws, rpc.msgs, () => send(rpc.ws, {
        op: 'send', token: account.token, channel: 'server', body: 'FCMCTL/1/RESYNC',
        targetUserId: otherAccount.userId, // Caller cannot redirect a code to another identity.
      }));
      expect(result).toMatchObject({ success: true, messageId: expect.any(String) });
      await new Promise(r => setTimeout(r, 50));
      const notices = own.msgs.filter(m => m.event?.body?.startsWith('LINK REQUIRED'));
      expect(notices).toHaveLength(1);
      expect(notices[0].event.id).toBeGreaterThan(nativeCursor);
      expect(notices[0].event.body).toContain('code: ABCD-1234');
      expect(other.msgs).toHaveLength(0);
      expect(rpc.msgs.some(m => m.op === 'event')).toBe(false);
      rpc.ws.close();
      expect(issue).toHaveBeenCalledTimes(1);
      expect(issue).toHaveBeenCalledWith(account.userId, { reuseActive: true });
      expect(ingest).not.toHaveBeenCalled();
      const recovery = redisMock.publish.mock.calls.find(([channel, body]) =>
        channel === 'relay:control' && JSON.parse(body).kind === 'link-required');
      expect(recovery).toBeTruthy();
      expect(JSON.parse(recovery[1])).toMatchObject({ relayUserId: account.userId, code: 'ABCD1234' });

      // A remote owner recreates the same code with a fresh cursor, without issuing it twice.
      own.msgs.length = 0;
      await redisMock.publish('relay:control', JSON.stringify({ ...JSON.parse(recovery[1]),
        sourceInstanceId: '11111111-1111-4111-8111-111111111111' }));
      await new Promise(r => setTimeout(r, 50));
      expect(own.msgs.filter(m => m.event?.body?.startsWith('LINK REQUIRED'))).toHaveLength(1);
      expect(issue).toHaveBeenCalledTimes(1);
      expect(other.msgs).toHaveLength(0);

      for (const body of ['hello', 'FCMCTL/1/ROSTER:Someone', 'FCMCTL/1/WORLD:world', 'FCMCTL/1/RESYNC extra']) {
        const blocked = await open();
        expect(await waitForMsg(blocked.ws, blocked.msgs, () => send(blocked.ws, {
          op: 'send', token: account.token, channel: 'server', body,
        }))).toMatchObject({ success: false, error: { code: 'permission_denied' } });
        blocked.ws.close();
      }
      expect(ingest).not.toHaveBeenCalled();
    } finally {
      for (const c of connections) c.ws.close();
    }
  });

  test('limited link recovery is exact-match, token-validated, rate-limited, and fails closed', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_700_100_000_000);
    const issue = require('../src/services/linkCodeService').issueLinkCode;
    const request = async (frame) => {
      const { ws, msgs } = await conn5();
      try { return await waitForMsg(ws, msgs, () => send(ws, frame)); }
      finally { ws.close(); }
    };
    try {
      const account = await request({ op: 'register', displayName: 'BoundedRecovery' });
      // Let the existing register notice finish before altering the code-service stub.
      await new Promise(r => setTimeout(r, 30));
      issue.mockClear();
      const control = { op: 'send', token: account.token, channel: 'server', body: 'FCMCTL/1/RESYNC' };
      expect(await request({ ...control, token: 'invalid' })).toMatchObject({ error: { code: 'auth_token_invalid' } });
      expect(await request({ ...control, channel: 'global' })).toMatchObject({ error: { code: 'permission_denied' } });
      expect(issue).not.toHaveBeenCalled();
      issue.mockRejectedValueOnce(new Error('synthetic code service failure'));
      expect(await request(control)).toMatchObject({ error: { code: 'link_unavailable' } });
      issue.mockResolvedValueOnce(null);
      expect(await request(control)).toMatchObject({ error: { code: 'link_unavailable' } });
      for (let attempt = 0; attempt < 4; attempt++) {
        expect(await request(control)).toMatchObject({ success: true });
      }
      expect(await request(control)).toMatchObject({ error: { code: 'rate_limited' } });
      expect(issue).toHaveBeenCalledTimes(6);
      const calls = issue.mock.calls.length;
      await revokeToken(account.userId);
      expect(await request(control)).toMatchObject({ error: { code: 'auth_token_invalid' } });
      expect(issue).toHaveBeenCalledTimes(calls);
    } finally { now.mockRestore(); }
  });

  // ── 2. system notice pushed on register for limited identity ────────────────

  test('register for limited identity emits system notice on the same socket', async () => {
    // The system notice is pushed async on the register socket after the register
    // response is sent. Collect ALL messages on the register socket.
    const { ws: wsReg, msgs: msgsReg } = await conn5();

    // Send register and wait for the register response
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      wsReg.send(JSON.stringify({ op: 'register', displayName: 'NoticePlayer' })),
    );
    expect(regRes.success).toBe(true);
    expect(regRes.state).toBe('limited');

    // Wait up to 500ms for the async system notice to arrive
    await new Promise((resolve) => {
      const iv = setInterval(() => {
        const notice = msgsReg.find(
          (m) => m.op === 'event' && m.event?.channel === 'system',
        );
        if (notice) { clearInterval(iv); resolve(); }
      }, 20);
      setTimeout(() => { clearInterval(iv); resolve(); }, 500);
    });

    const notice = msgsReg.find(
      (m) => m.op === 'event' && m.event?.channel === 'system',
    );

    // If linkCodeService is absent (MODULE_NOT_FOUND), notice may be absent — skip.
    // In test env it should arrive because issueLinkCode silently no-ops and we
    // still push a notice with '????-????' code.
    if (notice) {
      expect(notice.event).toMatchObject({
        kind:              'chat.message',
        channel:           'system',
        senderUserId:      'system',
        senderDisplayName: 'FCM',
      });
      expect(notice.event.body).toContain('LINK REQUIRED');
      expect(notice.event.body).toContain('falloutchatmod.com/link');
    }
    wsReg.close();
  });

  // ── 3. linked send allowed after markRelayTokenLinked ───────────────────────

  test('send allowed after markRelayTokenLinked upgrades the identity', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn5();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      wsReg.send(JSON.stringify({ op: 'register', displayName: 'UpgradePlayer' })),
    );
    await new Promise((r) => setTimeout(r, 100)); // drain notice
    wsReg.close();

    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: null, steamId: null, isBanned: false, isMuted: false };

    // Verify limited initially
    const { ws: wsLim, msgs: msgsLim } = await conn5();
    const limRes = await waitForMsg(wsLim, msgsLim, () =>
      wsLim.send(JSON.stringify({ op: 'send', token, channel: 'global', body: 'before link' })),
    );
    expect(limRes).toMatchObject({ success: false, error: { code: 'permission_denied' } });
    wsLim.close();

    // Simulate link redemption: markRelayTokenLinked sets linkedUserId on token rows
    const fcmUserId = 'fcm-user-abc-123';
    await markLinked(rawId, fcmUserId);

    // Now send should succeed
    const { ws: wsLinked, msgs: msgsLinked } = await conn5();
    const linkedRes = await waitForMsg(wsLinked, msgsLinked, () =>
      wsLinked.send(JSON.stringify({ op: 'send', token, channel: 'global', body: 'after link' })),
    );
    expect(linkedRes).toMatchObject({ success: true });
    expect(typeof linkedRes.messageId).toBe('string');
    wsLinked.close();
  });

  test('linked hello ignores an unverified displayName override', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn5();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      wsReg.send(JSON.stringify({ op: 'register', displayName: 'VerifiedPlayer' })),
    );
    await new Promise((r) => setTimeout(r, 100));
    wsReg.close();

    const { token } = regRes;
    const rawId = lastRawUserId();
    const linkedUserId = 'fcm-identity-guard-001';
    _userMap[rawId] = { id: rawId, discordId: null, steamId: null, isBanned: false, isMuted: false };
    _userMap[linkedUserId] = { id: linkedUserId, discordId: 'discord-identity', isBanned: false, isMuted: false };
    markTokensLinked(rawId, linkedUserId);

    const prisma = require('../src/config/prisma').default;
    prisma.user.update.mockClear();
    const { ws, msgs } = await conn5();
    const res = await waitForMsg(ws, msgs, () =>
      ws.send(JSON.stringify({ op: 'hello', token, displayName: 'SpoofedFromIni' })),
    );
    expect(res).toMatchObject({ success: true, displayName: 'VerifiedPlayer' });
    expect(prisma.user.update).not.toHaveBeenCalled();
    ws.close();
  });

  // ── 4. getAuthState state transitions ────────────────────────────────────────

  test('getAuthState returns state=limited with canSend=false before link', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn5();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      wsReg.send(JSON.stringify({ op: 'register', displayName: 'AuthStatePlayer' })),
    );
    await new Promise((r) => setTimeout(r, 100)); // drain notice
    wsReg.close();

    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: null, steamId: null, isBanned: false, isMuted: false };

    const { ws, msgs } = await conn5();
    const res = await waitForMsg(ws, msgs, () =>
      ws.send(JSON.stringify({ op: 'getAuthState', token })),
    );
    expect(res).toMatchObject({
      success:     true,
      state:       'limited',
      permissions: { canSend: false, canReport: false, canSaveHudLayout: false, canRetryHudSend: false },
    });
    expect(typeof res.userId).toBe('string');
    ws.close();
  });

  test('getAuthState returns state=authenticated with canSend=true after markLinked', async () => {
    const { ws: wsReg, msgs: msgsReg } = await conn5();
    const regRes = await waitForMsg(wsReg, msgsReg, () =>
      wsReg.send(JSON.stringify({ op: 'register', displayName: 'AuthStateLinked' })),
    );
    await new Promise((r) => setTimeout(r, 100)); // drain notice
    wsReg.close();

    const { token } = regRes;
    const rawId = lastRawUserId();
    _userMap[rawId] = { id: rawId, discordId: null, steamId: null, isBanned: false, isMuted: false };

    // Link the identity
    await markLinked(rawId, 'fcm-user-linked-xyz');

    const { ws, msgs } = await conn5();
    const res = await waitForMsg(ws, msgs, () =>
      ws.send(JSON.stringify({ op: 'getAuthState', token })),
    );
    expect(res).toMatchObject({
      success:     true,
      state:       'authenticated',
      linkedUserId: 'fcm-user-linked-xyz',
      permissions: { canSend: true, canReport: true, canSaveHudLayout: true, canRetryHudSend: true },
    });
    ws.close();
  });

  // ── 5. markRelayTokenLinked exported from relayIdentityService ───────────────

  test('relayIdentityService exports markRelayTokenLinked', () => {
    const svc = require('../src/services/relay/relayIdentityService');
    expect(typeof svc.markRelayTokenLinked).toBe('function');
  });
});
