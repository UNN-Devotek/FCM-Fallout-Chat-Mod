import rateLimit, { MemoryStore } from 'express-rate-limit';
import type { Store, Options, IncrementResponse, ClientRateLimitInfo } from 'express-rate-limit';
import { runtimeRedisStore, frozenRateLimitStore } from '../runtime/rateLimitStore';
import { getRedisClient } from '../config/redis';
import { clientIp } from '../utils/clientIp';
import logger from '../config/logger';
import { runtime } from '../runtime';

// ── Dev-mode rate-limit bypass ────────────────────────────────────────────────
// A dev/test overlay relaunches constantly (each launch re-registers), tripping
// the strict register/auth limiters ("Too many registrations"). Two paths:
//
//  1. AUTOMATIC (zero-config): an UNPACKAGED overlay (app.isPackaged === false,
//     i.e. `electron .` / `npm start`) auto-sends `X-Overlay-Dev: 1`. We treat
//     such requests as dev and give them a HIGH-but-bounded cap (devCap()) rather
//     than a full skip — that header is self-asserted/spoofable, so a full skip
//     would let anyone bypass prod's register limit. A high cap is effectively
//     unlimited for a relaunch workflow while keeping abuse bounded.
//  2. SECURE FULL SKIP (opt-in): if DEV_RATELIMIT_BYPASS_TOKEN is set and the
//     request carries the matching `X-Dev-Bypass`, rate limiting is fully skipped.
//     Token-gated, so prod clients (no token) are unaffected.
const DEV_RATELIMIT_BYPASS_TOKEN = process.env.DEV_RATELIMIT_BYPASS_TOKEN || '';
function devBypassSkip(req: any): boolean {
  return !!DEV_RATELIMIT_BYPASS_TOKEN && req.headers['x-dev-bypass'] === DEV_RATELIMIT_BYPASS_TOKEN;
}
function isDevOverlay(req: any): boolean {
  return req.headers['x-overlay-dev'] === '1';
}
// Returns the dev cap if the request is from an unpackaged dev overlay, else the
// supplied normal cap. High enough that constant relaunch never trips it.
function devCap(req: any, normal: number, dev: number): number {
  return isDevOverlay(req) ? dev : normal;
}

/**
 * Global API allowance. The dev value is deliberately still bounded: the
 * X-Overlay-Dev header is convenient for an unpackaged test client but is not a
 * credential. It just prevents a local/dev overlay from exhausting its small
 * normal bucket while exercising a settings picker.
 */
function apiLimitCap(req: any): number {
  return devCap(req, req.headers['x-auth-token'] ? 100 : 500, req.headers['x-auth-token'] ? 500 : 1000);
}

// Shared Redis store -- ensures rate limit counts are consistent across multiple
// backend replicas (NFR-SCAL: Multi-instance readiness, Fix #9).
function makeRedisStore(prefix: string): Store {
  return runtimeRedisStore({
    prefix,
    sendCommand: async (...args: string[]) => {
      try {
        const client = await getRedisClient();
        return client.sendCommand(args);
      } catch (err) {
        // Redis is unavailable. We rethrow so express-rate-limit sees a store error.
        //
        // NOTE: express-rate-limit v8 does NOT auto-fall-back to in-memory here.
        // With the default `passOnStoreError: false`, a thrown store error
        // propagates to `next(err)` → the Express error handler → HTTP 500. So
        // for a plain-Redis limiter a Redis outage returns 500 (deny) on every
        // request through it, not an in-memory fallback. That is acceptable for
        // the non-security limiters, but the security-critical auth/registration
        // limiters instead use makeFailoverRedisStore() (below) so a transient
        // Redis blip degrades to a bounded per-process in-memory cap rather than
        // 500-ing all logins/registrations. Log once per store call.
        const logger = require('../config/logger');
        logger.warn({ err, prefix }, 'Rate limit Redis store unavailable');
        throw err;
      }
    },
  });
}

/**
 * FAIL-CLOSED-BUT-AVAILABLE store for the security-critical limiters (auth +
 * registration). This is the fix for the deferred security item "make the AUTH
 * and REGISTRATION rate limiters fail-CLOSED on a Redis outage."
 *
 * Problem: express-rate-limit v8 does NOT fall back to in-memory on a store
 * error. With the default `passOnStoreError: false`, a Redis outage makes the
 * plain-Redis store throw → `next(err)` → HTTP 500 on EVERY request, so a
 * transient Redis blip would 500 all logins and registrations (a DoS). The
 * opposite knob, `passOnStoreError: true`, would fail OPEN — unbounded allow —
 * which is unacceptable for auth/registration.
 *
 * Fix: this store wraps the shared RedisStore (primary) and, only when Redis
 * errors, transparently delegates to a per-process in-memory MemoryStore
 * (fallback). express-rate-limit still applies the SAME window + cap on top of
 * the returned hit count, so during an outage each backend process independently
 * enforces the configured limit (e.g. authLimiter 20/15min/IP). That is bounded
 * and conservative — it neither denies everyone (500) nor allows everyone.
 *
 * Scoped to auth + registration only; every other limiter keeps the plain
 * makeRedisStore() and its 500-on-outage behavior unchanged. The primary keeps
 * the same Redis `prefix`, so nothing else (e.g. the simUsers rl_auth: key
 * reset) is affected.
 */
class FailoverRedisStore implements Store {
  private readonly primary: Store;
  private readonly fallback: MemoryStore;
  private readonly prefixTag: string;
  private usingFallback = false;

  constructor(prefix: string) {
    this.primary = makeRedisStore(prefix);
    this.fallback = new MemoryStore();
    this.prefixTag = prefix;
  }

  init(options: Options): void {
    // Forward init to both so each knows windowMs. RedisStore.init returns a
    // promise; express-rate-limit does not await store.init, so we don't either.
    void Promise.resolve(this.primary.init?.(options)).catch(err => {
      logger.warn({ err, prefix: this.prefixTag }, 'Rate limit primary initialization unavailable');
    });
    this.fallback.init(options);
    runtime.registerProducer(`rate-limit-memory:${this.prefixTag}`, () => this.fallback.shutdown());
  }

  async increment(key: string): Promise<IncrementResponse> {
    try {
      const result = await this.primary.increment(key);
      if (this.usingFallback) {
        this.usingFallback = false;
        logger.info(
          { prefix: this.prefixTag },
          '[rateLimiter] Redis store recovered; resuming shared rate-limit counts',
        );
      }
      return result;
    } catch (err) {
      if (!this.usingFallback) {
        this.usingFallback = true;
        logger.warn(
          { err, prefix: this.prefixTag },
          '[rateLimiter] Redis unavailable for a security-critical limiter; ' +
            'failing over to bounded per-process in-memory counts ' +
            '(fail-closed to a conservative cap, NOT fail-open)',
        );
      }
      return this.fallback.increment(key);
    }
  }

  async decrement(key: string): Promise<void> {
    try {
      await this.primary.decrement(key);
    } catch {
      await this.fallback.decrement(key);
    }
  }

  async resetKey(key: string): Promise<void> {
    try {
      await this.primary.resetKey(key);
    } catch {
      await this.fallback.resetKey(key);
    }
  }

  async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    try {
      return await this.primary.get?.(key);
    } catch {
      return this.fallback.get(key);
    }
  }
}

/**
 * Store factory for the security-critical auth + registration limiters — Redis
 * primary with a bounded per-process in-memory fallback on a Redis outage.
 */
function makeFailoverRedisStore(prefix: string): Store {
  return runtime.isFrozen() ? frozenRateLimitStore() : new FailoverRedisStore(prefix);
}

/**
 * SECURITY: rate-limit bucket key. Always the client IP, never a client-supplied
 * header. Several of these limiters run on unauthenticated code paths (the global
 * `/api/` mount, `channelsLimiter`, `playerListLimiter` before `requireClientAuth`,
 * the public `/api/guilds/public` routes), so `x-auth-token` is attacker-controlled
 * and NOT yet validated when the limiter runs. Keying on it let a caller mint a fresh
 * bucket per request by rotating a random token, defeating the limit entirely. IP-only
 * matches the security-critical `authLimiter` / `debugReportLimiter` / registration keys.
 */
const ipKey = (req: any) => clientIp(req);

/**
 * REST API rate limiter: 100 req / 15 min per session token (authenticated)
 * or 500 req / 15 min per IP (unauthenticated).
 *
 * Skips `/api/player-list` — that route has its own dedicated limiter
 * (`playerListLimiter`) because the desktop client legitimately POSTs
 * every 5s during warm cadence.
 */
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: apiLimitCap,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  store: makeRedisStore('rl_api:'),
  // Skip endpoints that have their own dedicated limiter (player-list) or that
  // are read-mostly with their own caching and are called on every WS reconnect
  // / channels:refresh push. The channels endpoint has its own channelsLimiter
  // (500/15min/token) because it is called on every cold overlay start.
  skip: (req: any) => req.path?.startsWith('/player-list')
                   || req.path === '/channels'
                   || req.path?.startsWith('/channels/'),
  message: {
    type: 'https://fo76chat.app/errors/429',
    title: 'Too Many Requests',
    status: 429,
    detail: 'You have exceeded the rate limit. Please wait before retrying.',
  },
});

/**
 * Dedicated limiter for `GET /api/channels`: 500 req / 15 min per token.
 * Channels is fetched on every WS reconnect and every server-pushed
 * `channels:refresh`. The response is Redis-cached 30s, so DB load doesn't
 * scale with this cap.
 */
const channelsLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: (req: any) => (req.headers['x-auth-token'] ? 500 : 500),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  store: makeRedisStore('rl_chans:'),
  message: {
    type: 'https://fo76chat.app/errors/429',
    title: 'Too Many Requests',
    status: 429,
    detail: 'Channels rate limit exceeded.',
  },
});

/**
 * Dedicated limiter for `/api/player-list`: 30 req / min per session token.
 * The desktop scanner legitimately POSTs every 5s in warm cadence (12/min)
 * and faster during hot mode. 30/min gives 2.5x headroom for hot bursts plus
 * occasional ForceRefresh calls. Lower than this and `429s` block welcome
 * server-count messages on world join.
 */
const playerListLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  store: makeRedisStore('rl_plist:'),
  message: {
    type: 'https://fo76chat.app/errors/429',
    title: 'Too Many Requests',
    status: 429,
    detail: 'Player-list rate limit exceeded.',
  },
});

/**
 * Strict limiter for auth endpoints: 20 req / 15 min per IP.
 */
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  // 20/15min for real clients; 500/15min for an unpackaged dev overlay.
  max: (req: any) => devCap(req, 20, 500),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: any) => clientIp(req),
  skip: devBypassSkip, // secure full skip when a valid X-Dev-Bypass token is sent
  // Fail-CLOSED-but-available: on a Redis outage this limiter degrades to a
  // bounded per-process in-memory cap instead of 500-ing all logins.
  store: makeFailoverRedisStore('rl_auth:'),
  message: {
    type: 'https://fo76chat.app/errors/429',
    title: 'Too Many Requests',
    status: 429,
    detail: 'Too many authentication attempts. Please wait before retrying.',
  },
});

/**
 * Remote MCP OAuth is a four-request authorization-code flow (authorize,
 * Discord callback, consent, token) followed by periodic refreshes. Keeping
 * those requests in the general auth bucket made five retries exhaust the
 * entire 20-request login allowance. This dedicated bucket remains bounded
 * per IP while leaving enough room for complete flows and token rotation.
 */
function mcpOAuthLimitCap(req: any): number {
  return devCap(req, 120, 500);
}

const mcpOAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: mcpOAuthLimitCap,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  skip: devBypassSkip,
  store: makeFailoverRedisStore('rl_mcp_oauth:'),
  message: {
    type: 'https://fo76chat.app/errors/429',
    title: 'Too Many Requests',
    status: 429,
    detail: 'Too many MCP authorization attempts. Please wait before retrying.',
  },
});

function mcpTransportLimitCap(req: any): number {
  return devCap(req, 600, 2000);
}

/**
 * Per-address cap on `POST /mcp`, in front of the bearer-token check. Checking a
 * token costs a hash and a database lookup, and the per-grant limit in the
 * transport only applies once that check has passed, so without this an
 * unauthenticated caller could drive those lookups without bound. The cap is five
 * times the per-grant allowance (120/min) because hosted MCP clients share egress
 * addresses; it is a flood guard, not the working limit. The 429 body is JSON-RPC
 * shaped, like every other refusal on that endpoint.
 */
const mcpTransportLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: mcpTransportLimitCap,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  skip: devBypassSkip,
  store: makeFailoverRedisStore('rl_mcp_transport:'),
  message: { jsonrpc: '2.0', error: { code: -32003, message: 'Rate limit exceeded' }, id: null },
});

/**
 * Limiter for `/api/debug/overlay-report`: 10 req / min per IP. The endpoint is
 * authed via `X-App-Client-Key` but the key ships in every installed overlay,
 * so we still need a per-IP cap to prevent abusive clients from flooding Redis
 * storage (Fix #10).
 */
const debugReportLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: any) => clientIp(req),
  store: makeRedisStore('rl_dbgrpt:'),
  message: {
    type: 'https://fo76chat.app/errors/429',
    title: 'Too Many Requests',
    status: 429,
    detail: 'Debug report rate limit exceeded.',
  },
});

/**
 * Strict limiter for new-account registration (finding #1 + reconnect-churn fix).
 *
 * Key strategy: key by `installToken` (req.body.installToken) when present,
 * falling back to `clientIp`. This means each physical device gets its own
 * bucket rather than sharing one with every other device behind the same NAT.
 * Shared-NAT users (e.g. college dorms, office networks) and reconnect churn
 * (overlay hide→show → re-register) no longer exhaust a shared IP budget.
 *
 * Abuse bound: a secondary generous per-IP guard (30/min/IP, see
 * registerIpFloodLimiter below) applied in the route layer alongside this one
 * stops token-rotation spam. The authLimiter (20/15min/IP) and WS per-IP conn
 * cap provide additional upstream bounds.
 */
const registerLimiter = rateLimit({
  windowMs: 60 * 1000,
  // 10/min per install token — reconnect churn from alt-tab / Delete-to-tray
  // can easily hit 3/min in normal gameplay; 10/min leaves headroom.
  max: (req: any) => devCap(req, 10, 60),
  standardHeaders: true,
  legacyHeaders: false,
  // Key per install token so each device has its own bucket, not per IP.
  // Falls back to clientIp for requests without a body installToken (e.g. old clients).
  keyGenerator: (req: any) => {
    const token = typeof req.body?.installToken === 'string' && req.body.installToken
      ? req.body.installToken
      : null;
    return token ?? clientIp(req);
  },
  skip: devBypassSkip, // secure full skip when a valid X-Dev-Bypass token is sent
  // Fail-CLOSED-but-available: bounded per-process in-memory fallback on a
  // Redis outage rather than 500-ing all registrations.
  store: makeFailoverRedisStore('rl_register:'),
  handler: (req: any, res: any) => {
    const token = typeof req.body?.installToken === 'string' && req.body.installToken
      ? `token:${req.body.installToken.slice(0, 8)}`
      : `ip:${clientIp(req)}`;
    logger.warn({ key: token, path: req.path }, '[registerLimiter] 429 — too many registration attempts');
    res.status(429).json({
      type: 'https://fo76chat.app/errors/429',
      title: 'Too Many Requests',
      status: 429,
      detail: 'Too many registration attempts. Please wait before retrying.',
    });
  },
});

/**
 * Secondary IP-level flood guard for registration — applied alongside
 * registerLimiter (per-token). Generous cap (30/min/IP) so a normal household
 * (multiple family members on the same NAT) isn't affected, but token-rotation
 * spam from a single IP is bounded.
 */
const registerIpFloodLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: any) => clientIp(req),
  skip: devBypassSkip,
  // Fail-CLOSED-but-available: bounded per-process in-memory fallback on a
  // Redis outage rather than 500-ing all registrations.
  store: makeFailoverRedisStore('rl_register_ip:'),
  handler: (req: any, res: any) => {
    logger.warn({ ip: clientIp(req), path: req.path }, '[registerIpFloodLimiter] 429 — IP flood on register');
    res.status(429).json({
      type: 'https://fo76chat.app/errors/429',
      title: 'Too Many Requests',
      status: 429,
      detail: 'Too many registration attempts from this network. Please wait before retrying.',
    });
  },
});

/**
 * Strict per-IP cap on staff applications: 3 per hour. The form is
 * intentionally unauthenticated so prospective contributors who don't yet
 * have an account can apply, but without this an attacker could fill the
 * staff_applications table indefinitely from a single IP.
 */
const applicationsLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 3,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: any) => clientIp(req),
  store: makeRedisStore('rl_apps:'),
  message: {
    type: 'https://fo76chat.app/errors/429',
    title: 'Too Many Requests',
    status: 429,
    detail: 'Too many application submissions from this IP. Please wait an hour before trying again.',
  },
});

/**
 * Guild system rate limiters (modelled on the retired party limiters), keyed by
 * ipKey (session token when authenticated) with the fail-open Redis store so a
 * Redis outage does not block guild operations.
 */

/** Directory/search/read: 120 req / min. Called on tab open and search input. */
const guildsListLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  store: makeRedisStore('rl_guilds_list:'),
  message: {
    type: 'https://fo76chat.app/errors/429',
    title: 'Too Many Requests',
    status: 429,
    detail: 'Guild list rate limit exceeded.',
  },
});

/** Create guild: 4 req / min. */
const guildCreateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 4,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  store: makeRedisStore('rl_guilds_create:'),
  message: {
    type: 'https://fo76chat.app/errors/429',
    title: 'Too Many Requests',
    status: 429,
    detail: 'Guild creation rate limit exceeded.',
  },
});

/** Join, apply and accept-invite: 8 req / min. */
const guildJoinLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 8,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  store: makeRedisStore('rl_guilds_join:'),
  message: {
    type: 'https://fo76chat.app/errors/429',
    title: 'Too Many Requests',
    status: 429,
    detail: 'Guild join rate limit exceeded.',
  },
});

/** Invites and other Officer/Guild Master writes: 15 req / min. */
const guildInviteLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  store: makeRedisStore('rl_guilds_invite:'),
  message: {
    type: 'https://fo76chat.app/errors/429',
    title: 'Too Many Requests',
    status: 429,
    detail: 'Guild action rate limit exceeded.',
  },
});

/**
 * Wiki search limiter — generous separate bucket so autocomplete per-keystroke
 * debounce doesn't eat the main apiLimiter budget.
 * 300 req / 15 min per session token (or IP for unauthenticated callers).
 */
const wikiSearchLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  store: makeRedisStore('rl_wiki_search:'),
  message: {
    type: 'https://fo76chat.app/errors/429',
    title: 'Too Many Requests',
    status: 429,
    detail: 'Wiki search rate limit exceeded. Please wait before retrying.',
  },
});

/**
 * CAMP item search: mirrors wiki search budget.
 * 300 req / 15 min per session token or IP.
 */
const campSearchLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  store: makeRedisStore('rl_camp_search:'),
  message: {
    type: 'https://fo76chat.app/errors/429',
    title: 'Too Many Requests',
    status: 429,
    detail: 'CAMP search rate limit exceeded. Please wait before retrying.',
  },
});

/** Guild emblem upload: 10 uploads / min. Prevents storage spam. */
const guildEmblemUploadLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  store: makeRedisStore('rl_guilds_emblem:'),
  message: {
    type: 'https://fo76chat.app/errors/429',
    title: 'Too Many Requests',
    status: 429,
    detail: 'Guild emblem upload rate limit exceeded.',
  },
});

/**
 * Cosmetics writes: 20 / 5 min per IP.
 *
 * Not really about load — a cosmetics PATCH runs the candidate name through the name
 * blacklist and the automod prohibited-phrase filter, and the response says only
 * "not allowed" without naming the matched pattern. Without a limit, an attacker could
 * still binary-search the filters by submitting thousands of candidates and watching
 * which are rejected. The cap makes that impractical (#232). Generous enough that a
 * user experimenting with the picker never notices.
 */
const cosmeticsWriteLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: (req: any) => devCap(req, 20, 200),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  store: makeRedisStore('rl_cosmetics:'),
  message: {
    type: 'https://fo76chat.app/errors/429',
    title: 'Too Many Requests',
    status: 429,
    detail: 'Too many cosmetics changes. Please wait a few minutes.',
  },
});

/**
 * Appearance-only writes: 120 / 5 min per IP (500 for an unpackaged dev
 * overlay). Unlike the free chat-name endpoint, this route does not run a
 * candidate name through blacklist/automod matching, so it is not a blacklist
 * oracle. A larger allowance lets people compare colours and effects normally
 * without weakening the stricter identity-write protection above.
 */
function cosmeticsAppearanceCap(req: any): number {
  return devCap(req, 120, 500);
}

const cosmeticsAppearanceLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: cosmeticsAppearanceCap,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKey,
  store: makeRedisStore('rl_cosmetics_appearance:'),
  message: {
    type: 'https://fo76chat.app/errors/429',
    title: 'Too Many Requests',
    status: 429,
    detail: 'Too many appearance changes. Please wait a few minutes.',
  },
});

// ipKey is exported for unit testing: it encodes the security invariant that a
// bucket key is ALWAYS the client IP and never the spoofable x-auth-token header.
export { ipKey, apiLimitCap, cosmeticsAppearanceCap, mcpOAuthLimitCap, mcpTransportLimitCap, apiLimiter, authLimiter, mcpOAuthLimiter, mcpTransportLimiter, debugReportLimiter, registerLimiter, registerIpFloodLimiter, playerListLimiter, channelsLimiter, applicationsLimiter, guildsListLimiter, guildCreateLimiter, guildJoinLimiter, guildInviteLimiter, guildEmblemUploadLimiter, wikiSearchLimiter, campSearchLimiter, cosmeticsWriteLimiter, cosmeticsAppearanceLimiter };
module.exports = { ipKey, apiLimitCap, cosmeticsAppearanceCap, mcpOAuthLimitCap, mcpTransportLimitCap, apiLimiter, authLimiter, mcpOAuthLimiter, mcpTransportLimiter, debugReportLimiter, registerLimiter, registerIpFloodLimiter, playerListLimiter, channelsLimiter, applicationsLimiter, guildsListLimiter, guildCreateLimiter, guildJoinLimiter, guildInviteLimiter, guildEmblemUploadLimiter, wikiSearchLimiter, campSearchLimiter, cosmeticsWriteLimiter, cosmeticsAppearanceLimiter };
