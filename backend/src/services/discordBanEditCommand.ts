/**
 * The `/moderate edit-ban` slash command's option handling, kept apart from the
 * Discord interaction plumbing so it can be tested as plain functions.
 */
import type { BanEdit, BanEditResult } from './moderationActionsService';

export interface BanEditOptions {
  reason: string | null;
  category: string | null;
  /** New length in minutes, counted from now. */
  minutes: number | null;
  permanent: boolean | null;
}

/** The slash-command options as a ban edit, or the message to show when they do not make one. */
export function banEditFromOptions(options: BanEditOptions, now: number = Date.now()): BanEdit | string {
  if (options.minutes !== null && options.permanent) return 'Choose either minutes or permanent, not both.';
  const edit: BanEdit = {};
  const reason = options.reason?.trim();
  if (reason) edit.reasonText = reason;
  if (options.category) edit.category = options.category;
  if (options.permanent) edit.bannedUntil = null;
  else if (options.minutes !== null) edit.bannedUntil = new Date(now + options.minutes * 60_000);
  return Object.keys(edit).length > 0 ? edit : 'Give a new reason, category, minutes or permanent.';
}

/** The moderator-facing confirmation for an applied edit. */
export function banEditReply(result: Pick<BanEditResult, 'category' | 'bannedUntil' | 'warnings'>): string {
  const ends = result.bannedUntil ? `ends ${result.bannedUntil.toISOString()}` : 'is permanent';
  return [`Ban updated: ${result.category}, ${ends}.`, ...result.warnings.map((warning) => `${warning}.`)].join(' ');
}
