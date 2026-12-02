/**
 * Client-side guild types. Shapes follow docs/product/guilds.md; fields the spec
 * does not pin down are documented as "contract assumptions" in the guild PR and
 * in docs/frontend/chat-overlay.md (Guild tab). Every reader goes through the
 * normalizers in guildHelpers.ts so a missing or renamed optional field degrades
 * to an empty value instead of crashing the overlay.
 */

export type GuildRank = 'master' | 'officer' | 'member';
export type GuildRecruitment = 'open' | 'apply' | 'invite';

/** One row of the ranked directory (`GET /api/guilds`, `GET /api/guilds/public`). */
export interface GuildSummary {
  id: string;
  name: string;
  /** Uppercase tag, or null until the Guild Master picks one (e.g. after a staff reset). */
  tag: string | null;
  /** Free name-color preset id (FREE_COLORS). */
  colorPresetId: string | null;
  /** Resolved hex for the preset; derived client-side when the server omits it. */
  color: string | null;
  description: string | null;
  emblemUrl: string | null;
  recruitment: GuildRecruitment;
  memberCount: number;
  maxMembers: number;
  activeMembers7d: number;
}

/** The caller's own guild (`GET /api/guilds/me` -> `guild`). */
export interface GuildDetail extends GuildSummary {
  motd: string | null;
  masterId: string | null;
  tagChangedAt: string | null;
  createdAt: string | null;
}

export interface GuildMember {
  userId: string;
  username: string;
  rank: GuildRank;
  online: boolean;
  joinedAt: string | null;
  avatarUrl: string | null;
}

/** A pending invite addressed to the caller. */
export interface GuildInvite {
  id: string;
  guildId: string;
  guildName: string;
  guildTag: string | null;
  guildColor: string | null;
  inviterName: string;
  createdAt: string | null;
}

/** One of the caller's own pending applications. */
export interface GuildOwnApplication {
  id: string;
  guildId: string;
  guildName: string;
  guildTag: string | null;
  message: string | null;
  createdAt: string | null;
}

/** An application waiting for an Officer or the Guild Master to review. */
export interface GuildReviewApplication {
  id: string;
  applicantId: string;
  applicantName: string;
  message: string | null;
  createdAt: string | null;
}

export interface GuildMe {
  guild: GuildDetail | null;
  rank: GuildRank | null;
  invites: GuildInvite[];
  applications: GuildOwnApplication[];
}

export interface GuildDirectoryPage {
  guilds: GuildSummary[];
  nextCursor: string | null;
}
