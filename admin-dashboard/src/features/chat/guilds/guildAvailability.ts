/**
 * Guild feature availability. Guilds are always on, but a backend that
 * predates them (no `/api/guilds`) answers 404, so an explicit 404 is the one
 * signal that hides the Guild tab. Auth, network and server failures stay retryable: they are not
 * evidence that the feature is off. (Replaces the old partyAvailability.ts.)
 */
import { normalizeGuildDirectory, normalizeGuildMe } from './guildHelpers';
import type { GuildDirectoryPage, GuildMe } from './guildTypes';

function isMissingEndpoint(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'status' in error && (error as { status?: unknown }).status === 404;
}

function assertObject(data: unknown, what: string): void {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`Invalid guild ${what} response`);
}

/** `GET /api/guilds/me`; resolves null only when the feature is disabled (404). */
export async function loadGuildMe(load: () => Promise<unknown>): Promise<GuildMe | null> {
  try {
    const data = await load();
    assertObject(data, 'membership');
    return normalizeGuildMe(data);
  } catch (error) {
    if (isMissingEndpoint(error)) return null;
    throw error;
  }
}

/** `GET /api/guilds` or `/api/guilds/public`; resolves null only on 404. */
export async function loadGuildDirectory(load: () => Promise<unknown>): Promise<GuildDirectoryPage | null> {
  try {
    const data = await load();
    assertObject(data, 'directory');
    if (!Array.isArray((data as { guilds?: unknown }).guilds)) throw new Error('Invalid guild directory response');
    return normalizeGuildDirectory(data);
  } catch (error) {
    if (isMissingEndpoint(error)) return null;
    throw error;
  }
}

/** Plain-fetch reader for the unauthenticated public directory. */
export async function readPublicGuildDirectory(response: Response): Promise<unknown> {
  if (!response.ok) throw Object.assign(new Error('Guild directory request failed'), { status: response.status });
  const body: unknown = await response.json();
  return body && typeof body === 'object' && 'data' in body ? (body as { data: unknown }).data : body;
}

/** Re-poll every 30s only while the last load failed (recovers after an outage). */
export function guildRecoveryInterval(status: string): number | false {
  return status === 'error' ? 30_000 : false;
}

/** Query string for the ranked directory (server ranks; q and recruitment filter). */
export function guildDirectoryQuery(opts: { q?: string; recruitment?: string; cursor?: string | null }): string {
  const params = new URLSearchParams();
  const q = (opts.q ?? '').trim();
  if (q) params.set('q', q);
  if (opts.recruitment && opts.recruitment !== 'all') params.set('recruitment', opts.recruitment);
  if (opts.cursor) params.set('cursor', opts.cursor);
  const s = params.toString();
  return s ? `?${s}` : '';
}
