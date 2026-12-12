'use strict';

/**
 * Guild service rules against an in-memory Prisma model (services/guilds/guildService).
 *
 * The model keeps committed rows in plain arrays. `$transaction` buffers its
 * guild_members inserts until commit (READ COMMITTED: another transaction's
 * uncommitted insert is invisible to count()), and `SELECT ... FOR UPDATE` on a
 * guild row takes a per-guild mutex held until commit or rollback. Without the
 * row lock two concurrent joins would both read the pre-insert count and
 * overfill the guild; the capacity test fails if the lock is removed.
 *
 * Spec: docs/product/guilds.md.
 */

jest.mock('../src/config/logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../src/config/prisma', () => ({ __esModule: true, default: mockPrisma }));
jest.mock('../src/websocket/handlers', () => ({
  __esModule: true,
  broadcastToUsers: (...args) => { mockNotifications.push(args); return Promise.resolve(1); },
  broadcastToGuildMembers: jest.fn().mockResolvedValue(0),
  isUserConnected: () => false,
}));
jest.mock('../src/services/cosmetics/cosmeticsService', () => ({
  __esModule: true,
  refreshCosmeticsFor: (...args) => { mockRefreshed.push(...args[0]); return Promise.resolve(); },
}));
jest.mock('../src/services/autoModService', () => ({
  __esModule: true,
  findProhibitedPhrase: async (text) => (/\bbozo\b/i.test(text) ? 'bozo' : null),
}));
jest.mock('../src/services/avatarService', () => ({ __esModule: true, buildAvatarUrl: () => null }));
jest.mock('../src/services/blockService', () => ({ __esModule: true, getBlockedIds: async () => new Set() }));

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-02T12:00:00.000Z');
const ago = days => new Date(NOW.getTime() - days * DAY);
const uid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const mockNotifications = [];
const mockRefreshed = [];

// ── In-memory store ──────────────────────────────────────────────────────────

let db;
let locks;
let lockOrder;

function reset() {
  db = { users: [], guilds: [], members: [], invites: [], applications: [], holds: [], audits: [], settings: [] };
  locks = new Map();
  lockOrder = [];
  mockNotifications.length = 0;
  mockRefreshed.length = 0;
}

function uniqueError(target) {
  return Object.assign(new Error('Unique constraint failed'), { code: 'P2002', meta: { target } });
}

function cmp(value, cond, row) {
  if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
    if ('not' in cond) return value !== cond.not;
    if ('in' in cond) return cond.in.includes(value);
    if ('gt' in cond) return value > cond.gt;
    if ('lt' in cond) return value < cond.lt;
    if ('lte' in cond) return value <= cond.lte;
    if ('decrement' in cond) return true;
    return Object.entries(cond).every(([k, v]) => cmp(row?.[k], v, row));
  }
  return value === cond;
}

function matches(row, where = {}, relations = {}) {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'guildId_applicantId') return row.guildId === cond.guildId && row.applicantId === cond.applicantId;
    if (key === 'guildId_inviteeId') return row.guildId === cond.guildId && row.inviteeId === cond.inviteeId;
    if (relations[key]) return matches(relations[key](row) || {}, cond);
    return cmp(row[key], cond, row);
  });
}

function apply(row, data) {
  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === 'object' && 'decrement' in value) row[key] -= value.decrement;
    else if (value && typeof value === 'object' && 'increment' in value) row[key] += value.increment;
    else row[key] = value;
  }
  return row;
}

const userOf = row => db.users.find(u => u.id === row.userId);

function guildDefaults(data) {
  return {
    tag: null, tagNormalized: null, description: null, motd: null, emblemUrl: null, recruitment: 'open',
    maxMembers: 50, memberCount: 0, activeMembers7d: 0, messages7d: 0, activityScore: 0, activityComputedAt: null,
    tagChangedAt: null, tagChangeTimes: [], lastMessageAt: null, disbandedAt: null, createdAt: NOW, updatedAt: NOW, colorPresetId: 'white', ...data,
  };
}

function modelApi(pendingMembers) {
  const allMembers = () => (pendingMembers ? [...db.members, ...pendingMembers] : db.members);
  return {
    guild: {
      findUnique: async ({ where }) => db.guilds.find(g => matches(g, where)) ?? null,
      findFirst: async ({ where }) => db.guilds.find(g => matches(g, where)) ?? null,
      findMany: async ({ where } = {}) => db.guilds.filter(g => matches(g, where)),
      create: async ({ data }) => {
        for (const g of db.guilds) {
          if (data.nameNormalized && g.nameNormalized === data.nameNormalized) throw uniqueError(['name_normalized']);
          if (data.tagNormalized && g.tagNormalized === data.tagNormalized) throw uniqueError(['tag_normalized']);
        }
        const row = guildDefaults(data); db.guilds.push(row); return row;
      },
      update: async ({ where, data }) => apply(db.guilds.find(g => matches(g, where)), data),
      updateMany: async ({ where, data }) => { const rows = db.guilds.filter(g => matches(g, where)); rows.forEach(r => apply(r, data)); return { count: rows.length }; },
    },
    guildMember: {
      findUnique: async ({ where, include }) => {
        const row = allMembers().find(m => matches(m, where));
        if (!row) return null;
        const out = { ...row };
        if (include?.guild) out.guild = db.guilds.find(g => g.id === row.guildId);
        if (include?.user) out.user = userOf(row);
        return out;
      },
      findFirst: async ({ where, orderBy }) => {
        let rows = allMembers().filter(m => matches(m, where, { user: userOf }));
        if (orderBy) rows = [...rows].sort((a, b) => a.joinedAt - b.joinedAt);
        return rows[0] ?? null;
      },
      findMany: async ({ where } = {}) => allMembers().filter(m => matches(m, where, { user: userOf })),
      count: async ({ where }) => allMembers().filter(m => matches(m, where)).length,
      create: async ({ data }) => {
        if (allMembers().some(m => m.userId === data.userId)) throw uniqueError(['user_id']);
        const row = { lastActiveAt: null, ...data };
        (pendingMembers ?? db.members).push(row);
        // A real INSERT is a round trip; competing transactions run meanwhile.
        if (pendingMembers) await new Promise(setImmediate);
        return row;
      },
      updateMany: async ({ where, data }) => { const rows = allMembers().filter(m => matches(m, where)); rows.forEach(r => apply(r, data)); return { count: rows.length }; },
      deleteMany: async ({ where }) => {
        const before = db.members.length; db.members = db.members.filter(m => !matches(m, where));
        return { count: before - db.members.length };
      },
    },
    guildInvite: {
      findUnique: async ({ where }) => db.invites.find(i => matches(i, where)) ?? null,
      upsert: async ({ where, create, update }) => {
        const row = db.invites.find(i => matches(i, where));
        if (row) return apply(row, update);
        db.invites.push({ ...create }); return create;
      },
      update: async ({ where, data }) => apply(db.invites.find(i => matches(i, where)), data),
      updateMany: async ({ where, data }) => { const rows = db.invites.filter(i => matches(i, where)); rows.forEach(r => apply(r, data)); return { count: rows.length }; },
    },
    guildApplication: {
      findUnique: async ({ where }) => db.applications.find(a => matches(a, where)) ?? null,
      count: async ({ where }) => db.applications.filter(a => matches(a, where)).length,
      upsert: async ({ where, create, update }) => {
        const row = db.applications.find(a => matches(a, where));
        if (row) return apply(row, update);
        db.applications.push({ ...create }); return create;
      },
      update: async ({ where, data }) => apply(db.applications.find(a => matches(a, where)), data),
      updateMany: async ({ where, data }) => { const rows = db.applications.filter(a => matches(a, where)); rows.forEach(r => apply(r, data)); return { count: rows.length }; },
    },
    guildNameHold: {
      findFirst: async ({ where }) => db.holds.find(h => matches(h, where)) ?? null,
      create: async ({ data }) => { db.holds.push(data); return data; },
    },
    user: { findUnique: async ({ where }) => db.users.find(u => u.id === where.id) ?? null },
    moderationSetting: { findUnique: async () => null },
    auditLog: { create: async ({ data }) => { db.audits.push(data); return { id: 'audit' }; } },
  };
}

function acquire(guildId) {
  const previous = locks.get(guildId) ?? Promise.resolve();
  let release;
  const held = new Promise(resolve => { release = resolve; });
  locks.set(guildId, previous.then(() => held));
  return previous.then(() => release);
}

const mockPrisma = {
  ...modelApi(null),
  $transaction: async (callback) => {
    const pending = [];
    const releases = [];
    const tx = {
      ...modelApi(pending),
      $queryRaw: async (strings, ...values) => {
        const sql = strings.join('?');
        if (/FOR UPDATE/.test(sql)) {
          const guildId = values[0];
          releases.push(await acquire(guildId));
          lockOrder.push(guildId);
          // Yield so a competing transaction can interleave if the lock were missing.
          await new Promise(setImmediate);
          const guild = db.guilds.find(g => g.id === guildId);
          return guild ? [{ max_members: guild.maxMembers, disbanded_at: guild.disbandedAt }] : [];
        }
        return [];
      },
    };
    // Snapshot guild/invite/application rows so a rollback restores them.
    const snapshot = JSON.stringify({ guilds: db.guilds, invites: db.invites, applications: db.applications });
    try {
      const result = await callback(tx);
      for (const row of pending) {
        if (db.members.some(m => m.userId === row.userId)) throw uniqueError(['user_id']);
        db.members.push(row);
      }
      return result;
    } catch (error) {
      const restored = JSON.parse(snapshot, (_key, value) => (typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) ? new Date(value) : value));
      db.guilds = restored.guilds; db.invites = restored.invites; db.applications = restored.applications;
      throw error;
    } finally {
      releases.forEach(release => release());
    }
  },
};

const guilds = require('../src/services/guilds/guildService');

function addUser(n, extra = {}) {
  const user = { id: uid(n), username: `user${n}`, chatName: null, discordUsername: null, discordDisplayName: null, steamDisplayName: null, installToken: null,
    discordId: `1000000000000000${n}`, createdAt: ago(30), isBanned: false, bannedUntil: null, isMuted: false, muteExpiresAt: null, ...extra };
  db.users.push(user);
  return user;
}

function addGuild(n, extra = {}) {
  const guild = guildDefaults({ id: uid(9000 + n), name: `Guild ${n}`, nameNormalized: `guild ${n}`, masterId: null, ...extra });
  db.guilds.push(guild);
  return guild;
}

function addMember(guild, user, rank = 'member', extra = {}) {
  db.members.push({ id: uid(5000 + db.members.length), guildId: guild.id, userId: user.id, rank, joinedAt: ago(100), lastActiveAt: ago(1), ...extra });
  guild.memberCount = db.members.filter(m => m.guildId === guild.id).length;
  if (rank === 'master') guild.masterId = user.id;
}

beforeEach(() => {
  reset();
  guilds.resetGuildActivityThrottle?.();
});

describe('creating a guild', () => {
  test('creates the guild with the creator as Guild Master and cancels their pending invites/applications', async () => {
    const creator = addUser(1);
    const other = addGuild(1, { recruitment: 'apply' });
    db.invites.push({ id: uid(70), guildId: other.id, inviteeId: creator.id, inviterId: uid(99), status: 'pending', createdAt: ago(1) });
    db.applications.push({ id: uid(71), guildId: other.id, applicantId: creator.id, status: 'pending', createdAt: ago(1) });

    const result = await guilds.createGuild(creator.id, { name: '  Vault   Dwellers ', tag: 'vd76', recruitment: 'apply' }, NOW);

    expect(result).toMatchObject({ name: 'Vault Dwellers', tag: 'VD76', recruitment: 'apply', memberCount: 1 });
    expect(db.members).toEqual([expect.objectContaining({ userId: creator.id, rank: 'master', guildId: result.id })]);
    expect(db.guilds.find(g => g.id === result.id)).toMatchObject({ masterId: creator.id, nameNormalized: 'vault dwellers', tagNormalized: 'VD76', tagChangedAt: null });
    expect(db.invites[0].status).toBe('cancelled');
    expect(db.applications[0].status).toBe('cancelled');
    expect(mockRefreshed).toContain(creator.id);
  });

  test('one guild per user', async () => {
    const user = addUser(1);
    addMember(addGuild(1), user, 'member');
    await expect(guilds.createGuild(user.id, { name: 'Second' }, NOW)).rejects.toMatchObject({ status: 409 });
  });

  test.each([
    ['a new account', { createdAt: ago(2) }, 403],
    ['a banned account', { isBanned: true }, 403],
    ['an account without Discord', { discordId: null }, 403],
    ['a muted account', { isMuted: true }, 403],
  ])('refuses %s', async (_label, extra, status) => {
    const user = addUser(1, extra);
    await expect(guilds.createGuild(user.id, { name: 'Raiders' }, NOW)).rejects.toMatchObject({ status });
  });

  test('names are unique ignoring case and held for 30 days after disband', async () => {
    const user = addUser(1);
    addGuild(1, { name: 'Raiders', nameNormalized: 'raiders' });
    await expect(guilds.createGuild(user.id, { name: 'RAIDERS' }, NOW)).rejects.toMatchObject({ status: 409 });
    db.holds.push({ id: uid(80), guildId: uid(81), nameNormalized: 'free folk', tagNormalized: 'FF', releasedAt: new Date(NOW.getTime() + DAY), createdAt: NOW });
    await expect(guilds.createGuild(user.id, { name: 'Free Folk' }, NOW)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/recently disbanded/) });
    await expect(guilds.createGuild(user.id, { name: 'New Folk', tag: 'ff' }, NOW)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/recently disbanded/) });
  });

  test('tags run the moderation pipeline before uniqueness', async () => {
    const user = addUser(1);
    addGuild(1, { tag: 'TAKEN', tagNormalized: 'TAKEN' });
    await expect(guilds.createGuild(user.id, { name: 'One', tag: 'a' }, NOW)).rejects.toMatchObject({ status: 400 });
    await expect(guilds.createGuild(user.id, { name: 'Two', tag: 'staff' }, NOW)).rejects.toMatchObject({ status: 400, message: 'That tag is reserved.' });
    await expect(guilds.createGuild(user.id, { name: 'Three', tag: 'bozo' }, NOW)).rejects.toMatchObject({ status: 400 });
    await expect(guilds.createGuild(user.id, { name: 'Four', tag: 'taken' }, NOW)).rejects.toMatchObject({ status: 409 });
    await expect(guilds.createGuild(user.id, { name: 'Bozo Crew' }, NOW)).rejects.toMatchObject({ status: 400 });
  });
});

describe('tag changes', () => {
  test('the Guild Master can change the tag 3 times in any 30 days', async () => {
    const gm = addUser(1);
    const guild = addGuild(1, { tag: 'OLD', tagNormalized: 'OLD' });
    addMember(guild, gm, 'master');
    const at = days => new Date(NOW.getTime() + days * DAY);

    const first = await guilds.updateGuild(gm.id, guild.id, { tag: 'ONE' }, NOW);
    expect(db.guilds[0]).toMatchObject({ tag: 'ONE', tagNormalized: 'ONE', tagChangedAt: NOW, tagChangeTimes: [NOW] });
    expect(first).toMatchObject({ tagChangesLeft: 2, nextTagChangeAt: null, tagChangedAt: null });
    expect(mockRefreshed).toContain(gm.id);

    await guilds.updateGuild(gm.id, guild.id, { tag: 'TWO' }, at(1));
    const third = await guilds.updateGuild(gm.id, guild.id, { tag: 'THREE' }, at(2));
    expect(third).toMatchObject({ tagChangesLeft: 0, nextTagChangeAt: at(30).toISOString(), tagChangedAt: NOW.toISOString() });

    await expect(guilds.updateGuild(gm.id, guild.id, { tag: 'FOUR' }, at(29))).rejects.toMatchObject({ status: 429, code: 'tag_cooldown' });
    // The first change leaves the window after 30 days, freeing one change.
    await guilds.updateGuild(gm.id, guild.id, { tag: 'FOUR' }, at(30));
    expect(db.guilds[0].tag).toBe('FOUR');
    expect(db.guilds[0].tagChangeTimes).toEqual([at(1), at(2), at(30)]);
    await expect(guilds.updateGuild(gm.id, guild.id, { tag: 'FIVE' }, at(30.5))).rejects.toMatchObject({ status: 429 });
  });

  test('a tag changed before the change history existed counts as one change', async () => {
    const gm = addUser(1);
    const guild = addGuild(1, { tag: 'OLD', tagNormalized: 'OLD', tagChangedAt: NOW });
    addMember(guild, gm, 'master');
    const at = days => new Date(NOW.getTime() + days * DAY);

    await guilds.updateGuild(gm.id, guild.id, { tag: 'TWO' }, at(1));
    await guilds.updateGuild(gm.id, guild.id, { tag: 'THREE' }, at(2));
    expect(db.guilds[0].tagChangeTimes).toEqual([NOW, at(1), at(2)]);
    await expect(guilds.updateGuild(gm.id, guild.id, { tag: 'FOUR' }, at(3))).rejects.toMatchObject({ status: 429 });
  });

  test('officers set the motd but not GM-only settings; members set neither', async () => {
    const gm = addUser(1); const officer = addUser(2); const member = addUser(3);
    const guild = addGuild(1);
    addMember(guild, gm, 'master'); addMember(guild, officer, 'officer'); addMember(guild, member, 'member');
    await guilds.updateGuild(officer.id, guild.id, { motd: 'Raid at 8' }, NOW);
    expect(db.guilds[0].motd).toBe('Raid at 8');
    await expect(guilds.updateGuild(officer.id, guild.id, { tag: 'NOPE' }, NOW)).rejects.toMatchObject({ status: 403 });
    await expect(guilds.updateGuild(member.id, guild.id, { motd: 'hi' }, NOW)).rejects.toMatchObject({ status: 403 });
  });
});

describe('recruitment modes', () => {
  test('open guilds take direct joins; apply and invite guilds refuse them', async () => {
    const user = addUser(1);
    const open = addGuild(1, { recruitment: 'open' });
    const apply = addGuild(2, { recruitment: 'apply' });
    const invite = addGuild(3, { recruitment: 'invite' });
    await expect(guilds.joinGuild(user.id, apply.id, NOW)).rejects.toMatchObject({ status: 403 });
    await expect(guilds.joinGuild(user.id, invite.id, NOW)).rejects.toMatchObject({ status: 403 });
    await guilds.joinGuild(user.id, open.id, NOW);
    expect(db.members).toEqual([expect.objectContaining({ guildId: open.id, userId: user.id, rank: 'member' })]);
    expect(db.guilds.find(g => g.id === open.id).memberCount).toBe(1);
    await expect(guilds.joinGuild(user.id, open.id, NOW)).rejects.toMatchObject({ status: 409 });
  });

  test('applications: only apply guilds, at most 3 pending, approval joins and cancels the rest', async () => {
    const applicant = addUser(1); const officer = addUser(2);
    const targets = [1, 2, 3, 4].map(n => addGuild(n, { recruitment: 'apply' }));
    addMember(targets[0], officer, 'officer');

    const first = await guilds.applyToGuild(applicant.id, targets[0].id, 'let me in', NOW);
    await expect(guilds.applyToGuild(applicant.id, targets[0].id, 'again', NOW)).rejects.toMatchObject({ status: 409 });
    await guilds.applyToGuild(applicant.id, targets[1].id, null, NOW);
    await guilds.applyToGuild(applicant.id, targets[2].id, null, NOW);
    await expect(guilds.applyToGuild(applicant.id, targets[3].id, null, NOW)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/at most 3/) });
    expect(mockNotifications.some(([payload]) => payload.type === 'guild:application')).toBe(true);

    await guilds.reviewApplication(officer.id, targets[0].id, first.id, 'approve', NOW);
    expect(db.members.find(m => m.userId === applicant.id)).toMatchObject({ guildId: targets[0].id, rank: 'member' });
    const statuses = Object.fromEntries(db.applications.map(a => [a.guildId, a.status]));
    expect(statuses).toEqual({ [targets[0].id]: 'approved', [targets[1].id]: 'cancelled', [targets[2].id]: 'cancelled' });
  });

  test('applications and invites expire after 7 days', async () => {
    const officer = addUser(1); const user = addUser(2);
    const guild = addGuild(1, { recruitment: 'apply' });
    addMember(guild, officer, 'officer');
    db.applications.push({ id: uid(60), guildId: guild.id, applicantId: user.id, status: 'pending', createdAt: ago(8) });
    await expect(guilds.reviewApplication(officer.id, guild.id, uid(60), 'approve', NOW)).rejects.toMatchObject({ status: 410 });
    db.invites.push({ id: uid(61), guildId: guild.id, inviteeId: user.id, inviterId: officer.id, status: 'pending', createdAt: ago(8) });
    await expect(guilds.respondToInvite(user.id, uid(61), 'accept', NOW)).rejects.toMatchObject({ status: 410 });
  });

  test('members cannot invite; accepting an invite joins and cancels other pending invites', async () => {
    const officer = addUser(1); const member = addUser(2); const invitee = addUser(3);
    const guild = addGuild(1, { recruitment: 'invite' });
    const other = addGuild(2, { recruitment: 'invite' });
    addMember(guild, officer, 'officer'); addMember(guild, member, 'member');
    await expect(guilds.inviteUser(member.id, guild.id, invitee.id, NOW)).rejects.toMatchObject({ status: 403 });

    const invite = await guilds.inviteUser(officer.id, guild.id, invitee.id, NOW);
    expect(mockNotifications.find(([payload]) => payload.type === 'guild:invite')[1]).toEqual([invitee.id]);
    db.invites.push({ id: uid(62), guildId: other.id, inviteeId: invitee.id, inviterId: uid(98), status: 'pending', createdAt: ago(1) });

    await guilds.respondToInvite(invitee.id, invite.id, 'accept', NOW);
    expect(db.members.find(m => m.userId === invitee.id)).toMatchObject({ guildId: guild.id });
    expect(db.invites.map(i => i.status).sort()).toEqual(['accepted', 'cancelled']);
  });
});

describe('capacity under the guild row lock', () => {
  test('concurrent joins never exceed max_members', async () => {
    const guild = addGuild(1, { recruitment: 'open', maxMembers: 2 });
    const users = [1, 2, 3, 4, 5].map(n => addUser(n));
    const results = await Promise.allSettled(users.map(user => guilds.joinGuild(user.id, guild.id, NOW)));
    const joined = results.filter(r => r.status === 'fulfilled').length;
    expect(joined).toBe(2);
    expect(db.members.filter(m => m.guildId === guild.id)).toHaveLength(2);
    expect(results.filter(r => r.status === 'rejected').every(r => r.reason.status === 409 && /full/.test(r.reason.message))).toBe(true);
    expect(lockOrder.filter(id => id === guild.id)).toHaveLength(5);
  });

  test('a full guild refuses an invite accept and leaves the invite pending', async () => {
    const officer = addUser(1); const invitee = addUser(2);
    const guild = addGuild(1, { maxMembers: 2 });
    addMember(guild, officer, 'officer'); addMember(guild, addUser(3), 'member');
    db.invites.push({ id: uid(63), guildId: guild.id, inviteeId: invitee.id, inviterId: officer.id, status: 'pending', createdAt: ago(1) });
    await expect(guilds.respondToInvite(invitee.id, uid(63), 'accept', NOW)).rejects.toMatchObject({ status: 409 });
    expect(db.invites[0].status).toBe('pending');
    expect(db.members.some(m => m.userId === invitee.id)).toBe(false);
  });
});

describe('ranks and leadership', () => {
  test('kick rules and Guild Master leave refusal', async () => {
    const gm = addUser(1); const officer = addUser(2); const officer2 = addUser(3); const member = addUser(4);
    const guild = addGuild(1);
    addMember(guild, gm, 'master'); addMember(guild, officer, 'officer'); addMember(guild, officer2, 'officer'); addMember(guild, member, 'member');
    await expect(guilds.kickMember(officer.id, guild.id, officer2.id)).rejects.toMatchObject({ status: 403 });
    await guilds.kickMember(officer.id, guild.id, member.id);
    expect(db.members.some(m => m.userId === member.id)).toBe(false);
    expect(db.guilds[0].memberCount).toBe(3);
    await expect(guilds.leaveGuild(gm.id, guild.id)).rejects.toMatchObject({ status: 409 });
    await guilds.leaveGuild(officer2.id, guild.id);
    expect(db.members.map(m => m.userId).sort()).toEqual([gm.id, officer.id].sort());
  });

  test('an Officer can claim leadership only after 60 days of Guild Master inactivity', async () => {
    const gm = addUser(1); const officer = addUser(2);
    const guild = addGuild(1);
    addMember(guild, gm, 'master', { lastActiveAt: ago(59) }); addMember(guild, officer, 'officer');
    await expect(guilds.claimLeadership(officer.id, guild.id, NOW)).rejects.toMatchObject({ status: 409 });
    db.members.find(m => m.userId === gm.id).lastActiveAt = ago(60);
    await guilds.claimLeadership(officer.id, guild.id, NOW);
    expect(db.guilds[0].masterId).toBe(officer.id);
    expect(Object.fromEntries(db.members.map(m => [m.userId, m.rank]))).toEqual({ [gm.id]: 'officer', [officer.id]: 'master' });
  });

  test('succession promotes the longest-serving Officer when the master is gone', async () => {
    const newer = addUser(2); const older = addUser(3);
    const guild = addGuild(1, { masterId: uid(1) });
    addMember(guild, newer, 'officer', { joinedAt: ago(10) }); addMember(guild, older, 'officer', { joinedAt: ago(50) });
    await expect(guilds.resolveSuccession(guild.id, NOW)).resolves.toBe('promoted');
    expect(db.guilds[0].masterId).toBe(older.id);
  });

  test('succession treats a permanently banned master as gone but keeps a temporarily banned one', async () => {
    const gm = addUser(1, { isBanned: true, bannedUntil: new Date(NOW.getTime() + DAY) }); const officer = addUser(2);
    const guild = addGuild(1);
    addMember(guild, gm, 'master'); addMember(guild, officer, 'officer');
    await expect(guilds.resolveSuccession(guild.id, NOW)).resolves.toBe('ok');
    gm.bannedUntil = null;
    await expect(guilds.resolveSuccession(guild.id, NOW)).resolves.toBe('promoted');
    expect(db.guilds[0].masterId).toBe(officer.id);
  });

  test('with no Officer the guild is disbanded: name/tag freed into a 30-day hold, members removed, pending requests cancelled', async () => {
    const member = addUser(2);
    const guild = addGuild(1, { masterId: null, tag: 'GONE', tagNormalized: 'GONE' });
    addMember(guild, member, 'member');
    db.invites.push({ id: uid(64), guildId: guild.id, inviteeId: uid(97), inviterId: member.id, status: 'pending', createdAt: ago(1) });
    await expect(guilds.resolveSuccession(guild.id, NOW)).resolves.toBe('disbanded');
    expect(db.guilds[0]).toMatchObject({ disbandedAt: NOW, nameNormalized: null, tagNormalized: null, memberCount: 0 });
    expect(db.holds[0]).toMatchObject({ nameNormalized: 'guild 1', tagNormalized: 'GONE', releasedAt: new Date(NOW.getTime() + 30 * DAY) });
    expect(db.members).toEqual([]);
    expect(db.invites[0].status).toBe('cancelled');
    expect(mockNotifications.some(([payload]) => payload.type === 'guild:disbanded')).toBe(true);
  });
});

describe('activity touch', () => {
  test('writes last_active_at at most once per hour per user', async () => {
    const user = addUser(1);
    const guild = addGuild(1);
    addMember(guild, user, 'member', { lastActiveAt: null });
    const t0 = NOW.getTime();
    guilds.touchGuildActivity(user.id, t0);
    guilds.touchGuildActivity(user.id, t0 + 30 * 60 * 1000);
    await new Promise(setImmediate);
    expect(db.members[0].lastActiveAt).toEqual(new Date(t0));
    guilds.touchGuildActivity(user.id, t0 + 61 * 60 * 1000);
    await new Promise(setImmediate);
    expect(db.members[0].lastActiveAt).toEqual(new Date(t0 + 61 * 60 * 1000));
  });
});
