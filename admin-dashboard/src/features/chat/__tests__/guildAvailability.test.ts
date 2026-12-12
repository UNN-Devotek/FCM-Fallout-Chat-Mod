import { describe, it, expect } from 'vitest';
import {
  loadGuildMe, loadGuildDirectory, readPublicGuildDirectory, guildRecoveryInterval, guildDirectoryQuery,
} from '../guilds/guildAvailability';

const notFound = () => Promise.reject(Object.assign(new Error('Not found'), { status: 404 }));

describe('guild availability (replaces partyAvailability)', () => {
  it('treats only an explicit 404 as "guilds disabled"', async () => {
    await expect(loadGuildMe(notFound)).resolves.toBeNull();
    await expect(loadGuildDirectory(notFound)).resolves.toBeNull();
  });

  it('keeps auth, network and server failures retryable', async () => {
    for (const status of [401, 500, 503]) {
      const fail = () => Promise.reject(Object.assign(new Error('x'), { status }));
      await expect(loadGuildMe(fail)).rejects.toThrow();
      await expect(loadGuildDirectory(fail)).rejects.toThrow();
    }
    await expect(loadGuildMe(() => Promise.reject(new TypeError('network')))).rejects.toThrow('network');
  });

  it('rejects malformed payloads instead of hiding the tab', async () => {
    await expect(loadGuildMe(() => Promise.resolve([]))).rejects.toThrow(/Invalid guild/);
    await expect(loadGuildDirectory(() => Promise.resolve({ parties: [] }))).rejects.toThrow(/Invalid guild directory/);
  });

  it('normalizes successful loads', async () => {
    // Backend getMyGuild shape for a caller without a guild.
    await expect(loadGuildMe(() => Promise.resolve({ guild: null, rank: null, joinedAt: null, pendingApplicationCount: 0, invites: [], applications: [] })))
      .resolves.toEqual({ guild: null, rank: null, pendingApplicationCount: 0, invites: [], applications: [] });
    const page = await loadGuildDirectory(() => Promise.resolve({ guilds: [{ id: 'g', name: 'G' }], nextCursor: null }));
    expect(page?.guilds.map(g => g.id)).toEqual(['g']);
  });

  it('reads the public directory through plain fetch and surfaces the HTTP status', async () => {
    const ok = new Response(JSON.stringify({ data: { guilds: [] } }), { status: 200 });
    await expect(readPublicGuildDirectory(ok)).resolves.toEqual({ guilds: [] });
    const missing = new Response('{}', { status: 404 });
    await expect(readPublicGuildDirectory(missing)).rejects.toMatchObject({ status: 404 });
  });

  it('polls for recovery only while the last load failed', () => {
    expect(guildRecoveryInterval('error')).toBe(30_000);
    expect(guildRecoveryInterval('success')).toBe(false);
    expect(guildRecoveryInterval('pending')).toBe(false);
  });

  it('builds the directory query string', () => {
    expect(guildDirectoryQuery({})).toBe('');
    expect(guildDirectoryQuery({ q: '  raid ', recruitment: 'all' })).toBe('?q=raid');
    expect(guildDirectoryQuery({ q: 'a b', recruitment: 'apply', cursor: 'c2' })).toBe('?q=a+b&recruitment=apply&cursor=c2');
  });
});
