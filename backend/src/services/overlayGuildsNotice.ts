/**
 * "Please update" notice for overlays released before guilds.
 *
 * Overlay 1.4.4 and older were built around parties. The server no longer serves parties
 * (`/api/parties` is gone, so their Parties tab hides itself, and `party:*` frames get an
 * error), and those builds have no GUILD tab. Without a notice their players simply lose
 * the feature. The overlay reports its version in the `X-Client-Version` header on the chat
 * WebSocket, so the server can tell these builds to update with one private `[Vault-Tec]`
 * line in General.
 *
 * Only plain release versions (`1.4.4`) below MIN_OVERLAY_GUILDS_VERSION qualify:
 *   - the website sends no version, so it never sees the notice;
 *   - QA builds (`1.4.4-qa.<stamp>`) are cut from dev and already have guilds;
 *   - the first overlay release with guilds must be at least MIN_OVERLAY_GUILDS_VERSION.
 *
 * Old overlays reconnect on every hide/show cycle, so the line goes out at most once per
 * user per NOTICE_INTERVAL_MS on each backend instance.
 */

import { compareVersions, parseClientVersion } from './relay/clientCapability';

/** First overlay release with the GUILD tab. 1.4.4 shipped to production with parties. */
export const MIN_OVERLAY_GUILDS_VERSION = '1.4.5';

export const OVERLAY_GUILDS_UPDATE_NOTICE = 'Parties have been replaced by Guilds. Update Fallout Chat Mod to '
  + 'the latest version to use Guilds: download it again from falloutchatmod.com or Nexus Mods.';

/** How often one player may see the line again on one backend instance. */
export const NOTICE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MAX_TRACKED_USERS = 10_000;
const lastNoticeAt = new Map<string, number>();

/** True only for a plain release overlay version older than the first guilds release. */
export function overlayNeedsGuildsUpdate(rawVersion: unknown): boolean {
  if (typeof rawVersion !== 'string') return false;
  const version = rawVersion.trim();
  if (!/^v?\d+\.\d+\.\d+$/.test(version)) return false;
  const parsed = parseClientVersion(version);
  const floor = parseClientVersion(MIN_OVERLAY_GUILDS_VERSION);
  return Boolean(parsed && floor) && compareVersions(parsed!, floor!) < 0;
}

/**
 * Whether this connection should get the notice now. Records the send, so a caller that
 * gets `true` must deliver it.
 */
export function claimOverlayGuildsNotice(userId: string, rawVersion: unknown, now = Date.now()): boolean {
  if (!userId || !overlayNeedsGuildsUpdate(rawVersion)) return false;
  const last = lastNoticeAt.get(userId);
  if (last !== undefined && now - last < NOTICE_INTERVAL_MS) return false;
  if (lastNoticeAt.size >= MAX_TRACKED_USERS) {
    for (const [id, at] of lastNoticeAt) if (now - at >= NOTICE_INTERVAL_MS) lastNoticeAt.delete(id);
    if (lastNoticeAt.size >= MAX_TRACKED_USERS) lastNoticeAt.clear();
  }
  lastNoticeAt.set(userId, now);
  return true;
}

/** Test hook. */
export function resetOverlayGuildsNotices(): void {
  lastNoticeAt.clear();
}
