import logger from '../config/logger';
import { canon } from './textCanon';

/**
 * Compile an admin-supplied regex pattern with ReDoS guards.
 *
 * The name-blacklist / auto-mod filters let admins store regex that is then run
 * against every message + username. A catastrophic pattern (e.g. `(a+)+$`) can
 * pin the Node event loop on crafted input. JS's built-in RegExp is a
 * backtracking engine with no timeout, so we mitigate at compile time:
 *   - cap the pattern length, and
 *   - reject obviously catastrophic nested-quantifier constructs.
 *
 * This is a proportionate, dependency-free guard (the finding is admin-gated and
 * low severity). The durable fix is a linear-time engine like `re2`; that's a
 * native module and is intentionally not pulled in here to avoid adding a build
 * toolchain to the alpine production image.
 *
 * Returns a compiled RegExp, or null if the pattern is invalid/unsafe (the
 * caller skips the entry).
 */
const MAX_PATTERN_LENGTH = 200;

// Nested quantifier applied to a quantified/grouped sub-expression — the classic
// exponential-backtracking shape: (a+)+ (a*)* (a+)* (.*)+ (\d+|x)* etc.
const CATASTROPHIC = /(\([^)]*[+*][^)]*\)|\[[^\]]*\][+*]|\.[+*])[+*]/;

export function compileUserRegex(pattern: string, label = 'user-regex', flags = 'i'): RegExp | null {
  if (typeof pattern !== 'string' || pattern.length === 0) return null;
  if (pattern.length > MAX_PATTERN_LENGTH) {
    logger.warn({ label, length: pattern.length }, 'regex pattern exceeds max length — skipped');
    return null;
  }
  if (CATASTROPHIC.test(pattern)) {
    logger.warn({ label }, 'regex pattern contains a catastrophic-backtracking construct — skipped');
    return null;
  }
  try {
    return new RegExp(pattern, flags);
  } catch (err) {
    // A pattern that is invalid only under the 'u' flag (e.g. a lone backslash
    // sequence the admin wrote for non-unicode mode) falls back to 'i' so we
    // never silently drop a previously-working blacklist entry.
    if (flags !== 'i') {
      try {
        return new RegExp(pattern, 'i');
      } catch { /* fall through to the warn below */ }
    }
    logger.warn({ label, err }, 'invalid regex pattern — skipped');
    return null;
  }
}

/**
 * How the name blacklist compiles a `regex` entry: the canonical form of the
 * pattern, with the same guards as every other admin-supplied regex. The admin
 * write path and the cache load both call this, so an entry the cache would skip
 * is refused when it is saved instead of being stored and silently never matched.
 */
export function compileNameBlacklistRegex(pattern: string): RegExp | null {
  // 'iu' so Unicode boundaries / property escapes behave when matching the
  // canon()ed candidate; compileUserRegex falls back to 'i' if the pattern is
  // invalid only under 'u' (preserving previously-working admin entries).
  return compileUserRegex(canon(pattern), 'nameBlacklist', 'iu');
}

/**
 * Hard cap on the input length fed to a user-defined regex. Even a guarded
 * pattern degrades on very long input; moderated text (messages/usernames) is
 * short, so truncating before matching bounds the worst case with no real cost.
 */
export const MAX_REGEX_INPUT = 2000;

export function clampRegexInput(input: string): string {
  return input.length > MAX_REGEX_INPUT ? input.slice(0, MAX_REGEX_INPUT) : input;
}

export const UNUSABLE_BLACKLIST_REGEX = 'Invalid or unsafe regex pattern (too long, does not compile, or nests quantifiers)';

export const BLACKLIST_MATCH_TYPES = ['exact', 'contains', 'regex'] as const;

export function isBlacklistMatchType(value: unknown): value is (typeof BLACKLIST_MATCH_TYPES)[number] {
  return (BLACKLIST_MATCH_TYPES as readonly unknown[]).includes(value);
}

/** The one rule every blacklist write path applies: a regex entry the cache load would skip. */
export function isUnusableBlacklistEntry(pattern: string, matchType: string): boolean {
  return matchType === 'regex' && !compileNameBlacklistRegex(pattern);
}
