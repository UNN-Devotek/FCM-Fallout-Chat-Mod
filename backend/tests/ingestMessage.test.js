jest.mock('../src/services/chatSlowmodeService', () => ({ ...jest.requireActual('../src/services/chatSlowmodeService'), checkChatSlowmode: jest.fn(async () => ({ allowed: true, remaining: 2, retryAfterMs: 0 })) }));
'use strict';
/**
 * Unit tests for ingestMessage (backend/src/services/ingestMessage.ts).
 *
 * Strategy: mock all heavy deps (prisma, redis, automod, discordService,
 * messageQueue, broadcast) and call ingestMessage() directly.
 *
 * Coverage:
 *  - Happy path: ok=true, persistence completes before broadcast, relayToDiscord called
 *  - Muted user (isMuted=true): returns { ok: false, reason: 'muted' }
 *  - Expired mute auto-lifted: proceeds normally
 *  - Rate-limit exceeded: returns rate-limited
 *  - Content too long (>500): returns invalid-content
 *  - Empty content: returns invalid-content
 *  - Invalid channelId (not UUID): returns invalid-channel
 *  - Channel not found: returns channel-not-found
 *  - Automod blocks: returns automod
 *  - Slash command from relay source: returns slash-command-dropped
 *  - Slash command from ws source: NOT dropped (handled by WS path)
 */

// ── Mock all heavy external deps before any require of server code ─────────────

jest.mock('../src/config/database', () => ({
  healthCheck: jest.fn().mockResolvedValue(true),
  query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
  withTransaction: jest.fn().mockImplementation(async (cb) =>
    cb({ query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }) }),
  ),
  pool: { on: jest.fn() },
}));

jest.mock('../src/config/redis', () => ({
  getRedisClient: jest.fn().mockResolvedValue({
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue('OK'),
    del: jest.fn().mockResolvedValue(1),
    ping: jest.fn().mockResolvedValue('PONG'),
    connect: jest.fn().mockResolvedValue(undefined),
    on: jest.fn(),
    incr: jest.fn().mockResolvedValue(1),
    expire: jest.fn().mockResolvedValue(1),
    zRemRangeByScore: jest.fn().mockResolvedValue(0),
    zAdd: jest.fn().mockResolvedValue(1),
    zCard: jest.fn().mockResolvedValue(1),
    multi: jest.fn().mockReturnValue({
      zRemRangeByScore: jest.fn().mockReturnThis(),
      zAdd: jest.fn().mockReturnThis(),
      zCard: jest.fn().mockReturnThis(),
      expire: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([0, 1, 1, 1]),
    }),
  }),
  healthCheck: jest.fn().mockResolvedValue(true),
  client: { on: jest.fn(), ping: jest.fn().mockResolvedValue('PONG'), isOpen: true },
  subscriberClient: { on: jest.fn(), isOpen: true },
}));

jest.mock('rate-limit-redis', () => ({
  RedisStore: jest.fn().mockImplementation(() => ({
    init: jest.fn().mockResolvedValue(undefined),
    increment: jest.fn().mockResolvedValue({ totalHits: 1, resetTime: new Date() }),
  })),
}));

jest.mock('../src/config/prisma', () => require('./setup/prisma-stub'));

jest.mock('../src/services/discordService', () => ({
  start: jest.fn().mockResolvedValue(undefined),
  setBroadcast: jest.fn(),
  getStatus: jest.fn().mockReturnValue('disconnected'),
  relayToDiscord: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../src/services/cosmetics/cosmeticsService', () => ({
  attachCosmetics: jest.fn(async (payload) => payload),
}));

jest.mock('../src/queues/messagePersist', () => ({
  add: jest.fn().mockResolvedValue({}),
  process: jest.fn(),
  on: jest.fn(),
}));

jest.mock('../src/services/autoModEngine', () => ({
  engineEvaluate: jest.fn().mockResolvedValue({ block: false, matches: [] }),
}));

jest.mock('../src/services/autoModService', () => ({
  shadowMute: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../src/services/messageService', () => ({
  persistMessage: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../src/websocket/handlers', () => ({
  broadcast: jest.fn(),
  resolveDisplayName: jest.fn((u) => u.username || 'Wanderer'),
}));

jest.mock('../src/controllers/healthController', () => ({
  incrementMessageCount: jest.fn(),
  setFullscreenStatus: jest.fn(),
  removeFullscreenClient: jest.fn(),
}));

// ── Imports ───────────────────────────────────────────────────────────────────

const { ingestMessage, _clearIngestCaches } = require('../src/services/ingestMessage');
const prismaStub = require('./setup/prisma-stub').default;
const { broadcast } = require('../src/websocket/handlers');
const { relayToDiscord } = require('../src/services/discordService');
const messageQueue = require('../src/queues/messagePersist');
const { engineEvaluate } = require('../src/services/autoModEngine');
const { getRedisClient } = require('../src/config/redis');
const { attachCosmetics } = require('../src/services/cosmetics/cosmeticsService');

// ── Helpers ───────────────────────────────────────────────────────────────────

const VALID_CHANNEL_ID = '11111111-1111-1111-1111-111111111111';
const BASE_USER = {
  isMuted: false,
  muteExpiresAt: null,
  username: 'VaultEller',
  discordUsername: null,
  discordDisplayName: null,
};

/** Reset all mocks between tests. */
beforeEach(() => {
  jest.clearAllMocks();
  // Clear module-level channel caches to prevent cross-test cache leakage.
  _clearIngestCaches();

  // Default: user exists, not muted, channel is valid and is a leaf channel
  // (parentId !== null). The root container has parentId: null — tests that need
  // a container channel override this default explicitly.
  prismaStub.user.findUnique.mockResolvedValue(BASE_USER);
  prismaStub.channel.findFirst.mockResolvedValue({ id: VALID_CHANNEL_ID, name: 'General', parentId: '00000000-0000-0000-0000-000000000001' });

  // Default rate-limit multi: count = 1 (under limit of 5).
  getRedisClient.mockResolvedValue({
    // incr backs nextRelaySeq() — every ingested message assigns a relaySeq.
    incr: jest.fn().mockResolvedValue(1),
    multi: jest.fn().mockReturnValue({
      zRemRangeByScore: jest.fn().mockReturnThis(),
      zAdd: jest.fn().mockReturnThis(),
      zCard: jest.fn().mockReturnThis(),
      expire: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([0, 1, 1, 1]), // zCard result = 1
    }),
  });

  engineEvaluate.mockResolvedValue({ block: false, matches: [] });
  broadcast.mockReset();
  relayToDiscord.mockResolvedValue(undefined);
  attachCosmetics.mockImplementation(async (payload) => payload);
  messageQueue.add.mockResolvedValue({ finished: jest.fn().mockResolvedValue(undefined) });
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('ingestMessage — happy path', () => {
  it('broadcasts, queues, and relays to Discord on success', async () => {
    const result = await ingestMessage({
      userId: 'user-1',
      channelId: VALID_CHANNEL_ID,
      rawContent: 'Hello vault!',
      source: 'ws',
    });

    expect(result.ok).toBe(true);
    expect(result.messageId).toBeDefined();

    expect(engineEvaluate).toHaveBeenCalledWith('Hello vault!', VALID_CHANNEL_ID,
      expect.objectContaining({ id: 'user-1' }), { spamPolicy: 'shared-chat' });

    // broadcast called with a chat:message payload
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({
      type: 'chat:message',
      payload: expect.objectContaining({
        content: 'Hello vault!',
        channelId: VALID_CHANNEL_ID,
        source: 'ws',
      }),
    }));

    // Persistence queue
    expect(messageQueue.add).toHaveBeenCalledWith(expect.objectContaining({
      content: 'Hello vault!',
      userId: 'user-1',
      channelId: VALID_CHANNEL_ID,
      source: 'ws',
    }));

    // Discord relay
    expect(relayToDiscord).toHaveBeenCalledWith(
      VALID_CHANNEL_ID,
      expect.any(String),
      'Hello vault!',
      expect.any(String),
      undefined,
      undefined,
      result.messageId,
      undefined,
      messageQueue.add.mock.calls[0][0].createdAt,
    );
  });

  it('passes the server-resolved supporter identity to the Discord relay', async () => {
    attachCosmetics.mockImplementation(async (payload) => {
      payload.badges = ['overseer'];
      payload.starColor = '#FD4DA6';
      return payload;
    });

    const result = await ingestMessage({
      userId: 'supporter-user',
      channelId: VALID_CHANNEL_ID,
      rawContent: 'supporter from HUD',
      source: 'ws',
    });

    expect(relayToDiscord).toHaveBeenCalledWith(
      VALID_CHANNEL_ID,
      expect.any(String),
      'supporter from HUD',
      expect.any(String),
      undefined,
      undefined,
      result.messageId,
      { badges: ['overseer'] },
      messageQueue.add.mock.calls[0][0].createdAt,
    );
  });

  it('passes the server-resolved guild tag to the Discord relay', async () => {
    attachCosmetics.mockImplementation(async (payload) => {
      payload.badges = ['supporter'];
      payload.guildTag = 'ABC';
      payload.guildColor = '#00C8FF';
      return payload;
    });

    const result = await ingestMessage({
      userId: 'guild-user', channelId: VALID_CHANNEL_ID, rawContent: 'guild from HUD', source: 'ws',
    });

    expect(relayToDiscord).toHaveBeenCalledWith(
      VALID_CHANNEL_ID, expect.any(String), 'guild from HUD', expect.any(String), undefined, undefined,
      result.messageId, { badges: ['supporter'], guildTag: 'ABC' },
      messageQueue.add.mock.calls[0][0].createdAt,
    );
  });

  it('passes a guild tag without supporter badges to the Discord relay', async () => {
    attachCosmetics.mockImplementation(async (payload) => {
      payload.guildTag = 'R4D5';
      return payload;
    });

    const result = await ingestMessage({
      userId: 'guild-user', channelId: VALID_CHANNEL_ID, rawContent: 'guild only', source: 'ws',
    });

    expect(relayToDiscord.mock.calls[0][7]).toEqual({ guildTag: 'R4D5' });
    expect(relayToDiscord.mock.calls[0][6]).toBe(result.messageId);
  });

  it('does not broadcast until the persistence job has completed', async () => {
    let releasePersistence;
    const persistenceFinished = new Promise((resolve) => { releasePersistence = resolve; });
    messageQueue.add.mockResolvedValue({
      finished: jest.fn().mockReturnValue(persistenceFinished),
    });

    const sendPromise = ingestMessage({
      userId: 'user-before-persist',
      channelId: VALID_CHANNEL_ID,
      rawContent: 'persist first',
      source: 'ws',
    });

    while (messageQueue.add.mock.calls.length === 0) {
      await new Promise((resolve) => setImmediate(resolve));
    }

    expect(broadcast).not.toHaveBeenCalled();
    releasePersistence();
    await sendPromise;
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ type: 'chat:message' }));
  });

  it('works with source=ws too', async () => {
    const result = await ingestMessage({
      userId: 'user-2',
      channelId: VALID_CHANNEL_ID,
      rawContent: 'ws message',
      source: 'ws',
    });
    expect(result.ok).toBe(true);
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({
      payload: expect.objectContaining({ source: 'ws' }),
    }));
  });
});

describe('ingestMessage — relaySeq threading (relay source)', () => {
  it('threads a provided relaySeq into the broadcast payload AND the persist record', async () => {
    const result = await ingestMessage({
      userId: 'relay-user-1',
      channelId: VALID_CHANNEL_ID,
      rawContent: 'relay message',
      source: 'relay',
      relaySeq: 42,
    });

    expect(result.ok).toBe(true);

    // Broadcast payload carries relaySeq so the relay pub/sub subscriber forwards it.
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({
      type: 'chat:message',
      payload: expect.objectContaining({
        content: 'relay message',
        source: 'relay',
        relaySeq: 42,
      }),
    }));

    // Persist record carries relaySeq so messages.relay_seq is written
    // (poll/history filter on relay_seq IS NOT NULL).
    expect(messageQueue.add).toHaveBeenCalledWith(expect.objectContaining({
      content: 'relay message',
      source: 'relay',
      relaySeq: 42,
    }));
  });

  it('best-effort assigns a relaySeq for non-relay sources when Redis is healthy', async () => {
    // Ordinary chat participates in relay history when the cursor is available,
    // but cursor allocation is deliberately not a hard dependency.
    const result = await ingestMessage({
      userId: 'hud-user-1',
      channelId: VALID_CHANNEL_ID,
      rawContent: 'hud message',
      source: 'ws',
      // no relaySeq -> nextRelaySeq() assigns one
    });

    expect(result.ok).toBe(true);

    // Broadcast payload carries the optional cursor.
    const broadcastArg = broadcast.mock.calls[0][0];
    expect(broadcastArg.payload).toHaveProperty('relaySeq', 1);

    // Persist record carries the optional cursor.
    const recordArg = messageQueue.add.mock.calls[0][0];
    expect(recordArg).toHaveProperty('relaySeq', 1);
  });

  it('keeps ordinary chat available when optional cursor allocation fails', async () => {
    const rateRedis = {
      multi: jest.fn().mockReturnValue({
        zRemRangeByScore: jest.fn().mockReturnThis(),
        zAdd: jest.fn().mockReturnThis(),
        zCard: jest.fn().mockReturnThis(),
        expire: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([0, 1, 1, 1]),
      }),
    };
    const cursorRedis = {
      incr: jest.fn().mockRejectedValue(new Error('redis unavailable')),
    };
    getRedisClient
      .mockResolvedValueOnce(rateRedis)
      .mockResolvedValueOnce(cursorRedis);

    const result = await ingestMessage({
      userId: 'hud-user-redis-down',
      channelId: VALID_CHANNEL_ID,
      rawContent: 'still available',
      source: 'ws',
    });

    expect(result.ok).toBe(true);
    expect(broadcast.mock.calls[0][0].payload).not.toHaveProperty('relaySeq');
    expect(messageQueue.add.mock.calls[0][0]).not.toHaveProperty('relaySeq');
  });
});

describe('ingestMessage — mute checks', () => {
  it('returns muted when user isMuted=true (permanent)', async () => {
    prismaStub.user.findUnique.mockResolvedValue({ ...BASE_USER, isMuted: true, muteExpiresAt: null });
    const result = await ingestMessage({ userId: 'u', channelId: VALID_CHANNEL_ID, rawContent: 'hi', source: 'ws' });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('muted');
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('auto-lifts expired mute and proceeds', async () => {
    const expired = new Date(Date.now() - 1000).toISOString();
    prismaStub.user.findUnique.mockResolvedValue({ ...BASE_USER, isMuted: true, muteExpiresAt: expired });
    prismaStub.user.update.mockResolvedValue({ ...BASE_USER, isMuted: false });

    const result = await ingestMessage({ userId: 'u', channelId: VALID_CHANNEL_ID, rawContent: 'hi', source: 'ws' });
    expect(result.ok).toBe(true);
    expect(prismaStub.user.update).toHaveBeenCalled();
  });

});

describe('ingestMessage — rate limit', () => {
  it('returns rate-limited when Redis zCard > 5', async () => {
    getRedisClient.mockResolvedValue({
      multi: jest.fn().mockReturnValue({
        zRemRangeByScore: jest.fn().mockReturnThis(),
        zAdd: jest.fn().mockReturnThis(),
        zCard: jest.fn().mockReturnThis(),
        expire: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([0, 1, 6, 1]), // zCard = 6 > limit of 5
      }),
    });

    const result = await ingestMessage({ userId: 'u', channelId: VALID_CHANNEL_ID, rawContent: 'hi', source: 'ws' });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('rate-limited');
  });

  // Redis outage must fail closed for native relay and fail open for
  // authenticated web WS clients.
  describe('Redis error during rate-limit check', () => {
    beforeEach(() => {
      getRedisClient.mockResolvedValue({
        // ws fail-open path proceeds to nextRelaySeq(), which needs incr.
        incr: jest.fn().mockResolvedValue(1),
        multi: jest.fn().mockReturnValue({
          zRemRangeByScore: jest.fn().mockReturnThis(),
          zAdd: jest.fn().mockReturnThis(),
          zCard: jest.fn().mockReturnThis(),
          expire: jest.fn().mockReturnThis(),
          exec: jest.fn().mockRejectedValue(new Error('redis down')),
        }),
      });
    });

    it('fails CLOSED for relay source (returns rate-limited)', async () => {
      const result = await ingestMessage({ userId: 'u', channelId: VALID_CHANNEL_ID, rawContent: 'hi', source: 'relay' });
      expect(result.ok).toBe(false);
      expect(result.reason).toBe('rate-limited');
    });

    it('fails OPEN for ws source (message passes)', async () => {
      const result = await ingestMessage({ userId: 'u', channelId: VALID_CHANNEL_ID, rawContent: 'hi', source: 'ws' });
      expect(result.ok).toBe(true);
    });
  });
});

describe('ingestMessage — content validation', () => {
  it('rejects empty content', async () => {
    const result = await ingestMessage({ userId: 'u', channelId: VALID_CHANNEL_ID, rawContent: '   ', source: 'ws' });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('invalid-content');
  });

  it('rejects content > 500 chars', async () => {
    const result = await ingestMessage({ userId: 'u', channelId: VALID_CHANNEL_ID, rawContent: 'x'.repeat(501), source: 'ws' });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('invalid-content');
  });

  it('accepts exactly 500 chars', async () => {
    const result = await ingestMessage({ userId: 'u', channelId: VALID_CHANNEL_ID, rawContent: 'x'.repeat(500), source: 'ws' });
    expect(result.ok).toBe(true);
  });

  it('rejects non-UUID channelId', async () => {
    const result = await ingestMessage({ userId: 'u', channelId: 'not-a-uuid', rawContent: 'hi', source: 'ws' });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('invalid-channel');
  });
});

describe('ingestMessage — channel not found', () => {
  it('returns channel-not-found when channel does not exist', async () => {
    prismaStub.channel.findFirst.mockResolvedValue(null);
    const result = await ingestMessage({ userId: 'u', channelId: VALID_CHANNEL_ID, rawContent: 'hi', source: 'ws' });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('channel-not-found');
  });
});

describe('ingestMessage — automod', () => {
  it('returns automod when engine blocks', async () => {
    engineEvaluate.mockResolvedValue({ block: true, matches: ['badword'], customMessage: 'Blocked.' });
    const result = await ingestMessage({ userId: 'u', channelId: VALID_CHANNEL_ID, rawContent: 'badword', source: 'ws' });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('automod');
    expect(broadcast).not.toHaveBeenCalled();
  });
});

describe('ingestMessage — slash command handling', () => {
  it('drops slash command from the chat.v1 relay source', async () => {
    const result = await ingestMessage({
      userId: 'relay-user',
      channelId: VALID_CHANNEL_ID,
      rawContent: '/not-a-hud-command',
      source: 'relay',
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('slash-command-dropped');
    expect(prismaStub.user.findUnique).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('does NOT drop slash command from ws source (WS handler owns that)', async () => {
    const result = await ingestMessage({ userId: 'u', channelId: VALID_CHANNEL_ID, rawContent: '/wiki Nuka-Cola', source: 'ws' });
    // WS slash commands fall through to broadcast (they pass the governance pipeline)
    // Only the WS handler intercepts them; ingestMessage should not block them.
    // The test just confirms ingestMessage doesn't return slash-command-dropped for ws.
    expect(result.reason).not.toBe('slash-command-dropped');
  });
});


describe('shared chat slowmode', () => {
  test.each(['ws', 'relay', 'mcp'])('%s rejection occurs before persistence, broadcast or Discord relay', async source => {
    const { checkChatSlowmode } = require('../src/services/chatSlowmodeService');
    checkChatSlowmode.mockResolvedValueOnce({ allowed: false, remaining: 0, retryAfterMs: 35000 });
    prismaStub.user.findUnique.mockResolvedValue({ ...BASE_USER, discordId: 'linked-discord' });
    const result = await ingestMessage({ userId: 'account', channelId: VALID_CHANNEL_ID, rawContent: 'hello', source });
    expect(result).toEqual({ ok: false, reason: 'rate-limited', retryAfterMs: 35000 });
    expect(checkChatSlowmode).toHaveBeenLastCalledWith({ id: 'account', discordId: 'linked-discord' });
    expect(messageQueue.add).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
    expect(relayToDiscord).not.toHaveBeenCalled();
  });
});
