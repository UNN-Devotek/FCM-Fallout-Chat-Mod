'use strict';

/**
 * Pure guild rules (services/guilds/guildPolicy): tag moderation, name format,
 * rank permissions, leadership timing and the activity ranking.
 * Spec: docs/product/guilds.md.
 */
const policy = require('../src/services/guilds/guildPolicy');

const DAY = policy.DAY_MS;
const NOW = new Date('2026-12-02T12:00:00.000Z');
const ago = days => new Date(NOW.getTime() - days * DAY);
const noProfanity = async () => null;
const deps = (extra = {}) => ({ reserved: policy.BASE_RESERVED_GUILD_TAGS, findProhibitedPhrase: noProfanity, ...extra });
// Blocklisted entries are stored base64; decode one in the test the same way
// rather than spelling it out here.
const blocked = () => policy.shortTagBlocklist();

describe('guild tag moderation', () => {
  test.each(['A', 'ABCDEF', 'AB-C', 'AB C', 'ÄBC', '', '  '])('rejects %p on format', async (raw) => {
    await expect(policy.checkGuildTag(raw, deps())).resolves.toEqual({ ok: false, reason: 'tag_format' });
  });

  test('accepts 2-5 letters/digits and uppercases', async () => {
    await expect(policy.checkGuildTag('ab', deps())).resolves.toEqual({ ok: true, tag: 'AB' });
    await expect(policy.checkGuildTag(' rad76 ', deps())).resolves.toEqual({ ok: true, tag: 'RAD76' });
  });

  test('rejects non-strings', async () => {
    await expect(policy.checkGuildTag(42, deps())).resolves.toEqual({ ok: false, reason: 'tag_format' });
  });

  test.each(['FCM', 'mod', 'ADMIN', 'STAFF', 'DEV', 'FO76', 'BOTS'])('reserves staff/brand tag %s', async (tag) => {
    await expect(policy.checkGuildTag(tag, deps())).resolves.toEqual({ ok: false, reason: 'tag_reserved' });
  });

  test('reserved check also applies after the leetspeak fold (M0D -> MOD)', async () => {
    await expect(policy.checkGuildTag('M0D', deps())).resolves.toEqual({ ok: false, reason: 'tag_reserved' });
  });

  test('staff-added reserved tags extend the base list', async () => {
    const result = await policy.checkGuildTag('ENCL', deps({ reserved: [...policy.BASE_RESERVED_GUILD_TAGS, 'encl'] }));
    expect(result).toEqual({ ok: false, reason: 'tag_reserved' });
  });

  test('blocklist matches the whole tag', async () => {
    const entry = blocked().find(value => value.length >= 3 && value.length <= 5 && /^[A-Z]+$/.test(value));
    await expect(policy.checkGuildTag(entry, deps())).resolves.toEqual({ ok: false, reason: 'tag_blocked' });
  });

  test('blocklist matches leetspeak spellings', async () => {
    const entry = blocked().find(value => /^[A-Z]{3,4}$/.test(value) && /[OIEAS]/.test(value));
    const leet = entry.replace('O', '0').replace('I', '1').replace('E', '3').replace('A', '4').replace('S', '5');
    expect(leet).not.toBe(entry);
    await expect(policy.checkGuildTag(leet, deps())).resolves.toEqual({ ok: false, reason: 'tag_blocked' });
  });

  test('blocklist matches as a substring', async () => {
    const entry = blocked().find(value => /^[A-Z]{3}$/.test(value));
    await expect(policy.checkGuildTag(`X${entry}`, deps())).resolves.toEqual({ ok: false, reason: 'tag_blocked' });
  });

  test('the blocklist decodes to uppercase short entries without plain text in source', () => {
    const list = blocked();
    expect(list.length).toBeGreaterThan(20);
    for (const entry of list) expect(entry).toMatch(/^[A-Z0-9]{2,5}$/);
  });

  test('prohibited phrases (word filter) reject the tag and its leetspeak fold', async () => {
    const seen = [];
    const find = async (text) => { seen.push(text); return text === 'BOZO' ? 'bozo' : null; };
    await expect(policy.checkGuildTag('B0Z0', deps({ findProhibitedPhrase: find }))).resolves.toEqual({ ok: false, reason: 'tag_prohibited' });
    expect(seen).toEqual(['B0Z0', 'BOZO']);
  });

  test('every rejection reason has a user-facing message', () => {
    for (const key of ['tag_format', 'tag_reserved', 'tag_blocked', 'tag_prohibited', 'tag_taken', 'tag_held', 'tag_cooldown']) {
      expect(typeof policy.TAG_REJECTION_MESSAGES[key]).toBe('string');
    }
  });
});

describe('guild names', () => {
  test('trims, collapses whitespace and normalizes case for uniqueness', () => {
    expect(policy.checkGuildNameFormat('  The   Brotherhood  ')).toEqual({ ok: true, name: 'The Brotherhood', normalized: 'the brotherhood' });
    expect(policy.normalizeGuildName('ABC Raiders')).toBe(policy.normalizeGuildName('abc   raiders'));
  });

  test.each([
    [undefined, 'name_required'], ['   ', 'name_required'], ['ab', 'name_length'],
    ['x'.repeat(25), 'name_length'], ['bad​name', 'name_characters'], ['tab\u0007name', 'name_characters'],
  ])('rejects %p as %s', (raw, reason) => {
    expect(policy.checkGuildNameFormat(raw)).toEqual({ ok: false, reason });
  });

  test('accepts the 3 and 24 character bounds', () => {
    expect(policy.checkGuildNameFormat('abc').ok).toBe(true);
    expect(policy.checkGuildNameFormat('x'.repeat(24)).ok).toBe(true);
  });
});

describe('rank permissions', () => {
  test('recruit management and motd need Officer or Guild Master', () => {
    expect(policy.canManageRecruits('member')).toBe(false);
    expect(policy.canManageRecruits('officer')).toBe(true);
    expect(policy.canManageRecruits('master')).toBe(true);
    expect(policy.canSetMotd('member')).toBe(false);
    expect(policy.canSetMotd('officer')).toBe(true);
    expect(policy.canManageRecruits(null)).toBe(false);
  });

  test('only the Guild Master holds master-only powers', () => {
    expect(policy.isGuildMaster('master')).toBe(true);
    expect(policy.isGuildMaster('officer')).toBe(false);
  });

  test('kick rules: officers kick members; the master kicks anyone but themself', () => {
    expect(policy.canKick('officer', 'member', false)).toBe(true);
    expect(policy.canKick('officer', 'officer', false)).toBe(false);
    expect(policy.canKick('officer', 'master', false)).toBe(false);
    expect(policy.canKick('master', 'officer', false)).toBe(true);
    expect(policy.canKick('master', 'member', false)).toBe(true);
    expect(policy.canKick('master', 'master', true)).toBe(false);
    expect(policy.canKick('member', 'member', false)).toBe(false);
    expect(policy.canKick('officer', 'member', true)).toBe(false);
  });

  test('the Guild Master cannot simply leave', () => {
    expect(policy.canLeave('master')).toBe(false);
    expect(policy.canLeave('officer')).toBe(true);
    expect(policy.canLeave('member')).toBe(true);
  });
});

describe('timing rules', () => {
  test('master inactivity starts at 60 days and falls back to the join date', () => {
    expect(policy.isMasterInactive(ago(59), ago(400), NOW)).toBe(false);
    expect(policy.isMasterInactive(ago(60), ago(400), NOW)).toBe(true);
    expect(policy.isMasterInactive(null, ago(61), NOW)).toBe(true);
    expect(policy.isMasterInactive(null, ago(10), NOW)).toBe(false);
  });

  test('accounts must be at least 3 days old', () => {
    expect(policy.accountOldEnough(ago(2.9), NOW)).toBe(false);
    expect(policy.accountOldEnough(ago(3), NOW)).toBe(true);
  });

  test('tag changes are limited to 3 in any rolling 30 days', () => {
    expect(policy.tagChangeAllowance([], null, NOW)).toEqual({ recent: [], changesLeft: 3, nextChangeAt: null });
    expect(policy.tagChangeAllowance([ago(5), ago(1)], null, NOW)).toMatchObject({ changesLeft: 1, nextChangeAt: null });
    expect(policy.tagChangeAllowance([ago(1), ago(29), ago(5)], null, NOW)).toEqual({
      recent: [ago(29), ago(5), ago(1)], changesLeft: 0, nextChangeAt: new Date(ago(29).getTime() + 30 * DAY),
    });
    // A change exactly 30 days old has left the window.
    expect(policy.tagChangeAllowance([ago(30), ago(5), ago(1)], null, NOW)).toMatchObject({ recent: [ago(5), ago(1)], changesLeft: 1, nextChangeAt: null });
  });

  test('a legacy tag_changed_at counts as one change only when there is no history', () => {
    expect(policy.tagChangeAllowance([], ago(2), NOW)).toMatchObject({ recent: [ago(2)], changesLeft: 2 });
    expect(policy.tagChangeAllowance(null, ago(31), NOW)).toMatchObject({ recent: [], changesLeft: 3 });
    expect(policy.tagChangeAllowance([ago(3), ago(2)], ago(2), NOW)).toMatchObject({ changesLeft: 1 });
  });
});

describe('guild colour', () => {
  test('resolves free presets and rejects unknown ids', () => {
    expect(policy.isValidGuildColor(policy.DEFAULT_GUILD_COLOR)).toBe(true);
    expect(policy.resolveGuildColor(policy.DEFAULT_GUILD_COLOR)).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect(policy.isValidGuildColor('not-a-preset')).toBe(false);
    expect(policy.resolveGuildColor('not-a-preset')).toBeNull();
    expect(policy.resolveGuildColor(null)).toBeNull();
  });
});

describe('activity ranking', () => {
  test('caps each member at 50 messages and weights active members by 25', () => {
    expect(policy.cappedMessageTotal([10, 80, 0, -3])).toBe(60);
    expect(policy.activityScore(3, 60)).toBe(135);
  });

  test('computeGuildActivity counts guild and public chat per current member', () => {
    const stats = policy.computeGuildActivity(
      [{ guildId: 'g1', userId: 'a' }, { guildId: 'g1', userId: 'b' }, { guildId: 'g1', userId: 'c' }, { guildId: 'g2', userId: 'd' }],
      [{ guildId: 'g1', userId: 'a', count: 30 }, { guildId: 'g1', userId: 'b', count: 200 }, { guildId: 'other', userId: 'd', count: 99 }],
      [{ userId: 'a', count: 30 }, { userId: 'd', count: 5 }],
    );
    // a: 30+30=60 -> 50; b: 200 -> 50; c: 0 (inactive). d: only public 5 (old-guild chat ignored).
    expect(stats.get('g1')).toEqual({ memberCount: 3, activeMembers7d: 2, messages7d: 100, activityScore: 150 });
    expect(stats.get('g2')).toEqual({ memberCount: 1, activeMembers7d: 1, messages7d: 5, activityScore: 30 });
  });

  test('directory order: score desc, members desc, created asc, then id', () => {
    const rows = [
      { id: 'b', activityScore: 10, memberCount: 5, createdAt: '2026-01-02' },
      { id: 'a', activityScore: 10, memberCount: 5, createdAt: '2026-01-02' },
      { id: 'old', activityScore: 10, memberCount: 5, createdAt: '2026-01-01' },
      { id: 'big', activityScore: 10, memberCount: 9, createdAt: '2026-06-01' },
      { id: 'top', activityScore: 99, memberCount: 1, createdAt: '2026-06-01' },
    ];
    expect([...rows].sort(policy.compareGuildRank).map(row => row.id)).toEqual(['top', 'big', 'old', 'a', 'b']);
    expect(policy.GUILD_DIRECTORY_ORDER).toEqual([{ activityScore: 'desc' }, { memberCount: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }]);
  });
});
