import { describe, it, expect } from 'vitest';
import {
  normalizeGuildTagInput, validateGuildTag, validateGuildName, clampGuildMemberCap, guildErrorMessage,
  guildPermissions, canKickGuildMember, guildMemberActions, sortGuildRoster, filterGuildDirectory,
  guildDirectoryAction, resolveGuildCommand, composeNameRow, normalizeGuildSummary, normalizeGuildMe,
  normalizeGuildDirectory, normalizeGuildMembers, normalizeReviewApplications, normalizeGuildInvite,
  guildIdentityFromPayload, nextGuildTagChangeAt, guildSubTabs, resolveGuildView, guildSendFrame,
  guildHistoryFrame, historyRowChannelId, historyRowSource, migrateLegacyPartySettings,
  GUILD_RANK_LABELS, GUILD_MAIN_ID,
} from '../guilds/guildHelpers';

describe('guild tag input', () => {
  it('auto-uppercases, keeps A-Z0-9 only and caps at 5 characters', () => {
    expect(normalizeGuildTagInput('ab')).toBe('AB');
    expect(normalizeGuildTagInput('a-b_c!d')).toBe('ABCD');
    expect(normalizeGuildTagInput('wasteland')).toBe('WASTE');
    expect(normalizeGuildTagInput('  76 ers ')).toBe('76ERS');
    expect(normalizeGuildTagInput('é$%')).toBe('');
  });

  it('validates length and charset live', () => {
    expect(validateGuildTag('')).toMatch(/pick a tag/i);
    expect(validateGuildTag('A')).toMatch(/at least 2/);
    expect(validateGuildTag('AB')).toBeNull();
    expect(validateGuildTag('ABCDE')).toBeNull();
    expect(validateGuildTag('ABCDEF')).toMatch(/at most 5/);
    expect(validateGuildTag('ab')).toMatch(/A-Z and 0-9/);
  });

  it('validates guild names and clamps the member cap to 2-50', () => {
    expect(validateGuildName('ab')).toMatch(/at least 3/);
    expect(validateGuildName('  Raiders  ')).toBeNull();
    expect(validateGuildName('x'.repeat(25))).toMatch(/at most 24/);
    expect(clampGuildMemberCap(80)).toBe(50);
    expect(clampGuildMemberCap(1)).toBe(2);
    expect(clampGuildMemberCap(12.4)).toBe(12);
    expect(clampGuildMemberCap(Number.NaN)).toBe(50);
  });
});

describe('guildErrorMessage (server rejection reasons)', () => {
  const problem = (code: string, detail = 'raw') => Object.assign(new Error(detail), { status: 409, data: { code, detail } });
  it.each([
    ['tag_reserved', /reserved/i],
    ['tag_blocked', /not allowed/i],
    ['tag_taken', /already uses that tag/i],
    ['tag_held', /on hold/i],
    ['tag_cooldown', /once every 30 days/i],
    ['tag_changed_recently', /once every 30 days/i],
    ['guild_full', /full/i],
  ])('maps %s', (code, re) => {
    expect(guildErrorMessage(problem(code))).toMatch(re);
  });
  it('falls back to the problem detail, then the message, then the fallback', () => {
    expect(guildErrorMessage(problem('unknown_code', 'Server says no'))).toBe('Server says no');
    expect(guildErrorMessage(new Error('boom'))).toBe('boom');
    expect(guildErrorMessage(null, 'fallback')).toBe('fallback');
  });
});

describe('guild rank permissions', () => {
  it('follows the spec permission table', () => {
    const gm = guildPermissions('master');
    const officer = guildPermissions('officer');
    const member = guildPermissions('member');
    expect(gm).toMatchObject({ canChat: true, canLeave: false, canInvite: true, canEditSettings: true, canPromote: true, canTransfer: true, canDisband: true, canSetMotd: true });
    expect(officer).toMatchObject({ canChat: true, canLeave: true, canInvite: true, canReviewApplications: true, canSetMotd: true, canEditSettings: false, canDisband: false });
    expect(member).toMatchObject({ canChat: true, canLeave: true, canInvite: false, canReviewApplications: false, canSetMotd: false, canEditSettings: false });
    expect(Object.values(guildPermissions(null)).every(v => v === false)).toBe(true);
    expect(GUILD_RANK_LABELS.master).toBe('Guild Master');
  });

  it('lets Officers kick Members only and the GM kick anyone but themself', () => {
    const gm = { userId: 'gm', rank: 'master' as const };
    const off = { userId: 'o1', rank: 'officer' as const };
    expect(canKickGuildMember(off, { userId: 'm1', rank: 'member' })).toBe(true);
    expect(canKickGuildMember(off, { userId: 'o2', rank: 'officer' })).toBe(false);
    expect(canKickGuildMember(off, { userId: 'gm', rank: 'master' })).toBe(false);
    expect(canKickGuildMember(gm, { userId: 'o1', rank: 'officer' })).toBe(true);
    expect(canKickGuildMember(gm, { userId: 'gm', rank: 'master' })).toBe(false);
    expect(canKickGuildMember({ userId: 'm2', rank: 'member' }, { userId: 'm1', rank: 'member' })).toBe(false);
  });

  it('lists roster actions per rank in menu order', () => {
    const gm = { userId: 'gm', rank: 'master' as const };
    expect(guildMemberActions(gm, { userId: 'm1', rank: 'member' })).toEqual(['promote', 'transfer', 'kick']);
    expect(guildMemberActions(gm, { userId: 'o1', rank: 'officer' })).toEqual(['demote', 'transfer', 'kick']);
    expect(guildMemberActions(gm, { userId: 'gm', rank: 'master' })).toEqual([]);
    expect(guildMemberActions({ userId: 'o1', rank: 'officer' }, { userId: 'm1', rank: 'member' })).toEqual(['kick']);
    expect(guildMemberActions({ userId: 'm2', rank: 'member' }, { userId: 'm1', rank: 'member' })).toEqual([]);
  });

  it('sorts the roster GM, Officers, Members; online first; then name', () => {
    const sorted = sortGuildRoster([
      { username: 'zed', rank: 'member' as const, online: true },
      { username: 'amy', rank: 'member' as const, online: false },
      { username: 'bob', rank: 'officer' as const, online: false },
      { username: 'gm', rank: 'master' as const, online: false },
      { username: 'abe', rank: 'member' as const, online: true },
    ]);
    expect(sorted.map(m => m.username)).toEqual(['gm', 'bob', 'abe', 'zed', 'amy']);
  });
});

describe('guild directory', () => {
  const guilds = [
    { id: 'g1', name: 'Raiders', tag: 'RAID', recruitment: 'open' as const, memberCount: 3, maxMembers: 50 },
    { id: 'g2', name: 'Settlers', tag: 'SET', recruitment: 'apply' as const, memberCount: 10, maxMembers: 10 },
    { id: 'g3', name: 'Brotherhood', tag: null, recruitment: 'invite' as const, memberCount: 2, maxMembers: 50 },
  ];
  const viewer = { isPublicMode: false, myGuildId: null, appliedGuildIds: [] as string[], invitedGuildIds: [] as string[] };

  it('filters by name or tag and by recruitment without reordering', () => {
    expect(filterGuildDirectory(guilds, { q: 'set' }).map(g => g.id)).toEqual(['g2']);
    expect(filterGuildDirectory(guilds, { q: 'raid' }).map(g => g.id)).toEqual(['g1']);
    expect(filterGuildDirectory(guilds, { recruitment: 'invite' }).map(g => g.id)).toEqual(['g3']);
    expect(filterGuildDirectory(guilds, { q: '', recruitment: 'all' }).map(g => g.id)).toEqual(['g1', 'g2', 'g3']);
  });

  it('offers Join, Apply, invite-only and full per recruitment mode', () => {
    expect(guildDirectoryAction(guilds[0], viewer)).toBe('join');
    expect(guildDirectoryAction({ ...guilds[1], memberCount: 3 }, viewer)).toBe('apply');
    expect(guildDirectoryAction({ ...guilds[1], memberCount: 3 }, { ...viewer, appliedGuildIds: ['g2'] })).toBe('applied');
    expect(guildDirectoryAction(guilds[1], viewer)).toBe('full');
    expect(guildDirectoryAction(guilds[2], viewer)).toBe('invite-only');
    expect(guildDirectoryAction(guilds[2], { ...viewer, invitedGuildIds: ['g3'] })).toBe('invited');
  });

  it('never offers actions to members of another guild or public visitors', () => {
    expect(guildDirectoryAction(guilds[0], { ...viewer, myGuildId: 'g9' })).toBe('view');
    expect(guildDirectoryAction(guilds[0], { ...viewer, myGuildId: 'g1' })).toBe('member');
    expect(guildDirectoryAction(guilds[0], { ...viewer, isPublicMode: true })).toBe('view');
  });
});

describe('/c guild command', () => {
  it('resolves /c <message> to a guild send', () => {
    expect(resolveGuildCommand('/c hello all', true)).toEqual({ kind: 'send', content: 'hello all' });
    expect(resolveGuildCommand('/C  multi\nline ', true)).toEqual({ kind: 'send', content: 'multi\nline' });
  });
  it('reports no-guild and empty, and ignores other commands', () => {
    expect(resolveGuildCommand('/c hi', false)).toEqual({ kind: 'no-guild' });
    expect(resolveGuildCommand('/c', true)).toEqual({ kind: 'empty' });
    expect(resolveGuildCommand('/camp stash box', true)).toBeNull();
    expect(resolveGuildCommand('/g hi', true)).toBeNull();
    expect(resolveGuildCommand('hello /c', true)).toBeNull();
  });
});

describe('name row order', () => {
  it('renders [GUILD], then the supporter [tag], then the star, then the name', () => {
    const parts = composeNameRow({ name: 'Vault', guildTag: 'RAID', guildColor: '#8CDB57', tag: 'OG', hasStar: true });
    expect(parts.map(p => p.kind)).toEqual(['guild', 'tag', 'star', 'name']);
    expect(parts[0]).toEqual({ kind: 'guild', text: '[RAID]', color: '#8CDB57' });
  });
  it('omits missing parts and rejects a non-hex guild color', () => {
    expect(composeNameRow({ name: 'Vault' }).map(p => p.kind)).toEqual(['name']);
    expect(composeNameRow({ name: 'V', guildTag: 'AB', guildColor: 'red;background:url(x)' })[0]).toEqual({ kind: 'guild', text: '[AB]', color: null });
  });
});

describe('guild payload normalizers', () => {
  it('normalizes a directory row (camel or snake case, preset-derived color)', () => {
    expect(normalizeGuildSummary({
      id: 'g1', name: 'Raiders', tag: 'raid', color_preset_id: 'mutagen', recruitment: 'apply',
      member_count: 4, max_members: 30, active_members_7d: 2, emblem_url: '/e.png',
    })).toEqual({
      id: 'g1', name: 'Raiders', tag: 'RAID', colorPresetId: 'mutagen', color: '#8CDB57', description: null,
      emblemUrl: '/e.png', recruitment: 'apply', memberCount: 4, maxMembers: 30, activeMembers7d: 2,
    });
    expect(normalizeGuildSummary({ id: 'g1' })).toBeNull();
    expect(normalizeGuildSummary({ id: 'g1', name: 'X', recruitment: 'weird' })?.recruitment).toBe('invite');
  });

  it('normalizes /me with and without a guild', () => {
    const me = normalizeGuildMe({
      guild: { id: 'g1', name: 'Raiders', tag: 'RAID', color: '#57DBDB', motd: 'Hi', tagChangedAt: '2026-11-01T00:00:00Z' },
      rank: 'officer',
      invites: [{ id: 'i1', guildId: 'g2', guildName: 'Other' }, { bad: true }],
      applications: [{ id: 'a1', guildId: 'g3', guildName: 'Third', message: 'pls' }],
    });
    expect(me.guild?.motd).toBe('Hi');
    expect(me.rank).toBe('officer');
    expect(me.invites).toHaveLength(1);
    expect(me.applications[0].message).toBe('pls');
    expect(normalizeGuildMe({ guild: null, invites: [] })).toEqual({ guild: null, rank: null, invites: [], applications: [] });
  });

  it('normalizes directory pages, members, review applications and invites', () => {
    expect(normalizeGuildDirectory({ guilds: [{ id: 'g', name: 'G' }, null], nextCursor: 'c2' }).guilds).toHaveLength(1);
    expect(normalizeGuildDirectory({ guilds: [] }).nextCursor).toBeNull();
    expect(normalizeGuildMembers({ members: [{ userId: 'u', username: 'A', rank: 'master', online: true }, { userId: 'x', rank: 'boss' }] }))
      .toEqual([{ userId: 'u', username: 'A', rank: 'master', online: true, joinedAt: null, avatarUrl: null }]);
    expect(normalizeReviewApplications({ applications: [{ id: 'a', applicantId: 'u', applicantName: 'Z' }] })[0].applicantName).toBe('Z');
    expect(normalizeGuildInvite({ id: 'i', guildId: 'g', guildColor: 'javascript:1' })?.guildColor).toBeNull();
  });

  it('reads guild identity from chat payloads and identity updates', () => {
    expect(guildIdentityFromPayload({ guildTag: ' raid ', guildColor: '#8CDB57' })).toEqual({ guildTag: 'RAID', guildColor: '#8CDB57' });
    expect(guildIdentityFromPayload({ guildTag: '', guildColor: '#8CDB57' })).toEqual({ guildTag: null, guildColor: null });
    expect(guildIdentityFromPayload({ guildTag: 'AB', guildColor: 'blue' })).toEqual({ guildTag: 'AB', guildColor: null });
    expect(guildIdentityFromPayload(null)).toEqual({ guildTag: null, guildColor: null });
  });
});

describe('tag change lock', () => {
  const now = Date.parse('2026-12-02T00:00:00Z');
  it('locks tag changes for 30 days after the last change', () => {
    expect(nextGuildTagChangeAt('2026-11-20T00:00:00Z', now)?.toISOString()).toBe('2026-12-20T00:00:00.000Z');
    expect(nextGuildTagChangeAt('2026-10-01T00:00:00Z', now)).toBeNull();
    expect(nextGuildTagChangeAt(null, now)).toBeNull();
    expect(nextGuildTagChangeAt('not a date', now)).toBeNull();
  });
});

describe('guild tab views', () => {
  it('gives members chat/roster/settings/directory and everyone else the directory only', () => {
    expect(guildSubTabs({ hasGuild: true, isPublicMode: false })).toEqual(['chat', 'roster', 'settings', 'directory']);
    expect(guildSubTabs({ hasGuild: false, isPublicMode: false })).toEqual(['directory']);
    expect(guildSubTabs({ hasGuild: true, isPublicMode: true })).toEqual(['directory']);
  });
  it('falls back to the first offered view', () => {
    expect(resolveGuildView('roster', { hasGuild: false, isPublicMode: false })).toBe('directory');
    expect(resolveGuildView('roster', { hasGuild: true, isPublicMode: false })).toBe('roster');
    expect(resolveGuildView('chat', { hasGuild: true, isPublicMode: true })).toBe('directory');
    expect(GUILD_MAIN_ID).toBe('__guild__');
  });
});

describe('guild socket frames and history rows', () => {
  it('builds guild:send and guild:history frames per the spec contract', () => {
    const now = new Date('2026-12-02T10:00:00Z');
    expect(guildSendFrame('hi', now)).toEqual({ type: 'guild:send', payload: { content: 'hi', clientCreatedAt: '2026-12-02T10:00:00.000Z' } });
    expect(guildHistoryFrame()).toEqual({ type: 'guild:history', payload: {} });
    expect(guildHistoryFrame('m-9')).toEqual({ type: 'guild:history', payload: { before: 'm-9' } });
  });
  it('maps guild history rows to the guild channel and source', () => {
    expect(historyRowChannelId({ guild_id: 'g1' })).toBe('g1');
    expect(historyRowChannelId({ channel_id: 'c1', guild_id: 'g1' })).toBe('c1');
    expect(historyRowSource({ guild_id: 'g1' })).toBe('guild');
    expect(historyRowSource({ channel_id: 'g1', source: 'guild' })).toBe('guild');
    expect(historyRowSource({ channel_id: 'c1' })).toBe('game');
  });
});

describe('web settings migration (parties -> guilds)', () => {
  it('drops mutedPartyIds, sanitises mutedGuildIds and is idempotent', () => {
    const once = migrateLegacyPartySettings({ themeId: 'amber', mutedPartyIds: ['p1'], mutedGuildIds: ['g1', 'g1', 2] as unknown[] });
    expect(once).toEqual({ themeId: 'amber', mutedGuildIds: ['g1'] });
    expect(migrateLegacyPartySettings(once)).toEqual(once);
    expect(migrateLegacyPartySettings({}).mutedGuildIds).toEqual([]);
  });
});
