/**
 * Guild chats a moderator has muted from their HUD's General feed.
 *
 * Owners, admins and moderators receive every guild's chat (see docs/moderation/README.md,
 * "Guild Chat Visibility"). The overlay keeps its mute list in local settings; the in-game HUD
 * has no settings store, so its list lives here, one Redis set of guild ids per moderator,
 * managed with `/guild mute|unmute|muted` and read by the relay before it delivers an
 * observed guild row. The moderator's own guild is never filtered by this list.
 */

import { runRequiredBundle, runRequiredMutation } from '../../lib/requiredEffects';
import { getRedisClient } from '../../config/redis';
import logger from '../../config/logger';

/** At most this many muted guilds per moderator. */
export const GUILD_OBSERVER_MUTE_LIMIT = 200;

export function guildObserverMuteKey(userId: string): string {
  return `guild:observer-mutes:${userId}`;
}

/** The moderator's muted guild ids; empty when Redis is unavailable (the feed then shows all). */
export async function getMutedGuildIds(userId: string): Promise<Set<string>> {
  try {
    const redis = await getRedisClient();
    return new Set(await redis.sMembers(guildObserverMuteKey(userId)));
  } catch (err) {
    logger.warn({ err, userId }, '[guildObserverMutes] read failed (non-fatal)');
    return new Set();
  }
}

/** Mute or unmute one guild for a moderator. Returns false when the list is full. */
export async function setGuildObserverMute(userId: string, guildId: string, muted: boolean): Promise<boolean> {
  return runRequiredBundle('moderation', 'guildObserverMutes:9b1c4e27d0a3', async () => {
    const redis = await getRedisClient();
    const key = guildObserverMuteKey(userId);
    if (muted) {
      const current = await redis.sMembers(key);
      if (!current.includes(guildId) && current.length >= GUILD_OBSERVER_MUTE_LIMIT) return false;
      await runRequiredMutation('moderation', '0e8f922ad48f9aa26530dce8', { stage: 'primary-write-unconfirmed' }, () => redis.sAdd(key, guildId), undefined, undefined, undefined);
    } else {
      await runRequiredMutation('moderation', '1f68d34a17e3bb8ea15ff268', { stage: 'primary-write-unconfirmed' }, () => redis.sRem(key, guildId), undefined, undefined, undefined);
    }
    return true;
  });
}
