/**
 * GUILDS_ENABLED — master switch for the guild system (persistent named groups
 * with a short tag shown beside every member's name, guild chat, invites,
 * applications, the ranked directory and the activity job).
 *
 * Guilds replaced parties (the party feature and PARTIES_ENABLED are gone).
 *
 * The `GUILDS_ENABLED` env var always wins when set: `true` turns the feature
 * on, any other value turns it off. When unset, guilds default ON in every
 * non-production runtime (local dev, the hosted dev stack which runs
 * NODE_ENV=development, and tests) and OFF in production, so the launch reaches
 * the dev environment first and production is an explicit flip. When off:
 * guild REST routes return 404, guild WS frames are rejected, `/c` replies that
 * guilds are unavailable, and no guild tag is attached to chat messages.
 *
 * Read at call time (not captured at import) so tests and a restart-free env
 * change behave predictably.
 */
export function guildsEnabled(): boolean {
  const raw = process.env.GUILDS_ENABLED;
  if (raw !== undefined && raw.trim() !== '') return raw.trim().toLowerCase() === 'true';
  return (process.env.NODE_ENV || 'development') !== 'production';
}
