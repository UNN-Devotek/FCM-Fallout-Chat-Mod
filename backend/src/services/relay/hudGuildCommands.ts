/**
 * The guild system for the in-game HUD widget: directory, roster, settings and every guild
 * action the overlay offers except emblem upload.
 *
 * The HUD has no forms or buttons, so the player types `/guild <verb> ...` (sent on the
 * General transport and intercepted by the relay before ingestion). Every action calls the
 * same guildService function as the overlay's REST routes, so membership, rank, recruitment,
 * eligibility, blocks, profanity and capacity rules and the overlay notifications all apply.
 *
 * The three overlay sub-tabs (ROSTER, SETTINGS, DIRECTORY) are rendered here as short text
 * rows and pushed to the player's guild-capable HUD subscribers as private `system` events:
 *
 *   body = FCMGUILDVIEW/1;{"v":"roster","s":"<snapshot>","i":0,"n":2,"r":[["h","MEMBERS 3/50"],...]}
 *
 * A view may span several events (`i` of `n`, same `s`) so no body exceeds
 * HUD_GUILD_VIEW_BODY_MAX. Row kinds: h header, t text, a accent, o online, d dim, w warning.
 */

import { v4 as uuidv4 } from 'uuid';
import prisma from '../../config/prisma';
import logger from '../../config/logger';
import { FREE_COLORS } from '../cosmetics/presets';
import {
  GuildError,
  applyToGuild,
  changeRank,
  claimLeadership,
  createGuild,
  disbandGuild,
  getMembership,
  getMyGuild,
  inviteUser,
  joinGuild,
  kickMember,
  leaveGuild,
  listApplications,
  listDirectory,
  listMembers,
  respondToInvite,
  reviewApplication,
  transferLeadership,
  updateGuild,
  withdrawApplication,
} from '../guilds/guildService';
import {
  GUILD_GM_MAX_MEMBERS,
  GUILD_MIN_MAX_MEMBERS,
  canManageRecruits,
  canSetMotd,
  isGuildMaster,
  type GuildRank,
} from '../guilds/guildPolicy';
import { GUILD_OBSERVER_MUTE_LIMIT, getMutedGuildIds, setGuildObserverMute } from '../guilds/guildObserverMutes';
import { getEffectiveRole, isPrivilegedRole } from '../userRoleService';
import { GUILD_ACTION_LIMITED_MESSAGE, consumeGuildAction, type GuildActionBucket } from '../guilds/guildActionRateLimit';
import { resolvePrivateMessageRecipient } from './hudPrivateMessages';
import { MIN_HUD_GUILD_MESSAGES_VERSION } from './clientCapability';

export const HUD_GUILD_VIEW_EVENT = 'FCMGUILDVIEW/1;';
/** Largest view event body; production nameplate events already carry bodies of this size. */
export const HUD_GUILD_VIEW_BODY_MAX = 1400;
/** A view never spans more events than this, so it cannot crowd out the xScal queue. */
export const HUD_GUILD_VIEW_MAX_EVENTS = 5;
export const HUD_GUILD_VIEW_ROW_MAX = 110;
export const HUD_GUILD_DIRECTORY_LIMIT = 20;
export const HUD_GUILD_ROSTER_LIMIT = 60;
export const HUD_GUILD_USAGE = 'Guild commands: /guild help';
/** Reply to a view command from a widget older than the guild views (2.10.156). */
export const HUD_GUILD_VIEWS_NEED_UPDATE = `Guild views need HUD ${MIN_HUD_GUILD_MESSAGES_VERSION} or newer. Update the HUD mod.`;

export type HudGuildView = 'roster' | 'settings' | 'directory';
export type HudGuildRowKind = 'h' | 't' | 'a' | 'o' | 'd' | 'w';
export type HudGuildRow = [HudGuildRowKind, string];

export interface HudGuildCommand {
  verb: string;
  rest: string;
}

export interface HudGuildCommandResult {
  /** Private feedback for the g= carrier; empty for a plain view request. */
  feedback: string;
  /** Views to push to the player after the command. */
  views: HudGuildView[];
  /** Directory search text for a directory view. */
  query: string;
  /** True when guild state changed and the membership marker must be refreshed. */
  changed: boolean;
}

const VIEW_ALIASES: Record<string, HudGuildView> = {
  roster: 'roster', members: 'roster',
  settings: 'settings', info: 'settings',
  directory: 'directory', list: 'directory', find: 'directory', search: 'directory',
};

const RANK_LABELS: Record<GuildRank, string> = { master: 'Guild Master', officer: 'Officer', member: 'Member' };
const RECRUITMENT_LABELS: Record<string, string> = { open: 'Open', apply: 'Apply', invite: 'Invite only' };

/** `/guild ...` (or `.guild ...`); null for any other body. */
export function parseHudGuildCommand(body: unknown): HudGuildCommand | null {
  if (typeof body !== 'string') return null;
  const match = /^[/.]guild(?:\s+([\s\S]*))?$/i.exec(body.trim());
  if (!match) return null;
  const tail = (match[1] ?? '').trim();
  const space = tail.search(/\s/);
  const verb = (space < 0 ? tail : tail.slice(0, space)).toLowerCase();
  const rest = space < 0 ? '' : tail.slice(space + 1).trim();
  return { verb, rest };
}

/** Strip control characters and clip one display row. */
export function hudGuildRowText(value: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > HUD_GUILD_VIEW_ROW_MAX ? `${clean.slice(0, HUD_GUILD_VIEW_ROW_MAX - 3)}...` : clean;
}

function row(kind: HudGuildRowKind, text: string): HudGuildRow {
  return [kind, hudGuildRowText(text)];
}

function guildLabel(guild: { tag: string | null; name: string }): string {
  return guild.tag ? `[${guild.tag}] ${guild.name}` : guild.name;
}

/** The command reference for a guild ref: its tag, otherwise its quoted name. */
function guildRef(guild: { tag: string | null; name: string }): string {
  return guild.tag ?? (/\s/.test(guild.name) ? `"${guild.name}"` : guild.name);
}

/** A quoted or bare name; trailing `confirm` is reported separately. */
export function splitConfirm(rest: string): { text: string; confirmed: boolean } {
  const match = /^([\s\S]*?)\s+confirm$/i.exec(rest.trim());
  const text = (match ? match[1] : rest).trim();
  const confirmed = !!match || rest.trim().toLowerCase() === 'confirm';
  return { text: text.toLowerCase() === 'confirm' ? '' : unquote(text), confirmed };
}

/** Split a leading guild ref (`TAG`, `name` or `"two words"`) from the text after it. */
export function splitGuildRef(rest: string): { ref: string; tail: string } {
  const trimmed = rest.trim();
  const quoted = /^"([^"]*)"(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (quoted) return { ref: quoted[1].trim(), tail: (quoted[2] ?? '').trim() };
  const space = trimmed.search(/\s/);
  return space < 0 ? { ref: trimmed, tail: '' } : { ref: trimmed.slice(0, space), tail: trimmed.slice(space + 1).trim() };
}

function unquote(text: string): string {
  const trimmed = text.trim();
  return /^"[\s\S]*"$/.test(trimmed) ? trimmed.slice(1, -1).trim() : trimmed;
}

/**
 * Split serialized view rows into event bodies under HUD_GUILD_VIEW_BODY_MAX, at most
 * HUD_GUILD_VIEW_MAX_EVENTS of them. Rows that do not fit are replaced by one notice row.
 */
export function hudGuildViewBodies(view: HudGuildView, rows: HudGuildRow[], snapshot: string = uuidv4().slice(0, 8)): string[] {
  const chunks: HudGuildRow[][] = [];
  let current: HudGuildRow[] = [];
  const size = (items: HudGuildRow[]) => HUD_GUILD_VIEW_EVENT.length
    + JSON.stringify({ v: view, s: snapshot, i: 9, n: 9, r: items }).length;
  let dropped = 0;
  for (const item of rows) {
    if (chunks.length >= HUD_GUILD_VIEW_MAX_EVENTS) { dropped++; continue; }
    if (current.length > 0 && size([...current, item, ['d', 'x'.repeat(40)]]) > HUD_GUILD_VIEW_BODY_MAX) {
      chunks.push(current);
      current = [];
      if (chunks.length >= HUD_GUILD_VIEW_MAX_EVENTS) { dropped++; continue; }
    }
    current.push(item);
  }
  if (current.length > 0 && chunks.length < HUD_GUILD_VIEW_MAX_EVENTS) chunks.push(current);
  if (dropped > 0 && chunks.length > 0) chunks[chunks.length - 1].push(row('d', `${dropped} more lines - open the overlay for the full list.`));
  if (chunks.length === 0) chunks.push([]);
  return chunks.map((items, index) => HUD_GUILD_VIEW_EVENT
    + JSON.stringify({ v: view, s: snapshot, i: index, n: chunks.length, r: items }));
}

// ── Views ────────────────────────────────────────────────────────────────────

export async function buildHudGuildView(userId: string, view: HudGuildView, query = ''): Promise<HudGuildRow[]> {
  if (view === 'directory') return directoryRows(userId, query);
  const membership = await getMembership(userId);
  if (!membership) return [row('h', 'NOT IN A GUILD'), row('d', 'Open DIRECTORY to find a guild: /guild directory')];
  return view === 'roster' ? rosterRows(userId, membership) : settingsRows(membership);
}

type Membership = NonNullable<Awaited<ReturnType<typeof getMembership>>>;

async function rosterRows(userId: string, membership: Membership): Promise<HudGuildRow[]> {
  const rank = membership.rank as GuildRank;
  const guild = membership.guild;
  const [members, applications] = await Promise.all([
    listMembers(guild.id, userId),
    canManageRecruits(rank) ? listApplications(userId, guild.id) : Promise.resolve([]),
  ]);
  const online = members.filter(member => member.online).length;
  const rows: HudGuildRow[] = [];
  if (applications.length > 0) {
    rows.push(row('h', `APPLICATIONS (${applications.length})`));
    for (const application of applications) {
      rows.push(row('a', application.message ? `${application.applicantName}: ${application.message}` : application.applicantName));
    }
    rows.push(row('d', '/guild approve <name> | /guild deny <name>'));
  }
  rows.push(row('h', `MEMBERS ${members.length}/${guild.maxMembers} - ${online} ONLINE`));
  for (const member of members.slice(0, HUD_GUILD_ROSTER_LIMIT)) {
    const you = member.userId === userId ? ' (you)' : '';
    rows.push(row(member.online ? 'o' : 'd',
      `${member.online ? '*' : ' '} ${member.displayName}${you} - ${RANK_LABELS[member.rank as GuildRank] ?? member.rank}`));
  }
  if (members.length > HUD_GUILD_ROSTER_LIMIT) {
    rows.push(row('d', `${members.length - HUD_GUILD_ROSTER_LIMIT} more members - open the overlay for the full roster.`));
  }
  if (canManageRecruits(rank)) rows.push(row('d', '/guild invite <name> | /guild kick <name>'));
  if (isGuildMaster(rank)) rows.push(row('d', '/guild promote <name> | /guild demote <name> | /guild transfer <name>'));
  return rows;
}

function settingsRows(membership: Membership): HudGuildRow[] {
  const rank = membership.rank as GuildRank;
  const guild = membership.guild;
  const colour = FREE_COLORS.find(color => color.id === guild.colorPresetId)?.label ?? guild.colorPresetId;
  const rows: HudGuildRow[] = [row('h', guildLabel(guild))];
  if (guild.description) rows.push(row('t', guild.description));
  rows.push(row('t', `Rank: ${RANK_LABELS[rank]}   Recruitment: ${RECRUITMENT_LABELS[guild.recruitment] ?? guild.recruitment}`
    + `   Members: ${guild.memberCount}/${guild.maxMembers}   Colour: ${colour}`));
  rows.push(row('h', 'MESSAGE OF THE DAY'));
  rows.push(guild.motd ? row('a', guild.motd) : row('d', 'None set.'));
  rows.push(row('h', 'COMMANDS'));
  if (canSetMotd(rank)) rows.push(row('d', '/guild motd <text> | /guild motd clear'));
  if (isGuildMaster(rank)) {
    rows.push(row('d', '/guild rename <name> | /guild tag <TAG> | /guild desc <text>'));
    rows.push(row('d', `/guild recruit open|apply|invite | /guild cap <${GUILD_MIN_MAX_MEMBERS}-${GUILD_GM_MAX_MEMBERS}> | /guild color <colour>`));
    rows.push(row('d', '/guild transfer <name> | /guild disband'));
  } else {
    rows.push(row('d', '/guild leave'));
  }
  if (rank === 'officer') rows.push(row('d', '/guild claim - take over after 60 days of Guild Master inactivity'));
  rows.push(row('d', 'Set the emblem in the overlay or on the website.'));
  return rows;
}

async function directoryRows(userId: string, query: string): Promise<HudGuildRow[]> {
  const q = query.trim().slice(0, 40);
  const [me, directory] = await Promise.all([
    getMyGuild(userId),
    listDirectory({ q, limit: HUD_GUILD_DIRECTORY_LIMIT }),
  ]);
  const rows: HudGuildRow[] = [];
  if (me.invites.length > 0) {
    rows.push(row('h', `INVITES (${me.invites.length})`));
    for (const invite of me.invites) {
      const ref = guildRef({ tag: invite.guildTag, name: invite.guildName });
      rows.push(row('a', `${guildLabel({ tag: invite.guildTag, name: invite.guildName })} from ${invite.inviterName}`));
      rows.push(row('d', `/guild accept ${ref} | /guild decline ${ref}`));
    }
  }
  if (me.applications.length > 0) {
    rows.push(row('h', `APPLIED (${me.applications.length})`));
    for (const application of me.applications) {
      rows.push(row('t', `${guildLabel({ tag: application.guildTag, name: application.guildName })} - `
        + `/guild withdraw ${guildRef({ tag: application.guildTag, name: application.guildName })}`));
    }
  }
  rows.push(row('h', q ? `GUILDS MATCHING "${q}"` : 'GUILDS BY ACTIVITY'));
  if (directory.guilds.length === 0) rows.push(row('d', 'No guilds found.'));
  const applied = new Set(me.applications.map(application => application.guildId));
  const invited = new Set(me.invites.map(invite => invite.guildId));
  for (const guild of directory.guilds) {
    const action = me.guild?.id === guild.id ? 'YOUR GUILD'
      : invited.has(guild.id) ? 'INVITED'
        : applied.has(guild.id) ? 'APPLIED'
          : me.guild ? ''
            : guild.memberCount >= guild.maxMembers ? 'FULL'
              : guild.recruitment === 'open' ? 'JOIN'
                : guild.recruitment === 'apply' ? 'APPLY' : 'INVITE ONLY';
    const kind: HudGuildRowKind = action === 'YOUR GUILD' || action === 'INVITED' ? 'a'
      : action === 'FULL' || action === 'INVITE ONLY' ? 'd' : 't';
    rows.push(row(kind, `${guildLabel(guild)}  ${guild.memberCount}/${guild.maxMembers}  ${guild.activeMembers7d} active  `
      + `${RECRUITMENT_LABELS[guild.recruitment] ?? guild.recruitment}${action ? `  ${action}` : ''}`));
  }
  if (!me.guild) {
    rows.push(row('d', '/guild join <TAG> | /guild apply <TAG> [message] | /guild find <text>'));
    rows.push(row('d', '/guild create <TAG> <name>'));
  } else {
    rows.push(row('d', '/guild find <text>'));
  }
  return rows;
}

// ── Commands ─────────────────────────────────────────────────────────────────

function result(feedback: string, views: HudGuildView[] = [], changed = false, query = ''): HudGuildCommandResult {
  return { feedback, views, changed, query };
}

/**
 * A live guild by tag (case-insensitive), otherwise by exact name; a tag always wins, so
 * `ash` finds [ASH] before a guild named "Ash".
 */
async function findGuild(ref: string) {
  const wanted = unquote(ref);
  if (!wanted) return null;
  const select = { id: true, name: true, tag: true };
  return await prisma.guild.findFirst({ where: { disbandedAt: null, tagNormalized: wanted.toUpperCase() }, select })
    ?? prisma.guild.findFirst({ where: { disbandedAt: null, name: { equals: wanted, mode: 'insensitive' } }, select });
}

/**
 * A guild on the moderator's own mute list by its tag or name, disbanded or not. Disbanding
 * clears the lookup columns, so this matches the kept display tag and name, and only among the
 * guilds this moderator muted (a live guild that reused the name is never touched).
 */
async function findMutedGuild(userId: string, ref: string) {
  const wanted = unquote(ref);
  const ids = [...await getMutedGuildIds(userId)];
  if (!wanted || ids.length === 0) return null;
  const select = { id: true, name: true, tag: true };
  return await prisma.guild.findFirst({ where: { id: { in: ids }, tag: { equals: wanted, mode: 'insensitive' } }, select })
    ?? prisma.guild.findFirst({ where: { id: { in: ids }, name: { equals: wanted, mode: 'insensitive' } }, select });
}

/** A member of the actor's guild by the name the roster shows (or a name FCM shows in chat). */
async function findMember(userId: string, guildId: string, name: string): Promise<{ userId: string; name: string } | string> {
  const wanted = name.trim();
  if (!wanted) return 'Name a member of your guild.';
  const members = await listMembers(guildId, userId);
  const byRoster = members.filter(member => member.displayName.toLowerCase() === wanted.toLowerCase());
  if (byRoster.length === 1) return { userId: byRoster[0].userId, name: byRoster[0].displayName };
  if (byRoster.length > 1) return `More than one member is named ${wanted}. Use the overlay.`;
  const resolved = await resolvePrivateMessageRecipient(wanted);
  if (resolved.kind === 'one') {
    const member = members.find(entry => entry.userId === resolved.userId);
    if (member) return { userId: member.userId, name: member.displayName };
  }
  return `No member of your guild is named ${wanted}.`;
}

async function requireGuild(userId: string): Promise<Membership | string> {
  const membership = await getMembership(userId);
  return membership ?? 'You are not in a guild.';
}

/** Spend one action from the account's budget (see guildActionRateLimit), or refuse it. */
async function spendAction(userId: string, bucket: GuildActionBucket): Promise<void> {
  if (!await consumeGuildAction(userId, bucket)) throw new GuildError(429, GUILD_ACTION_LIMITED_MESSAGE);
}

function confirmPrompt(command: string, what: string): HudGuildCommandResult {
  return result(`Type ${command} confirm to ${what}.`);
}

export const GUILD_BANNED_MESSAGE = 'Banned accounts cannot use guild commands.';

/**
 * Run one `/guild` command for a linked player. Never throws; failures become feedback.
 * Banned accounts are refused here, for every surface (the guild REST routes refuse them in
 * their auth middleware; Discord reaches this without one).
 */
export async function runHudGuildCommand(userId: string, command: HudGuildCommand): Promise<HudGuildCommandResult> {
  try {
    const account = await prisma.user.findUnique({ where: { id: userId }, select: { isBanned: true } });
    if (!account || account.isBanned) return result(GUILD_BANNED_MESSAGE);
    return await runCommand(userId, command);
  } catch (err) {
    if (err instanceof GuildError) return result(err.message);
    logger.warn({ err, verb: command.verb }, '[hudGuildCommands] guild command failed');
    return result('That guild action failed. Try again.');
  }
}

async function runCommand(userId: string, { verb, rest }: HudGuildCommand): Promise<HudGuildCommandResult> {
  if (verb === 'view') {
    const space = rest.search(/\s/);
    const target = VIEW_ALIASES[(space < 0 ? rest : rest.slice(0, space)).toLowerCase()];
    if (!target) return result(HUD_GUILD_USAGE);
    return result('', [target], false, target === 'directory' && space >= 0 ? rest.slice(space + 1) : '');
  }
  if (VIEW_ALIASES[verb]) return result('', [VIEW_ALIASES[verb]], false, VIEW_ALIASES[verb] === 'directory' ? rest : '');

  switch (verb) {
    case 'create': {
      const match = /^(\S+)\s+([\s\S]+)$/.exec(rest);
      if (!match) return result('Usage: /guild create <TAG> <name>');
      await spendAction(userId, 'create');
      const guild = await createGuild(userId, { tag: match[1].toUpperCase(), name: unquote(match[2]) });
      return result(`Created ${guildLabel(guild)}. You are the Guild Master.`, ['settings', 'directory'], true);
    }
    case 'join': case 'apply': case 'withdraw': case 'accept': case 'decline': {
      const split = verb === 'apply' ? splitGuildRef(rest) : { ref: rest, tail: '' };
      const ref = split.ref;
      const message = split.tail;
      if (!ref.trim()) return result(`Usage: /guild ${verb} <TAG>`);
      await spendAction(userId, 'join');
      const guild = await findGuild(ref);
      if (!guild) return result(`No guild has the tag or name ${unquote(ref)}.`);
      const label = guildLabel(guild);
      if (verb === 'join') {
        await joinGuild(userId, guild.id);
        return result(`You joined ${label}.`, ['directory'], true);
      }
      if (verb === 'apply') {
        await applyToGuild(userId, guild.id, message || undefined);
        return result(`Application sent to ${label}.`, ['directory'], true);
      }
      const me = await getMyGuild(userId);
      if (verb === 'withdraw') {
        const application = me.applications.find(entry => entry.guildId === guild.id);
        if (!application) return result(`You have no pending application to ${label}.`);
        await withdrawApplication(userId, application.id);
        return result(`Application to ${label} withdrawn.`, ['directory'], true);
      }
      const invite = me.invites.find(entry => entry.guildId === guild.id);
      if (!invite) return result(`You have no pending invite from ${label}.`);
      await respondToInvite(userId, invite.id, verb === 'accept' ? 'accept' : 'decline');
      return result(verb === 'accept' ? `You joined ${label}.` : `Invite from ${label} declined.`, ['directory'], true);
    }
    case 'leave': case 'disband': case 'claim': {
      const membership = await requireGuild(userId);
      if (typeof membership === 'string') return result(membership);
      const { confirmed } = splitConfirm(rest);
      const name = membership.guild.name;
      if (!confirmed) {
        return confirmPrompt(`/guild ${verb}`, verb === 'leave' ? `leave ${name}`
          : verb === 'disband' ? `disband ${name} for everyone` : `claim leadership of ${name}`);
      }
      await spendAction(userId, verb === 'leave' ? 'join' : 'manage');
      if (verb === 'leave') await leaveGuild(userId, membership.guildId);
      else if (verb === 'disband') await disbandGuild(membership.guildId, userId);
      else await claimLeadership(userId, membership.guildId);
      return result(verb === 'leave' ? `You left ${name}.` : verb === 'disband' ? `${name} was disbanded.`
        : 'You are now the Guild Master.', verb === 'claim' ? ['roster'] : ['directory'], true);
    }
    case 'invite': {
      const membership = await requireGuild(userId);
      if (typeof membership === 'string') return result(membership);
      const name = unquote(rest);
      if (!name) return result('Usage: /guild invite <name>');
      await spendAction(userId, 'manage');
      const resolved = await resolvePrivateMessageRecipient(name);
      if (resolved.kind === 'none') return result(`No FCM player named ${name}.`);
      if (resolved.kind === 'many') return result(`More than one FCM player is named ${name}. Use the overlay to invite them.`);
      await inviteUser(userId, membership.guildId, resolved.userId);
      return result(`Invite sent to ${resolved.name}.`, ['roster'], true);
    }
    case 'kick': case 'promote': case 'demote': case 'transfer': {
      const membership = await requireGuild(userId);
      if (typeof membership === 'string') return result(membership);
      const { text, confirmed } = splitConfirm(rest);
      if (!text) return result(`Usage: /guild ${verb} <name>`);
      const member = await findMember(userId, membership.guildId, text);
      if (typeof member === 'string') return result(member);
      if ((verb === 'kick' || verb === 'transfer') && !confirmed) {
        return confirmPrompt(`/guild ${verb} ${member.name}`, verb === 'kick'
          ? `remove ${member.name} from the guild` : `make ${member.name} the Guild Master (you become an Officer)`);
      }
      await spendAction(userId, 'manage');
      if (verb === 'kick') {
        await kickMember(userId, membership.guildId, member.userId);
        return result(`${member.name} was removed from the guild.`, ['roster'], true);
      }
      if (verb === 'transfer') {
        await transferLeadership(userId, membership.guildId, member.userId);
        return result(`${member.name} is now the Guild Master. You are an Officer.`, ['roster'], true);
      }
      const next = await changeRank(userId, membership.guildId, member.userId, verb);
      return result(`${member.name} is now ${next === 'officer' ? 'an Officer' : 'a Member'}.`, ['roster'], true);
    }
    case 'approve': case 'deny': {
      const membership = await requireGuild(userId);
      if (typeof membership === 'string') return result(membership);
      const name = unquote(rest);
      if (!name) return result(`Usage: /guild ${verb} <name>`);
      await spendAction(userId, 'manage');
      const applications = await listApplications(userId, membership.guildId);
      const matches = applications.filter(entry => entry.applicantName.toLowerCase() === name.toLowerCase());
      if (matches.length === 0) return result(`No pending application from ${name}.`);
      if (matches.length > 1) return result(`More than one applicant is named ${name}. Use the overlay.`);
      await reviewApplication(userId, membership.guildId, matches[0].id, verb);
      return result(verb === 'approve' ? `${matches[0].applicantName} joined the guild.`
        : `Application from ${matches[0].applicantName} denied.`, ['roster'], true);
    }
    case 'motd': case 'rename': case 'tag': case 'desc': case 'description': case 'recruit': case 'recruitment':
    case 'cap': case 'color': case 'colour':
      return settingsCommand(userId, verb, rest);
    case 'mute': case 'unmute': case 'muted':
      return observerMuteCommand(userId, verb, rest);
    case '': case 'help':
      return result(HUD_GUILD_USAGE);
    default:
      return result(`Unknown guild command "${verb}". ${HUD_GUILD_USAGE}`);
  }
}

/**
 * Moderators see every guild's chat in General; these verbs mute one guild from that feed
 * on the HUD (the overlay keeps its own list in settings). Staff only.
 */
async function observerMuteCommand(userId: string, verb: string, rest: string): Promise<HudGuildCommandResult> {
  if (!isPrivilegedRole(await getEffectiveRole(userId))) return result('Only moderators can mute guild chats.');
  if (verb === 'muted') {
    const guilds = await pruneObserverMutes(userId);
    if (guilds.length === 0) return result('No guild chats are muted.');
    return result(`Muted: ${guilds.map(guildLabel).join(', ')}`.slice(0, 178));
  }
  const ref = unquote(rest);
  if (!ref) return result(`Usage: /guild ${verb} <TAG>`);
  const muted = verb === 'mute';
  // Unmute also looks through the moderator's own list, so a disbanded guild can be removed.
  const guild = muted ? await findGuild(ref) : await findMutedGuild(userId, ref) ?? await findGuild(ref);
  if (!guild) return result(`No guild has the tag or name ${ref}.`);
  if (!await setGuildObserverMute(userId, guild.id, muted)) {
    // Disbanded guilds no longer count: drop them and try once more.
    await pruneObserverMutes(userId);
    if (!await setGuildObserverMute(userId, guild.id, muted)) {
      return result(`You can mute at most ${GUILD_OBSERVER_MUTE_LIMIT} guilds. Unmute one first.`);
    }
  }
  return result(muted ? `${guildLabel(guild)} is muted in your General feed.`
    : `${guildLabel(guild)} shows in your General feed again.`);
}

/** Remove muted ids whose guild is gone or disbanded; returns the live muted guilds. */
async function pruneObserverMutes(userId: string): Promise<Array<{ id: string; name: string; tag: string | null }>> {
  const ids = [...await getMutedGuildIds(userId)];
  if (ids.length === 0) return [];
  const live = await prisma.guild.findMany({
    where: { id: { in: ids }, disbandedAt: null },
    select: { id: true, name: true, tag: true },
  });
  const liveIds = new Set(live.map(guild => guild.id));
  for (const id of ids) if (!liveIds.has(id)) await setGuildObserverMute(userId, id, false);
  return live;
}

// ── Text surfaces (overlay, website, Discord) ────────────────────────────────

/** The `/guild` reference for text surfaces; moderator lines only for staff. */
export function guildHelpLines(moderator: boolean): string[] {
  const lines = [
    'GUILD COMMANDS',
    '/c <message> - send to your guild chat',
    '/guild roster | /guild settings | /guild directory',
    '/guild find <text> - search the directory',
    '/guild join <TAG> | /guild apply <TAG> [message] (quote a name with spaces)',
    '/guild withdraw <TAG> | /guild accept <TAG> | /guild decline <TAG>',
    '/guild create <TAG> <name>',
    '/guild invite <name> | /guild kick <name> (Officers)',
    '/guild approve <name> | /guild deny <name> (Officers)',
    '/guild promote <name> | /guild demote <name> | /guild transfer <name>',
    '/guild motd <text|clear> | /guild desc <text|clear> (Officers set the MOTD)',
    '/guild rename <name> | /guild tag <TAG> | /guild recruit open|apply|invite',
    '/guild cap <n> | /guild color <colour>',
    '/guild leave | /guild disband | /guild claim (add confirm to finish)',
  ];
  if (moderator) {
    lines.push('MODERATORS', '/guild mute <TAG> | /guild unmute <TAG> | /guild muted - guild chats in your HUD General feed');
  }
  return lines;
}

/**
 * Run `/guild ...` for a text surface: the action's feedback, or the requested view as
 * plain lines. Null when the text is not a guild command.
 */
export async function runGuildTextCommand(userId: string, text: string): Promise<string | null> {
  const command = parseHudGuildCommand(text);
  if (!command) return null;
  if (command.verb === '' || command.verb === 'help') {
    return guildHelpLines(isPrivilegedRole(await getEffectiveRole(userId))).join('\n');
  }
  const outcome = await runHudGuildCommand(userId, command);
  if (outcome.feedback || outcome.views.length === 0) return outcome.feedback || HUD_GUILD_USAGE;
  try {
    const rows = await buildHudGuildView(userId, outcome.views[0], outcome.query);
    return rows.map(([, line]) => line).join('\n');
  } catch (err) {
    if (err instanceof GuildError) return err.message;
    logger.warn({ err, verb: command.verb }, '[hudGuildCommands] guild view failed');
    return 'That guild view failed. Try again.';
  }
}

async function settingsCommand(userId: string, verb: string, rest: string): Promise<HudGuildCommandResult> {
  const membership = await requireGuild(userId);
  if (typeof membership === 'string') return result(membership);
  const value = unquote(rest);
  const clear = value.toLowerCase() === 'clear';
  const save = async (body: Record<string, unknown>, feedback: string) => {
    await spendAction(userId, 'manage');
    await updateGuild(userId, membership.guildId, body);
    return result(feedback, ['settings'], true);
  };
  switch (verb) {
    case 'motd':
      if (!value) return result('Usage: /guild motd <text>   or   /guild motd clear');
      return save({ motd: clear ? '' : value }, clear ? 'Message of the day cleared.' : 'Message of the day saved.');
    case 'desc': case 'description':
      if (!value) return result('Usage: /guild desc <text>   or   /guild desc clear');
      return save({ description: clear ? '' : value }, clear ? 'Description cleared.' : 'Description saved.');
    case 'rename':
      if (!value) return result('Usage: /guild rename <name>');
      return save({ name: value }, `Guild renamed to ${value}.`);
    case 'tag':
      if (!value) return result('Usage: /guild tag <TAG>');
      return save({ tag: value.toUpperCase() }, `Tag changed to [${value.toUpperCase()}].`);
    case 'recruit': case 'recruitment': {
      const mode = value.toLowerCase().replace(/[\s_-]+/g, '');
      const recruitment = mode === 'open' ? 'open' : mode === 'apply' ? 'apply'
        : mode === 'invite' || mode === 'inviteonly' ? 'invite' : null;
      if (!recruitment) return result('Usage: /guild recruit open|apply|invite');
      return save({ recruitment }, `Recruitment set to ${RECRUITMENT_LABELS[recruitment]}.`);
    }
    case 'cap': {
      const cap = /^\d+$/.test(value) ? Number(value) : NaN;
      if (!Number.isInteger(cap)) return result(`Usage: /guild cap <${GUILD_MIN_MAX_MEMBERS}-${GUILD_GM_MAX_MEMBERS}>`);
      return save({ maxMembers: cap }, `Member cap set to ${cap}.`);
    }
    default: {
      const key = value.toLowerCase().replace(/[\s_-]+/g, '');
      const color = FREE_COLORS.find(preset => preset.id.replace(/-/g, '') === key
        || preset.label.toLowerCase().replace(/[\s_-]+/g, '') === key);
      if (!color) return result(`Colours: ${FREE_COLORS.map(preset => preset.label).join(', ')}`.slice(0, 178));
      return save({ color: color.id }, `Guild colour set to ${color.label}.`);
    }
  }
}
