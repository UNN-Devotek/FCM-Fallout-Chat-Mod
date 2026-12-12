/**
 * Client-side guild types. Shapes follow the backend contract in
 * backend/src/services/guilds/guildService.ts (`serializeGuild`, `getMyGuild`,
 * `listMembers`, ...) as documented in docs/backend/api-reference.md. Every
 * reader goes through the normalizers in guildHelpers.ts so a missing optional
 * field degrades to an empty value instead of crashing the overlay.
 */

export type GuildRank = 'master' | 'officer' | 'member';
export type GuildRecruitment = 'open' | 'apply' | 'invite';

/** One row of the ranked directory (`GET /api/guilds`, `GET /api/guilds/public`). */
export interface GuildSummary {
  id: string;
  name: string;
  /** Uppercase tag, or null until the Guild Master picks one (e.g. after a staff reset). */
  tag: string | null;
  /** Free name-color preset id (FREE_COLORS). The server sends it as `color`. */
  colorPresetId: string | null;
  /** Resolved hex for the preset (server `colorHex`); derived client-side when absent. */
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
  /** The change holding the tag lock (null while changes remain). */
  tagChangedAt: string | null;
  /** Tag changes left in the rolling 30-day window; null from servers that predate the limit of 3. */
  tagChangesLeft: number | null;
  /** When the tag may change again; null when it may change now (or from older servers). */
  nextTagChangeAt: string | null;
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
  /** Pending applications to review (Officers and the Guild Master; 0 otherwise). */
  pendingApplicationCount: number;
  invites: GuildInvite[];
  applications: GuildOwnApplication[];
}

/** One row of `GET /api/guilds/:id/invite-search?q=` (Officer+). */
export interface GuildInviteCandidate {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  /** Already in a guild, so an invite would be refused (`target_in_guild`). */
  inGuild: boolean;
}

export interface GuildDirectoryPage {
  guilds: GuildSummary[];
  nextCursor: string | null;
}
