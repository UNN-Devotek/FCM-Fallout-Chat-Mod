import { isPrismaAtomicRefusal, isRowCountNoChange, runRequiredBundle, runRequiredMutation } from '../lib/requiredEffects';
/**
 * mergeUser.ts — canonical user-merge helper
 *
 * Problem: `installToken`-keyed registration produces duplicate rows whenever a
 * user links Discord from a new install.  After the fix, `discordId` is the
 * primary identity anchor.  When we see a discordId that already belongs to an
 * existing row we must MERGE all foreign-key data into that canonical row before
 * deleting the placeholder, otherwise we hit onDelete:Restrict / P2003 errors or
 * silently orphan history.
 *
 * `mergeUserInto(canonicalId, placeholderId, tx)` is called inside a Prisma
 * interactive-transaction block.  It:
 *   1. Re-points ALL FK tables from placeholder → canonical.
 *   2. Handles @@unique collision tables (guild_members, guild_invites,
 *      guild_applications, blocks, user_aliases) with ON CONFLICT skip so we never
 *      violate a unique constraint. Party tables are emptied at the guild launch
 *      and no longer re-pointed.
 *   3. Deletes the placeholder row.
 *
 * Safe to re-run: if canonical === placeholder it's a no-op.
 */

import { Prisma } from '@prisma/client';

/**
 * Merge all data from `placeholderId` into `canonicalId` then delete the
 * placeholder.  Must be called inside a Prisma $transaction callback.
 * Idempotent: if the two IDs are equal this is a no-op.
 */
export async function mergeUserInto(
  canonicalId: string,
  placeholderId: string,
  tx: Prisma.TransactionClient,
): Promise<void> {
  return runRequiredBundle('identity', 'mergeUser:703008724cb7', async () => {
  if (canonicalId === placeholderId) return;

  // ── Simple re-point tables (no unique collision possible) ────────────────
  await runRequiredMutation('identity', 'e4600a5fe1b667099ba0aaf2', { stage: 'primary-write-unconfirmed', userId: canonicalId }, () => tx.message.updateMany({ where: { userId: placeholderId }, data: { userId: canonicalId } }), isPrismaAtomicRefusal, tx, isRowCountNoChange);
  await runRequiredMutation('identity', '442d20bbbc112b34742b3ef6', { stage: 'primary-write-unconfirmed', userId: canonicalId }, () => tx.session.updateMany({ where: { userId: placeholderId }, data: { userId: canonicalId } }), isPrismaAtomicRefusal, tx, isRowCountNoChange);
  // Keep every HUD device bound to the canonical account. Without this update,
  // deleting the placeholder sets linked_user_id to NULL and the device falls
  // back to a limited/anonymous identity on its next relay message.
  await runRequiredMutation('identity', '8d5e58559f983854455c3ee1', { stage: 'primary-write-unconfirmed' }, () => tx.hudPairingToken.updateMany({
    where: { linkedUserId: placeholderId },
    data: { linkedUserId: canonicalId },
  }), isPrismaAtomicRefusal, tx, isRowCountNoChange);
  await runRequiredMutation('identity', '92d57ff7af15298b5001a9cb', { stage: 'primary-write-unconfirmed', actorId: canonicalId }, () => tx.auditLog.updateMany({ where: { actorId: placeholderId }, data: { actorId: canonicalId } }), isPrismaAtomicRefusal, tx, isRowCountNoChange);
  await runRequiredMutation('identity', 'b9be3f1d571c86a8c301ab08', { stage: 'primary-write-unconfirmed', userId: canonicalId }, () => tx.playerReport.updateMany({ where: { userId: placeholderId }, data: { userId: canonicalId } }), isPrismaAtomicRefusal, tx, isRowCountNoChange);
  await runRequiredMutation('identity', '2884925ed27b04a1814369fe', { stage: 'primary-write-unconfirmed', userId: canonicalId }, () => tx.staffApplication.updateMany({ where: { userId: placeholderId }, data: { userId: canonicalId } }), isPrismaAtomicRefusal, tx, isRowCountNoChange);
  await runRequiredMutation('identity', 'b36aec1c87bfb377816027e6', { stage: 'primary-write-unconfirmed', userId: canonicalId }, () => tx.ban.updateMany({ where: { userId: placeholderId }, data: { userId: canonicalId } }), isPrismaAtomicRefusal, tx, isRowCountNoChange);
  // bannedById and reversedById reference the ISSUER / REVERSER — re-point those too
  await runRequiredMutation('identity', '3a187e747928748c4088913a', { stage: 'primary-write-unconfirmed' }, () => tx.ban.updateMany({ where: { bannedById: placeholderId }, data: { bannedById: canonicalId } }), isPrismaAtomicRefusal, tx, isRowCountNoChange);
  await runRequiredMutation('identity', 'c8f7087f45398d2633021bdc', { stage: 'primary-write-unconfirmed' }, () => tx.ban.updateMany({ where: { reversedById: placeholderId }, data: { reversedById: canonicalId } }), isPrismaAtomicRefusal, tx, isRowCountNoChange);
  await runRequiredMutation('identity', 'd02572ec778de86c684b0f30', { stage: 'primary-write-unconfirmed' }, () => tx.report.updateMany({ where: { reporterUserId: placeholderId }, data: { reporterUserId: canonicalId } }), isPrismaAtomicRefusal, tx, isRowCountNoChange);
  await runRequiredMutation('identity', 'dde99632407f78ab0bb61f49', { stage: 'primary-write-unconfirmed' }, () => tx.report.updateMany({ where: { targetUserId: placeholderId }, data: { targetUserId: canonicalId } }), isPrismaAtomicRefusal, tx, isRowCountNoChange);
  await runRequiredMutation('identity', 'c234abbe688971232a23d7f9', { stage: 'primary-write-unconfirmed' }, () => tx.report.updateMany({ where: { resolvedBy: placeholderId }, data: { resolvedBy: canonicalId } }), isPrismaAtomicRefusal, tx, isRowCountNoChange);
  // Guild messages follow the account.
  await runRequiredMutation('identity', 'e81e8466b0c9bc6b218cb278', { stage: 'primary-write-unconfirmed', userId: canonicalId }, () => tx.guildMessage.updateMany({ where: { userId: placeholderId }, data: { userId: canonicalId } }), isPrismaAtomicRefusal, tx, isRowCountNoChange);

  // ── Collision-safe re-points (@@unique constraints) ───────────────────────

  // guild_members.user_id is unique (one guild per user). Keep the surviving
  // account's guild; otherwise move the placeholder's membership across. A
  // placeholder that was Guild Master of a guild it no longer belongs to leaves
  // master_id null, and the activity job's succession sweep promotes the
  // longest-serving Officer (or disbands a guild with none).
  const canonicalGuild = await tx.guildMember.findUnique({ where: { userId: canonicalId } });
  const placeholderGuild = await tx.guildMember.findUnique({ where: { userId: placeholderId } });
  if (placeholderGuild && canonicalGuild) {
    await runRequiredMutation('identity', '1621e0b174dd0b6b256b127e', { stage: 'primary-write-unconfirmed', rowId: placeholderGuild.id }, () => tx.guildMember.delete({ where: { id: placeholderGuild.id } }), isPrismaAtomicRefusal, tx, undefined);
    await runRequiredMutation('identity', 'ed172c82647a6de058d549c8', { stage: 'primary-write-unconfirmed', rowId: placeholderGuild.guildId }, () => tx.guild.update({ where: { id: placeholderGuild.guildId }, data: { memberCount: { decrement: 1 } } }), isPrismaAtomicRefusal, tx, undefined);
  } else if (placeholderGuild) {
    await runRequiredMutation('identity', '37535472af80f64c5bf6516e', { stage: 'primary-write-unconfirmed', rowId: placeholderGuild.id, userId: canonicalId }, () => tx.guildMember.update({ where: { id: placeholderGuild.id }, data: { userId: canonicalId } }), isPrismaAtomicRefusal, tx, undefined);
  }
  await runRequiredMutation('identity', 'd23b5599b3935afc7c8d4311', { stage: 'primary-write-unconfirmed' }, () => tx.guild.updateMany({ where: { masterId: placeholderId }, data: { masterId: canonicalGuild ? null : canonicalId } }), isPrismaAtomicRefusal, tx, isRowCountNoChange);

  // guild_invites @@unique([guildId, inviteeId]) and guild_applications
  // @@unique([guildId, applicantId]): drop the placeholder's row when the
  // canonical account already has one for that guild, otherwise re-point it.
  const placeholderGuildInvites = await tx.guildInvite.findMany({ where: { inviteeId: placeholderId } });
  for (const gi of placeholderGuildInvites) {
    const existing = await tx.guildInvite.findUnique({ where: { guildId_inviteeId: { guildId: gi.guildId, inviteeId: canonicalId } } });
    if (existing) {
      await runRequiredMutation('identity', '92986224ca4bc171b22bec6d', { stage: 'primary-write-unconfirmed', rowId: gi.id }, () => tx.guildInvite.delete({ where: { id: gi.id } }), isPrismaAtomicRefusal, tx, undefined);
    } else {
      await runRequiredMutation('identity', '0844f96dfa165098f923260d', { stage: 'primary-write-unconfirmed', rowId: gi.id }, () => tx.guildInvite.update({ where: { id: gi.id }, data: { inviteeId: canonicalId } }), isPrismaAtomicRefusal, tx, undefined);
    }
  }
  await runRequiredMutation('identity', '1288a3f85903d3c90cef882b', { stage: 'primary-write-unconfirmed' }, () => tx.guildInvite.updateMany({ where: { inviterId: placeholderId }, data: { inviterId: canonicalId } }), isPrismaAtomicRefusal, tx, isRowCountNoChange);
  const placeholderGuildApps = await tx.guildApplication.findMany({ where: { applicantId: placeholderId } });
  for (const ga of placeholderGuildApps) {
    const existing = await tx.guildApplication.findUnique({ where: { guildId_applicantId: { guildId: ga.guildId, applicantId: canonicalId } } });
    if (existing) {
      await runRequiredMutation('identity', '381e40fe3ac8604dab6a34de', { stage: 'primary-write-unconfirmed', rowId: ga.id }, () => tx.guildApplication.delete({ where: { id: ga.id } }), isPrismaAtomicRefusal, tx, undefined);
    } else {
      await runRequiredMutation('identity', 'e2d90162986e5f376d30eea2', { stage: 'primary-write-unconfirmed', rowId: ga.id }, () => tx.guildApplication.update({ where: { id: ga.id }, data: { applicantId: canonicalId } }), isPrismaAtomicRefusal, tx, undefined);
    }
  }
  await runRequiredMutation('identity', '0c6b3aedbb70815e17d7eed8', { stage: 'primary-write-unconfirmed' }, () => tx.guildApplication.updateMany({ where: { reviewedById: placeholderId }, data: { reviewedById: canonicalId } }), isPrismaAtomicRefusal, tx, isRowCountNoChange);

  // blocks @@unique([blockerId, blockedId])
  const placeholderBlocksMade = await tx.block.findMany({ where: { blockerId: placeholderId } });
  for (const b of placeholderBlocksMade) {
    const existing = await tx.block.findFirst({ where: { blockerId: canonicalId, blockedId: b.blockedId } });
    if (existing) {
      await runRequiredMutation('identity', '51a01c46cb0fb55cf268f5f2', { stage: 'primary-write-unconfirmed', rowId: b.id }, () => tx.block.delete({ where: { id: b.id } }), isPrismaAtomicRefusal, tx, undefined);
    } else {
      await runRequiredMutation('identity', 'a5befd931f099c0efdc1bc95', { stage: 'primary-write-unconfirmed', rowId: b.id }, () => tx.block.update({ where: { id: b.id }, data: { blockerId: canonicalId } }), isPrismaAtomicRefusal, tx, undefined);
    }
  }
  const placeholderBlocksAgainst = await tx.block.findMany({ where: { blockedId: placeholderId } });
  for (const b of placeholderBlocksAgainst) {
    const existing = await tx.block.findFirst({ where: { blockerId: b.blockerId, blockedId: canonicalId } });
    if (existing) {
      await runRequiredMutation('identity', '5d9aa3ffebc7c028c7bea25a', { stage: 'primary-write-unconfirmed', rowId: b.id }, () => tx.block.delete({ where: { id: b.id } }), isPrismaAtomicRefusal, tx, undefined);
    } else {
      await runRequiredMutation('identity', '333ca9731c2ae97ab87f5b46', { stage: 'primary-write-unconfirmed', rowId: b.id }, () => tx.block.update({ where: { id: b.id }, data: { blockedId: canonicalId } }), isPrismaAtomicRefusal, tx, undefined);
    }
  }

  // user_aliases @@unique([userId, alias])
  const placeholderAliases = await tx.userAlias.findMany({ where: { userId: placeholderId } });
  for (const a of placeholderAliases) {
    const existingAlias = await tx.userAlias.findUnique({ where: { userId_alias: { userId: canonicalId, alias: a.alias } } });
    if (existingAlias) {
      await runRequiredMutation('identity', '02a7b48411063586bfa88e92', { stage: 'primary-write-unconfirmed', rowId: a.id }, () => tx.userAlias.delete({ where: { id: a.id } }), isPrismaAtomicRefusal, tx, undefined);
    } else {
      await runRequiredMutation('identity', '3abc2803fb763a63a7f6dca6', { stage: 'primary-write-unconfirmed', rowId: a.id, userId: canonicalId }, () => tx.userAlias.update({ where: { id: a.id }, data: { userId: canonicalId } }), isPrismaAtomicRefusal, tx, undefined);
    }
  }

  const placeholder = await runRequiredMutation('identity', '599a510c2ba262d6af4c4197',
    { stage: 'primary-write-unconfirmed', rowId: placeholderId }, () => tx.user.delete({
      where: { id: placeholderId }, select: { hudAutoEventsMuted: true },
    }), isPrismaAtomicRefusal, tx);
  // Carry the restriction with the repointed HUD tokens in the same transaction.
  if (placeholder.hudAutoEventsMuted) {
    await runRequiredMutation('identity', 'merge-user:retain-hud-auto-events-mute',
      { stage: 'primary-write-unconfirmed', rowId: canonicalId }, () => tx.user.updateMany({
        where: { id: canonicalId, hudAutoEventsMuted: false },
        data: { hudAutoEventsMuted: true },
      }), isPrismaAtomicRefusal, tx, isRowCountNoChange);
  }

  });
}
