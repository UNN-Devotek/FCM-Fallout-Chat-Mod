/**
 * Guild activity job (every 10 minutes).
 *
 * Each pass:
 *   1. Expire pending invites and applications older than 7 days.
 *   2. Release name/tag holds whose 30 days have passed.
 *   3. Leadership sweep: a guild whose Guild Master is missing, merged away,
 *      deleted or permanently banned gets its longest-serving Officer as
 *      master, or is disbanded when it has no Officers.
 *   4. Recompute 7-day activity (active_members_7d, messages_7d with a
 *      50-per-member cap, activity_score) and repair member_count. Rows whose
 *      values did not change are not written.
 *
 * Replaces the retired party reap job. Same overlap guard and failure tracker.
 */
import prisma from '../config/prisma';
import logger from '../config/logger';
import { isRowCountNoChange, runRequiredMutation } from '../lib/requiredEffects';
import { makeJobTracker } from './jobTracker';
import { cancelProducerTimer, producerInterval, runProducer } from '../runtime';
import { DAY_MS, GUILD_INVITE_EXPIRY_DAYS, computeGuildActivity } from '../services/guilds/guildPolicy';
import { findGuildsNeedingSuccession, resolveSuccession } from '../services/guilds/guildService';

export const GUILD_ACTIVITY_INTERVAL_MS = 10 * 60 * 1000;
const ACTIVITY_WINDOW_DAYS = 7;
const PUBLIC_COUNT_CHUNK = 1000;

export interface GuildActivityResult {
  invitesExpired: number;
  applicationsExpired: number;
  holdsReleased: number;
  succession: { promoted: number; disbanded: number };
  guildsUpdated: number;
}

export async function runGuildActivity(now: Date = new Date()): Promise<GuildActivityResult> {
  const result: GuildActivityResult = { invitesExpired: 0, applicationsExpired: 0, holdsReleased: 0, succession: { promoted: 0, disbanded: 0 }, guildsUpdated: 0 };
  const failures: { pass: string; err: unknown }[] = [];
  const cutoff = new Date(now.getTime() - GUILD_INVITE_EXPIRY_DAYS * DAY_MS);

  try {
    const invites = await runRequiredMutation('producer', 'c33a1d2d004d1689ff28ad8e', { stage: 'primary-write-unconfirmed' }, () => prisma.guildInvite.updateMany({
      where: { status: 'pending', createdAt: { lte: cutoff } }, data: { status: 'expired', respondedAt: now },
    }), undefined, undefined, isRowCountNoChange);
    const applications = await runRequiredMutation('producer', '39b9a1d5b6a927e273f7660f', { stage: 'primary-write-unconfirmed' }, () => prisma.guildApplication.updateMany({
      where: { status: 'pending', createdAt: { lte: cutoff } }, data: { status: 'expired', respondedAt: now },
    }), undefined, undefined, isRowCountNoChange);
    result.invitesExpired = invites.count;
    result.applicationsExpired = applications.count;
  } catch (err) {
    failures.push({ pass: 'expiry', err });
  }

  try {
    const holds = await runRequiredMutation('producer', 'bcab0dfdfa5cbdc21fa6fa5f', { stage: 'primary-write-unconfirmed' }, () => prisma.guildNameHold.deleteMany({
      where: { releasedAt: { lte: now } },
    }), undefined, undefined, isRowCountNoChange);
    result.holdsReleased = holds.count;
  } catch (err) {
    failures.push({ pass: 'holds', err });
  }

  try {
    for (const guildId of await findGuildsNeedingSuccession()) {
      try {
        const outcome = await resolveSuccession(guildId, now);
        if (outcome === 'promoted') result.succession.promoted += 1;
        if (outcome === 'disbanded') result.succession.disbanded += 1;
      } catch (err) {
        logger.warn({ err, guildId }, '[guildActivity] succession failed for guild (skipped)');
      }
    }
  } catch (err) {
    failures.push({ pass: 'succession', err });
  }

  try {
    const since = new Date(now.getTime() - ACTIVITY_WINDOW_DAYS * DAY_MS);
    const members = await prisma.guildMember.findMany({ select: { guildId: true, userId: true } });
    const guildCounts = await prisma.guildMessage.groupBy({
      by: ['guildId', 'userId'],
      where: { createdAt: { gte: since }, isDeleted: false },
      _count: { _all: true },
    });
    const memberIds = [...new Set(members.map(row => row.userId))];
    const publicCounts: Array<{ userId: string; count: number }> = [];
    for (let i = 0; i < memberIds.length; i += PUBLIC_COUNT_CHUNK) {
      const rows = await prisma.message.groupBy({
        by: ['userId'],
        where: { createdAt: { gte: since }, isDeleted: false, userId: { in: memberIds.slice(i, i + PUBLIC_COUNT_CHUNK) } },
        _count: { _all: true },
      });
      for (const row of rows) publicCounts.push({ userId: row.userId, count: row._count._all });
    }
    const stats = computeGuildActivity(
      members,
      guildCounts.map(row => ({ guildId: row.guildId, userId: row.userId, count: row._count._all })),
      publicCounts,
    );
    const guilds = await prisma.guild.findMany({
      where: { disbandedAt: null },
      select: { id: true, memberCount: true, activeMembers7d: true, messages7d: true, activityScore: true },
    });
    for (const guild of guilds) {
      const next = stats.get(guild.id) ?? { memberCount: 0, activeMembers7d: 0, messages7d: 0, activityScore: 0 };
      if (next.memberCount === guild.memberCount && next.activeMembers7d === guild.activeMembers7d
        && next.messages7d === guild.messages7d && next.activityScore === guild.activityScore) continue;
      try {
        await runRequiredMutation('producer', '4465c27406298125e9449737', { stage: 'primary-write-unconfirmed', guildId: guild.id }, () => prisma.guild.update({
          where: { id: guild.id }, data: { ...next, activityComputedAt: now },
        }));
        result.guildsUpdated += 1;
      } catch (err) {
        logger.warn({ err, guildId: guild.id }, '[guildActivity] activity update failed for guild (skipped)');
      }
    }
  } catch (err) {
    failures.push({ pass: 'activity', err });
  }

  if (failures.length > 0) {
    throw new AggregateError(failures.map(f => f.err), `[guildActivity] ${failures.length} pass(es) failed: ${failures.map(f => f.pass).join(', ')}`);
  }
  return result;
}

/**
 * Start the 10-minute schedule. One `running` flag is shared by the startup
 * pass and every tick so passes never overlap; the tracker escalates repeated
 * whole-pass failures from warn to error.
 */
export function startGuildActivityJob(): () => void {
  let running = false;
  const tracked = makeJobTracker('[guildActivity]');
  const runGuardedTick = (label: 'startup' | 'tick'): void => {
    if (running) {
      logger.warn(`[guildActivity] previous pass still running, skipping this ${label}`);
      return;
    }
    running = true;
    void tracked(() => runGuildActivity().then(() => {})).finally(() => {
      running = false;
    });
  };
  void runProducer('guild-activity-startup', () => runGuardedTick('startup'));
  const interval = producerInterval('guild-activity', () => runGuardedTick('tick'), GUILD_ACTIVITY_INTERVAL_MS);
  if (typeof (interval as any).unref === 'function') (interval as any).unref();
  return () => cancelProducerTimer(interval);
}
