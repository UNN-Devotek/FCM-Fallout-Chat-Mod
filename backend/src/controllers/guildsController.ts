/**
 * REST transport for guilds (`/api/guilds`, `/api/guilds/public` and the staff
 * routes under `/api/admin/guilds`). Every rule lives in
 * services/guilds/guildService; this file only marshals requests, maps
 * GuildError to RFC 7807 and wraps success bodies in `{ data }`.
 */
import { Request, Response, NextFunction, RequestHandler } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { createError } from '../middleware/errorHandler';
import { paramStr } from '../utils/reqParams';
import { guildsEnabled } from '../config/features';
import { uploadPartyImage } from '../config/storage';
import { resolveInternalActorId } from '../utils/resolveActorId';
import { getEffectiveRole, isPrivilegedRole } from '../services/userRoleService';
import { loadGuildHistory } from '../services/guilds/guildChatService';
import * as guilds from '../services/guilds/guildService';
import { GuildError } from '../services/guilds/guildService';
import { BASE_RESERVED_GUILD_TAGS } from '../services/guilds/guildPolicy';

/** 404 every guild route while GUILDS_ENABLED is off. */
export const requireGuildsEnabled: RequestHandler = (_req, _res, next) => {
  if (guildsEnabled()) next();
  else next(createError(404, 'Not found'));
};

function callerId(req: Request): string {
  return (req.user as { id?: string } | undefined)?.id ?? '';
}

async function staffActorId(req: Request): Promise<string | null> {
  try {
    return await resolveInternalActorId((req as Request & { adminUser?: { id?: string } }).adminUser?.id);
  } catch {
    return null;
  }
}

async function isStaff(userId: string): Promise<boolean> {
  if (!userId) return false;
  try {
    return isPrivilegedRole(await getEffectiveRole(userId));
  } catch {
    return false;
  }
}

type Handler = (req: Request, res: Response) => Promise<unknown>;

/** Run a handler; GuildError becomes RFC 7807 with its status, anything else 500s. */
function route(handler: Handler, status = 200): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await handler(req, res);
      if (!res.headersSent) res.status(status).json({ data: data ?? null });
    } catch (err) {
      if (err instanceof GuildError) next(createError(err.status, err.message, err.code ? { code: err.code } : {}));
      else next(err);
    }
  };
}

function guildIdParam(req: Request): string {
  const id = paramStr(req, 'id');
  if (!guilds.UUID_RE.test(id)) throw new GuildError(404, 'Guild not found.', 'guild_not_found');
  return id;
}

// ── Member-facing routes ─────────────────────────────────────────────────────

export const listGuilds = route(req => guilds.listDirectory(req.query as Record<string, unknown>));
export const listPublicGuilds = route(async (req) => {
  if (!guildsEnabled()) throw new GuildError(404, 'Not found');
  // Public mode: the directory only. No rosters, chat, motd or settings.
  return guilds.listDirectory(req.query as Record<string, unknown>);
});
export const getMyGuild = route(req => guilds.getMyGuild(callerId(req)));
export const createGuild = route(req => guilds.createGuild(callerId(req), (req.body ?? {}) as Record<string, unknown>), 201);
export const getGuild = route(async req => guilds.getGuildProfile(guildIdParam(req), callerId(req), { staff: false }));
export const getGuildMembers = route(async (req) => {
  const id = guildIdParam(req);
  const staff = await isStaff(callerId(req));
  return { members: await guilds.listMembers(id, callerId(req), { staff }) };
});
export const getGuildHistory = route(async (req) => {
  const id = guildIdParam(req);
  const history = await loadGuildHistory(callerId(req), { before: req.query.before, limit: req.query.limit });
  if (history.guildId !== id) throw new GuildError(403, 'You are not a member of this guild.', 'not_member');
  return history;
});
export const updateGuild = route(req => guilds.updateGuild(callerId(req), guildIdParam(req), (req.body ?? {}) as Record<string, unknown>));
export const joinGuild = route(async (req) => { await guilds.joinGuild(callerId(req), guildIdParam(req)); return { joined: true }; });
export const applyToGuild = route(req => guilds.applyToGuild(callerId(req), guildIdParam(req), req.body?.message), 201);
export const listApplications = route(async req => ({ applications: await guilds.listApplications(callerId(req), guildIdParam(req)) }));
export const approveApplication = route(req => guilds.reviewApplication(callerId(req), guildIdParam(req), paramStr(req, 'appId'), 'approve'));
export const denyApplication = route(req => guilds.reviewApplication(callerId(req), guildIdParam(req), paramStr(req, 'appId'), 'deny'));
export const withdrawApplication = route(req => guilds.withdrawApplication(callerId(req), paramStr(req, 'appId')));
export const inviteSearch = route(async req => ({ users: await guilds.searchInvitees(callerId(req), guildIdParam(req), req.query.q) }));
export const inviteToGuild = route(req => guilds.inviteUser(callerId(req), guildIdParam(req), req.body?.userId), 201);
export const acceptInvite = route(req => guilds.respondToInvite(callerId(req), paramStr(req, 'inviteId'), 'accept'));
export const declineInvite = route(req => guilds.respondToInvite(callerId(req), paramStr(req, 'inviteId'), 'decline'));
export const leaveGuild = route(async (req) => { await guilds.leaveGuild(callerId(req), guildIdParam(req)); return { left: true }; });
export const kickMember = route(async (req) => { await guilds.kickMember(callerId(req), guildIdParam(req), req.body?.userId); return { removed: true }; });
export const promoteMember = route(async req => ({ rank: await guilds.changeRank(callerId(req), guildIdParam(req), req.body?.userId, 'promote') }));
export const demoteMember = route(async req => ({ rank: await guilds.changeRank(callerId(req), guildIdParam(req), req.body?.userId, 'demote') }));
export const transferLeadership = route(async (req) => { await guilds.transferLeadership(callerId(req), guildIdParam(req), req.body?.userId); return { transferred: true }; });
export const claimLeadership = route(async (req) => { await guilds.claimLeadership(callerId(req), guildIdParam(req)); return { claimed: true }; });
export const disbandGuild = route(async (req) => { await guilds.disbandGuild(guildIdParam(req), callerId(req)); return { disbanded: true }; });

// ── Emblem upload (same MinIO path and limits as party images had) ───────────

const MAX_EMBLEM_BYTES = 8 * 1024 * 1024;
const EMBLEM_MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/gif': 'gif',
  'image/webp': 'webp', 'image/bmp': 'bmp', 'image/avif': 'avif',
};

export const uploadEmblem = route(async (req) => {
  const membership = await guilds.getMembership(callerId(req));
  if (!membership || membership.rank !== 'master') throw new GuildError(403, 'Only a Guild Master can upload an emblem.');
  const file = (req as Request & { file?: Express.Multer.File }).file;
  if (!file) throw new GuildError(400, 'No image file provided. Send multipart/form-data with field "image".');
  const mime = (file.mimetype || '').toLowerCase();
  const ext = EMBLEM_MIME_TO_EXT[mime];
  if (!ext) throw new GuildError(415, `Unsupported media type "${mime}". Use PNG, JPEG, GIF, WebP, BMP or AVIF.`);
  if (file.size > MAX_EMBLEM_BYTES) throw new GuildError(413, 'Emblem too large. Maximum is 8 MB.');
  const url = await uploadPartyImage(uuidv4(), ext, file.buffer, mime);
  return { url };
}, 201);

// ── Staff routes (/api/admin/guilds...) ──────────────────────────────────────

export const adminListGuilds = route(req => guilds.adminListGuilds(req.query as Record<string, unknown>));
export const adminGetGuild = route(req => guilds.adminGetGuild(guildIdParam(req)));
export const adminListMessages = route(async req => ({
  messages: await guilds.listGuildMessages(guildIdParam(req), { before: req.query.before, limit: req.query.limit, includeDeleted: req.query.includeDeleted === 'true' }),
}));
export const adminDeleteMessage = route(async (req) => {
  await guilds.adminDeleteMessage(await staffActorId(req), guildIdParam(req), paramStr(req, 'messageId'));
  return { deleted: true };
});
export const adminResetTag = route(async (req) => { await guilds.adminResetTag(await staffActorId(req), guildIdParam(req)); return { tag: null }; });
export const adminResetName = route(async req => ({ name: await guilds.adminResetName(await staffActorId(req), guildIdParam(req)) }));
export const adminRemoveMember = route(async (req) => {
  await guilds.adminRemoveMember(await staffActorId(req), guildIdParam(req), paramStr(req, 'userId'));
  return { removed: true };
});
export const adminSetCap = route(async req => ({ maxMembers: await guilds.adminSetCap(await staffActorId(req), guildIdParam(req), req.body?.maxMembers) }));
export const adminDisband = route(async (req) => {
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 300) : undefined;
  await guilds.disbandGuild(guildIdParam(req), await staffActorId(req), { staff: true, reason });
  return { disbanded: true };
});
export const adminGetReservedTags = route(async () => ({
  base: [...BASE_RESERVED_GUILD_TAGS],
  extra: await guilds.getReservedTagExtras(),
}));
export const adminSetReservedTags = route(async req => ({ extra: await guilds.setReservedTagExtras(await staffActorId(req), req.body?.tags) }));
