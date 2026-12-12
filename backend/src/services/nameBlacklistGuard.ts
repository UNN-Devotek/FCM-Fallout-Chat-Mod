/**
 * Every path that writes a name blacklist entry (the admin API, the MCP action adapters and the
 * mcp-admin route) refuses a regex the cache load would skip, so an entry never sits in the list
 * matching nothing. The rule itself is `isUnusableBlacklistEntry` in utils/safeRegex; this adds
 * the stored-row lookup a partial update needs.
 */
import prisma from '../config/prisma';
import { isUnusableBlacklistEntry } from '../utils/safeRegex';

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
