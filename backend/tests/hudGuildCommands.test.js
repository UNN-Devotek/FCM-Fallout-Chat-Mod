'use strict';

/**
 * HUD guild system: `/guild` parsing, view encoding and chunking, the directory/roster/settings
 * views and every command's mapping onto guildService (which owns permissions and validation).
 */

jest.mock('../src/config/prisma', () => ({ __esModule: true, default: prismaMock }));
jest.mock('../src/services/relay/hudPrivateMessages', () => ({
  __esModule: true,
  resolvePrivateMessageRecipient: jest.fn(),
}));
jest.mock('../src/services/guilds/guildService', () => {
  // Loading the real module here would re-enter this mock through an import cycle, so the
  // refusal type is mirrored (same shape as guildService's GuildError).
  class GuildError extends Error {
    constructor(status, message, code) {
      super(message);
      this.name = 'GuildError';
      this.status = status;
      if (code) this.code = code;
    }
  }
  const names = ['applyToGuild', 'changeRank', 'claimLeadership', 'createGuild', 'disbandGuild', 'getMembership',
    'getMyGuild', 'inviteUser', 'joinGuild', 'kickMember', 'leaveGuild', 'listApplications', 'listDirectory',
    'listMembers', 'respondToInvite', 'reviewApplication', 'transferLeadership', 'updateGuild', 'withdrawApplication'];
  return { __esModule: true, GuildError, ...Object.fromEntries(names.map((name) => [name, jest.fn()])) };
});

jest.mock('../src/services/userRoleService', () => ({
  __esModule: true,
  getEffectiveRole: jest.fn(),
  isPrivilegedRole: (role) => ['owner', 'admin', 'moderator'].includes(role),
}));
jest.mock('../src/services/guilds/guildActionRateLimit', () => ({
  __esModule: true,
  GUILD_ACTION_LIMITED_MESSAGE: 'Too many guild actions. Wait a minute and try again.',
  consumeGuildAction: jest.fn(),
}));
jest.mock('../src/services/guilds/guildObserverMutes', () => ({
  __esModule: true,
  GUILD_OBSERVER_MUTE_LIMIT: 200,
  getMutedGuildIds: jest.fn(),
  setGuildObserverMute: jest.fn(),
}));

const prismaMock = { guild: { findFirst: jest.fn(), findMany: jest.fn() }, user: { findUnique: jest.fn() } };

const service = require('../src/services/guilds/guildService');
const { resolvePrivateMessageRecipient } = require('../src/services/relay/hudPrivateMessages');
const commands = require('../src/services/relay/hudGuildCommands');
const { getEffectiveRole } = require('../src/services/userRoleService');
const mutes = require('../src/services/guilds/guildObserverMutes');
const { consumeGuildAction } = require('../src/services/guilds/guildActionRateLimit');

const GUILD = { id: 'g-1', name: 'Vault Tec', tag: 'VT', maxMembers: 50, memberCount: 3, recruitment: 'apply',
  motd: 'Raid at 8', description: 'We build camps', colorPresetId: 'sage' };
const membership = (rank) => ({ guildId: 'g-1', userId: 'me', rank, guild: GUILD });
const members = [
  { userId: 'me', displayName: 'Ada', rank: 'master', online: true },
  { userId: 'u-2', displayName: 'Bob', rank: 'officer', online: false },
  { userId: 'u-3', displayName: 'Cy', rank: 'member', online: true },
];
const run = (body) => commands.runHudGuildCommand('me', commands.parseHudGuildCommand(body));
const decode = (body) => JSON.parse(body.slice(commands.HUD_GUILD_VIEW_EVENT.length));

beforeEach(() => {
  jest.clearAllMocks();
  service.getMembership.mockResolvedValue(membership('master'));
  service.listMembers.mockResolvedValue(members);
  service.listApplications.mockResolvedValue([]);
  service.getMyGuild.mockResolvedValue({ guild: null, invites: [], applications: [] });
  service.listDirectory.mockResolvedValue({ guilds: [] });
  prismaMock.guild.findFirst.mockResolvedValue({ id: 'g-1', name: 'Vault Tec', tag: 'VT' });
  prismaMock.user.findUnique.mockResolvedValue({ isBanned: false });
  getEffectiveRole.mockResolvedValue('user');
  mutes.getMutedGuildIds.mockResolvedValue(new Set());
  mutes.setGuildObserverMute.mockResolvedValue(true);
  consumeGuildAction.mockResolvedValue(true);
});

describe('parsing and encoding', () => {
  test('parses /guild and .guild with a lower-cased verb and keeps the rest', () => {
    expect(commands.parseHudGuildCommand('/guild')).toEqual({ verb: '', rest: '' });
    expect(commands.parseHudGuildCommand('  .GUILD Apply VT  let me in ')).toEqual({ verb: 'apply', rest: 'VT  let me in' });
    expect(commands.parseHudGuildCommand('/guilds')).toBeNull();
    expect(commands.parseHudGuildCommand('/c hello')).toBeNull();
    expect(commands.parseHudGuildCommand(42)).toBeNull();
  });

  test('splits a trailing confirm and unquotes names', () => {
    expect(commands.splitConfirm('"Bob Smith" confirm')).toEqual({ text: 'Bob Smith', confirmed: true });
    expect(commands.splitConfirm('Bob')).toEqual({ text: 'Bob', confirmed: false });
    expect(commands.splitConfirm('confirm')).toEqual({ text: '', confirmed: true });
  });

  test('rows lose control characters and are clipped', () => {
    expect(commands.hudGuildRowText('a\u0000b\n  c')).toBe('a b c');
    const long = commands.hudGuildRowText('x'.repeat(500));
    expect(long).toHaveLength(commands.HUD_GUILD_VIEW_ROW_MAX);
    expect(long.endsWith('...')).toBe(true);
  });

  test('view bodies stay under the size budget, share a snapshot and cap the event count', () => {
    const rows = Array.from({ length: 400 }, (_, i) => ['t', `row ${i} ${'y'.repeat(90)}`]);
    const bodies = commands.hudGuildViewBodies('roster', rows, 'snap0001');
    expect(bodies).toHaveLength(commands.HUD_GUILD_VIEW_MAX_EVENTS);
    bodies.forEach((body, index) => {
      expect(body.length).toBeLessThanOrEqual(commands.HUD_GUILD_VIEW_BODY_MAX);
      expect(decode(body)).toMatchObject({ v: 'roster', s: 'snap0001', i: index, n: bodies.length });
    });
    const last = decode(bodies.at(-1)).r.at(-1);
    expect(last[0]).toBe('d');
    expect(last[1]).toMatch(/^\d+ more lines - open the overlay/);
    expect(decode(commands.hudGuildViewBodies('settings', [], 's')[0])).toEqual({ v: 'settings', s: 's', i: 0, n: 1, r: [] });
  });
});

describe('views', () => {
  test('roster lists members with online state, applications for managers and rank commands', async () => {
    service.listApplications.mockResolvedValue([{ id: 'a-1', applicantName: 'Dee', message: 'hi' }]);
    const rows = await commands.buildHudGuildView('me', 'roster');
    const texts = rows.map(([, text]) => text);
    expect(texts[0]).toBe('APPLICATIONS (1)');
    expect(texts).toContain('Dee: hi');
    expect(texts).toContain('MEMBERS 3/50 - 2 ONLINE');
    expect(rows).toContainEqual(['o', '* Ada (you) - Guild Master']);
    expect(rows).toContainEqual(['d', 'Bob - Officer']);
    expect(texts.some((text) => text.includes('/guild promote'))).toBe(true);

    service.getMembership.mockResolvedValue(membership('member'));
    const memberRows = (await commands.buildHudGuildView('me', 'roster')).map(([, text]) => text);
    expect(service.listApplications).toHaveBeenCalledTimes(1);
    expect(memberRows.some((text) => text.includes('/guild invite') || text.includes('/guild promote'))).toBe(false);
  });

  test('settings shows the guild, MOTD and only the commands the rank may use', async () => {
    const texts = (await commands.buildHudGuildView('me', 'settings')).map(([, text]) => text);
    expect(texts[0]).toBe('[VT] Vault Tec');
    expect(texts).toContain('We build camps');
    expect(texts).toContain('Raid at 8');
    expect(texts.find((text) => text.startsWith('Rank:'))).toContain('Colour: Sage');
    expect(texts.some((text) => text.includes('/guild disband'))).toBe(true);

    service.getMembership.mockResolvedValue(membership('member'));
    const memberTexts = (await commands.buildHudGuildView('me', 'settings')).map(([, text]) => text);
    expect(memberTexts.some((text) => text.includes('/guild motd') || text.includes('/guild disband'))).toBe(false);
    expect(memberTexts).toContain('/guild leave');
  });

  test('roster and settings tell a player with no guild to open the directory', async () => {
    service.getMembership.mockResolvedValue(null);
    expect((await commands.buildHudGuildView('me', 'roster'))[0]).toEqual(['h', 'NOT IN A GUILD']);
  });

  test('directory shows invites, applications and the right action per guild', async () => {
    service.getMyGuild.mockResolvedValue({ guild: null,
      invites: [{ id: 'i-1', guildId: 'g-2', guildTag: null, guildName: 'Free States', inviterName: 'Eve' }],
      applications: [{ id: 'ap-1', guildId: 'g-3', guildTag: 'BOS', guildName: 'Brotherhood' }] });
    const entry = (id, tag, name, recruitment, memberCount = 5) => ({ id, tag, name, recruitment, memberCount,
      maxMembers: 50, activeMembers7d: 2 });
    service.listDirectory.mockResolvedValue({ guilds: [entry('g-1', 'VT', 'Vault Tec', 'open'),
      entry('g-2', null, 'Free States', 'invite'), entry('g-3', 'BOS', 'Brotherhood', 'apply'),
      entry('g-4', 'RD', 'Raiders', 'apply', 50), entry('g-5', 'EN', 'Enclave', 'invite')] });
    const rows = await commands.buildHudGuildView('me', 'directory', 'a');
    const texts = rows.map(([, text]) => text);
    expect(service.listDirectory).toHaveBeenCalledWith({ q: 'a', limit: commands.HUD_GUILD_DIRECTORY_LIMIT });
    expect(texts).toContain('INVITES (1)');
    expect(texts).toContain('/guild accept "Free States" | /guild decline "Free States"');
    expect(texts).toContain('[BOS] Brotherhood - /guild withdraw BOS');
    expect(texts).toContain('GUILDS MATCHING "a"');
    const listed = texts.slice(texts.indexOf('GUILDS MATCHING "a"') + 1);
    const listedRow = (prefix) => listed.find((text) => text.startsWith(prefix));
    expect(listedRow('[VT]')).toMatch(/JOIN$/);
    expect(listedRow('Free States')).toMatch(/INVITED$/);
    expect(listedRow('[BOS]')).toMatch(/APPLIED$/);
    expect(listedRow('[RD]')).toMatch(/FULL$/);
    expect(listedRow('[EN]')).toMatch(/INVITE ONLY$/);
    expect(texts).toContain('/guild create <TAG> <name>');
  });
});

describe('commands', () => {
  test('view verbs return a view and no feedback', async () => {
    expect(await run('/guild roster')).toEqual({ feedback: '', views: ['roster'], changed: false, query: '' });
    expect(await run('/guild view directory vault tec')).toEqual({ feedback: '', views: ['directory'], changed: false, query: 'vault tec' });
    expect(await run('/guild find raiders')).toMatchObject({ views: ['directory'], query: 'raiders' });
    expect((await run('/guild view nonsense')).feedback).toBe(commands.HUD_GUILD_USAGE);
    expect((await run('/guild')).feedback).toBe(commands.HUD_GUILD_USAGE);
    expect((await run('/guild frobnicate')).feedback).toMatch(/^Unknown guild command "frobnicate"/);
  });

  test('join, apply, accept, decline and withdraw find the guild by tag or name', async () => {
    expect(await run('/guild join vt')).toEqual({ feedback: 'You joined [VT] Vault Tec.', views: ['directory'], changed: true, query: '' });
    expect(prismaMock.guild.findFirst.mock.calls[0][0].where).toEqual({ disbandedAt: null, tagNormalized: 'VT' });
    expect(prismaMock.guild.findFirst).toHaveBeenCalledTimes(1);
    expect(service.joinGuild).toHaveBeenCalledWith('me', 'g-1');

    await run('/guild apply VT please let me in');
    expect(service.applyToGuild).toHaveBeenCalledWith('me', 'g-1', 'please let me in');

    service.getMyGuild.mockResolvedValue({ guild: null, invites: [{ id: 'i-1', guildId: 'g-1' }], applications: [{ id: 'ap-1', guildId: 'g-1' }] });
    await run('/guild accept VT');
    expect(service.respondToInvite).toHaveBeenCalledWith('me', 'i-1', 'accept');
    await run('/guild decline VT');
    expect(service.respondToInvite).toHaveBeenLastCalledWith('me', 'i-1', 'decline');
    await run('/guild withdraw VT');
    expect(service.withdrawApplication).toHaveBeenCalledWith('me', 'ap-1');

    prismaMock.guild.findFirst.mockResolvedValue(null);
    expect((await run('/guild join ZZ')).feedback).toBe('No guild has the tag or name ZZ.');
  });

  test('a tag wins over a guild of the same name; a name is the fallback', async () => {
    prismaMock.guild.findFirst.mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'g-ash', name: 'Ash', tag: 'XX' });
    expect((await run('/guild join ash')).feedback).toBe('You joined [XX] Ash.');
    expect(prismaMock.guild.findFirst.mock.calls[0][0].where).toEqual({ disbandedAt: null, tagNormalized: 'ASH' });
    expect(prismaMock.guild.findFirst.mock.calls[1][0].where).toEqual({ disbandedAt: null, name: { equals: 'ash', mode: 'insensitive' } });
    expect(service.joinGuild).toHaveBeenCalledWith('me', 'g-ash');
  });

  test('apply takes a quoted multi-word name before the message', async () => {
    await run('/guild apply "Vault Tec" please let me in');
    expect(prismaMock.guild.findFirst.mock.calls[0][0].where.tagNormalized).toBe('VAULT TEC');
    expect(service.applyToGuild).toHaveBeenCalledWith('me', 'g-1', 'please let me in');
    expect(commands.splitGuildRef('"Two Words"')).toEqual({ ref: 'Two Words', tail: '' });
    expect(commands.splitGuildRef('VT hi there')).toEqual({ ref: 'VT', tail: 'hi there' });
  });

  test('banned accounts are refused before any guild action or view', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ isBanned: true });
    for (const body of ['/guild disband confirm', '/guild kick Bob confirm', '/guild motd hi', '/guild roster']) {
      expect(await run(body)).toEqual({ feedback: commands.GUILD_BANNED_MESSAGE, views: [], changed: false, query: '' });
    }
    expect(await commands.runGuildTextCommand('me', '/guild roster')).toBe(commands.GUILD_BANNED_MESSAGE);
    expect(service.disbandGuild).not.toHaveBeenCalled();
    expect(service.kickMember).not.toHaveBeenCalled();
    expect(service.updateGuild).not.toHaveBeenCalled();
    expect(service.listMembers).not.toHaveBeenCalled();
    prismaMock.user.findUnique.mockResolvedValue(null);
    expect((await run('/guild roster')).feedback).toBe(commands.GUILD_BANNED_MESSAGE);
  });

  test('leave, disband and claim need confirm', async () => {
    expect(await run('/guild leave')).toMatchObject({ feedback: 'Type /guild leave confirm to leave Vault Tec.', changed: false });
    expect(service.leaveGuild).not.toHaveBeenCalled();
    expect(await run('/guild leave confirm')).toMatchObject({ feedback: 'You left Vault Tec.', changed: true });
    expect(service.leaveGuild).toHaveBeenCalledWith('me', 'g-1');
    await run('/guild disband confirm');
    expect(service.disbandGuild).toHaveBeenCalledWith('g-1', 'me');
    await run('/guild claim confirm');
    expect(service.claimLeadership).toHaveBeenCalledWith('me', 'g-1');
  });

  test('member actions resolve roster names; kick and transfer need confirm', async () => {
    expect((await run('/guild kick bob')).feedback).toBe('Type /guild kick Bob confirm to remove Bob from the guild.');
    expect(service.kickMember).not.toHaveBeenCalled();
    await run('/guild kick bob confirm');
    expect(service.kickMember).toHaveBeenCalledWith('me', 'g-1', 'u-2');
    service.changeRank.mockResolvedValue('officer');
    expect((await run('/guild promote Cy')).feedback).toBe('Cy is now an Officer.');
    expect(service.changeRank).toHaveBeenCalledWith('me', 'g-1', 'u-3', 'promote');
    await run('/guild transfer Bob confirm');
    expect(service.transferLeadership).toHaveBeenCalledWith('me', 'g-1', 'u-2');

    resolvePrivateMessageRecipient.mockResolvedValue({ kind: 'none' });
    expect((await run('/guild demote Zed')).feedback).toBe('No member of your guild is named Zed.');
  });

  test('invite resolves an FCM player; approve and deny match the applicant', async () => {
    resolvePrivateMessageRecipient.mockResolvedValue({ kind: 'one', userId: 'u-9', name: 'Gus' });
    expect(await run('/guild invite gus')).toMatchObject({ feedback: 'Invite sent to Gus.', views: ['roster'], changed: true });
    expect(service.inviteUser).toHaveBeenCalledWith('me', 'g-1', 'u-9');
    resolvePrivateMessageRecipient.mockResolvedValue({ kind: 'many' });
    expect((await run('/guild invite gus')).feedback).toMatch(/^More than one FCM player/);

    service.listApplications.mockResolvedValue([{ id: 'a-1', applicantName: 'Dee' }]);
    expect((await run('/guild approve dee')).feedback).toBe('Dee joined the guild.');
    expect(service.reviewApplication).toHaveBeenCalledWith('me', 'g-1', 'a-1', 'approve');
    await run('/guild deny Dee');
    expect(service.reviewApplication).toHaveBeenLastCalledWith('me', 'g-1', 'a-1', 'deny');
    expect((await run('/guild approve Nobody')).feedback).toBe('No pending application from Nobody.');
  });

  test('settings commands map onto updateGuild', async () => {
    const cases = [
      ['/guild motd Raid at 9', { motd: 'Raid at 9' }],
      ['/guild motd clear', { motd: '' }],
      ['/guild desc We trade', { description: 'We trade' }],
      ['/guild rename "Vault Tec East"', { name: 'Vault Tec East' }],
      ['/guild tag vte', { tag: 'VTE' }],
      ['/guild recruit invite only', { recruitment: 'invite' }],
      ['/guild cap 30', { maxMembers: 30 }],
      ['/guild colour seafoam', { color: 'seafoam' }],
    ];
    for (const [body, update] of cases) {
      service.updateGuild.mockClear();
      expect(await run(body)).toMatchObject({ views: ['settings'], changed: true });
      expect(service.updateGuild).toHaveBeenCalledWith('me', 'g-1', update);
    }
    service.updateGuild.mockClear();
    expect((await run('/guild cap lots')).feedback).toMatch(/^Usage: \/guild cap/);
    expect((await run('/guild color plaid')).feedback).toMatch(/^Colours: /);
    expect(service.updateGuild).not.toHaveBeenCalled();
  });

  test('guildService refusals become feedback and other failures never throw', async () => {
    service.joinGuild.mockRejectedValueOnce(new service.GuildError(409, 'You are already in a guild.'));
    expect(await run('/guild join VT')).toEqual({ feedback: 'You are already in a guild.', views: [], changed: false, query: '' });
    service.joinGuild.mockRejectedValueOnce(new Error('db down'));
    expect((await run('/guild join VT')).feedback).toBe('That guild action failed. Try again.');
    service.getMembership.mockResolvedValue(null);
    expect((await run('/guild invite gus')).feedback).toBe('You are not in a guild.');
  });
});

describe('moderator guild-chat mutes', () => {
  test('only staff can mute, and the list is per moderator', async () => {
    expect((await run('/guild mute VT')).feedback).toBe('Only moderators can mute guild chats.');
    expect(mutes.setGuildObserverMute).not.toHaveBeenCalled();

    getEffectiveRole.mockResolvedValue('moderator');
    expect((await run('/guild mute VT')).feedback).toBe('[VT] Vault Tec is muted in your General feed.');
    expect(mutes.setGuildObserverMute).toHaveBeenLastCalledWith('me', 'g-1', true);
    expect((await run('/guild unmute VT')).feedback).toBe('[VT] Vault Tec shows in your General feed again.');
    expect(mutes.setGuildObserverMute).toHaveBeenLastCalledWith('me', 'g-1', false);
  });

  test('usage, unknown guilds, a full list and the muted list', async () => {
    getEffectiveRole.mockResolvedValue('admin');
    expect((await run('/guild mute')).feedback).toBe('Usage: /guild mute <TAG>');
    prismaMock.guild.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    expect((await run('/guild mute ZZ')).feedback).toBe('No guild has the tag or name ZZ.');
    mutes.setGuildObserverMute.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    expect((await run('/guild mute VT')).feedback).toMatch(/at most 200 guilds/);

    expect((await run('/guild muted')).feedback).toBe('No guild chats are muted.');
    mutes.getMutedGuildIds.mockResolvedValue(new Set(['g-1', 'g-gone']));
    prismaMock.guild.findMany.mockResolvedValue([{ id: 'g-1', name: 'Vault Tec', tag: 'VT' }]);
    mutes.setGuildObserverMute.mockClear();
    expect((await run('/guild muted')).feedback).toBe('Muted: [VT] Vault Tec');
    expect(prismaMock.guild.findMany.mock.calls.at(-1)[0].where).toEqual({ id: { in: ['g-1', 'g-gone'] }, disbandedAt: null });
    expect(mutes.setGuildObserverMute).toHaveBeenCalledWith('me', 'g-gone', false);
    expect(mutes.setGuildObserverMute).not.toHaveBeenCalledWith('me', 'g-1', false);
  });

  test('unmute finds a disbanded guild on the moderator list by its kept tag, and a full list drops disbanded guilds first', async () => {
    getEffectiveRole.mockResolvedValue('moderator');
    await run('/guild unmute VT');
    // Nothing muted: only the live lookup runs.
    expect(prismaMock.guild.findFirst.mock.calls[0][0].where).toEqual({ disbandedAt: null, tagNormalized: 'VT' });

    mutes.getMutedGuildIds.mockResolvedValue(new Set(['g-gone']));
    prismaMock.guild.findFirst.mockClear();
    prismaMock.guild.findFirst.mockResolvedValueOnce({ id: 'g-gone', name: 'Old Crew', tag: 'OC' });
    expect((await run('/guild unmute oc')).feedback).toBe('[OC] Old Crew shows in your General feed again.');
    expect(prismaMock.guild.findFirst.mock.calls[0][0].where).toEqual({ id: { in: ['g-gone'] }, tag: { equals: 'oc', mode: 'insensitive' } });
    expect(mutes.setGuildObserverMute).toHaveBeenLastCalledWith('me', 'g-gone', false);
    // By its old name when the tag does not match.
    prismaMock.guild.findFirst.mockClear();
    prismaMock.guild.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'g-gone', name: 'Old Crew', tag: 'OC' });
    await run('/guild unmute "Old Crew"');
    expect(prismaMock.guild.findFirst.mock.calls[1][0].where).toEqual({ id: { in: ['g-gone'] }, name: { equals: 'Old Crew', mode: 'insensitive' } });

    await run('/guild mute VT');
    expect(prismaMock.guild.findFirst.mock.calls.at(-1)[0].where).toEqual({ disbandedAt: null, tagNormalized: 'VT' });
    prismaMock.guild.findMany.mockResolvedValue([]);
    mutes.setGuildObserverMute.mockReset();
    mutes.setGuildObserverMute.mockResolvedValueOnce(false).mockResolvedValue(true);
    expect((await run('/guild mute VT')).feedback).toBe('[VT] Vault Tec is muted in your General feed.');
    expect(mutes.setGuildObserverMute.mock.calls).toEqual([['me', 'g-1', true], ['me', 'g-gone', false], ['me', 'g-1', true]]);
  });
});

describe('action budgets (same limits as the REST routes)', () => {
  test('each action spends its bucket; views, help and confirm prompts spend nothing', async () => {
    service.getMyGuild.mockResolvedValue({ guild: null, invites: [{ id: 'inv-1', guildId: 'g-1' }], applications: [] });
    resolvePrivateMessageRecipient.mockResolvedValue({ kind: 'one', userId: 'u-9', name: 'Gus' });
    service.listApplications.mockResolvedValue([{ id: 'app-1', applicantName: 'Gus' }]);
    const spent = async (body) => {
      consumeGuildAction.mockClear();
      await run(body);
      return consumeGuildAction.mock.calls.map(([, bucket]) => bucket);
    };
    expect(await spent('/guild create ZZ Zed')).toEqual(['create']);
    for (const body of ['/guild join VT', '/guild apply VT hi', '/guild accept VT', '/guild leave confirm']) {
      expect(await spent(body)).toEqual(['join']);
    }
    for (const body of ['/guild invite Gus', '/guild kick Bob confirm', '/guild promote Cy', '/guild approve Gus',
      '/guild motd hi', '/guild disband confirm', '/guild claim confirm']) {
      expect(await spent(body)).toEqual(['manage']);
    }
    for (const body of ['/guild roster', '/guild help', '/guild leave', '/guild kick Bob', '/guild motd', '/guild muted']) {
      expect(await spent(body)).toEqual([]);
    }
    expect(consumeGuildAction.mock.calls.every(([userId]) => userId === 'me')).toBe(true);
  });

  test('a spent budget refuses the action before guildService runs', async () => {
    consumeGuildAction.mockResolvedValue(false);
    expect((await run('/guild join VT')).feedback).toBe('Too many guild actions. Wait a minute and try again.');
    expect((await run('/guild leave confirm')).feedback).toBe('Too many guild actions. Wait a minute and try again.');
    expect(service.joinGuild).not.toHaveBeenCalled();
    expect(service.leaveGuild).not.toHaveBeenCalled();
    expect(prismaMock.guild.findFirst).not.toHaveBeenCalled();
  });
});

describe('text surfaces (overlay, website, Discord)', () => {
  test('help lists the moderator section only for staff', async () => {
    const plain = await commands.runGuildTextCommand('me', '/guild help');
    expect(plain).toMatch(/^GUILD COMMANDS\n/);
    expect(plain).not.toMatch(/MODERATORS/);
    getEffectiveRole.mockResolvedValue('moderator');
    expect(await commands.runGuildTextCommand('me', '/guild')).toMatch(/MODERATORS\n\/guild mute <TAG>/);
  });

  test('returns action feedback, a view as plain lines, and null for other text', async () => {
    expect(await commands.runGuildTextCommand('me', 'hello')).toBeNull();
    service.joinGuild.mockRejectedValueOnce(new service.GuildError(409, 'You are already in a guild.'));
    expect(await commands.runGuildTextCommand('me', '/guild join VT')).toBe('You are already in a guild.');
    const roster = await commands.runGuildTextCommand('me', '/guild roster');
    expect(roster.split('\n')).toEqual(expect.arrayContaining([expect.stringContaining('Ada'), expect.stringContaining('Bob')]));
  });
});
