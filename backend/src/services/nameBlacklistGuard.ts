/**
 * One judgement for every path that writes a name blacklist entry: the admin API, the MCP
 * action adapters and the mcp-admin route. A regex the cache load would skip is refused before
 * it is stored, so an entry never sits in the list matching nothing.
 */
import prisma from '../config/prisma';
import { compileNameBlacklistRegex } from '../utils/safeRegex';

export const UNUSABLE_BLACKLIST_REGEX = 'Invalid or unsafe regex pattern (too long, does not compile, or nests quantifiers)';

export const BLACKLIST_MATCH_TYPES = ['exact', 'contains', 'regex'] as const;

export function isBlacklistMatchType(value: unknown): value is (typeof BLACKLIST_MATCH_TYPES)[number] {
  return (BLACKLIST_MATCH_TYPES as readonly unknown[]).includes(value);
}

export function isUnusableBlacklistEntry(pattern: string, matchType: string): boolean {
  return matchType === 'regex' && !compileNameBlacklistRegex(pattern);
}

export type BlacklistUpdateVerdict = 'ok' | 'missing' | 'unusable';

/**
 * Judges an entry as it will be stored. An update may change only the pattern or only the match
 * type, so the half it leaves alone comes from the stored row. No lookup when neither changes.
 */
export async function judgeBlacklistUpdate(id: string, change: { pattern?: string; matchType?: string }): Promise<BlacklistUpdateVerdict> {
  let { pattern, matchType } = change;
  if (pattern === undefined && matchType === undefined) return 'ok';
  if (pattern === undefined || matchType === undefined) {
    const stored = await prisma.nameBlacklistEntry.findUnique({ where: { id }, select: { pattern: true, matchType: true } });
    if (!stored) return 'missing';
    pattern ??= stored.pattern;
    matchType ??= stored.matchType;
  }
  return isUnusableBlacklistEntry(pattern, matchType) ? 'unusable' : 'ok';
}
