import express from 'express';
import multer from 'multer';
import {
  requireGuildsEnabled,
  listGuilds,
  getMyGuild,
  createGuild,
  getGuild,
  getGuildMembers,
  getGuildHistory,
  updateGuild,
  joinGuild,
  applyToGuild,
  listApplications,
  approveApplication,
  denyApplication,
  withdrawApplication,
  inviteSearch,
  inviteToGuild,
  acceptInvite,
  declineInvite,
  leaveGuild,
  kickMember,
  promoteMember,
  demoteMember,
  transferLeadership,
  claimLeadership,
  disbandGuild,
  uploadEmblem,
} from '../controllers/guildsController';
import {
  guildsListLimiter,
  guildCreateLimiter,
  guildJoinLimiter,
  guildInviteLimiter,
  guildEmblemUploadLimiter,
} from '../middleware/rateLimiter';

// multer in-memory storage: validated and stored to MinIO inside the controller.
const emblemUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 }, // 8 MB hard cap at the multer layer
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error(`Unsupported file type: ${file.mimetype}`));
    }
  },
});

/** Mounted at /api/guilds behind requireClientAuth. */
const router = express.Router();

// Feature gate first: with GUILDS_ENABLED off every guild route is a clean 404.
router.use(requireGuildsEnabled);

// Literal segments before /:id so they are never parsed as a guild id.
router.post('/upload-emblem', guildEmblemUploadLimiter, emblemUpload.single('image'), uploadEmblem);
router.get('/me', guildsListLimiter, getMyGuild);
router.delete('/applications/:appId', guildJoinLimiter, withdrawApplication);
router.post('/invites/:inviteId/accept', guildJoinLimiter, acceptInvite);
router.post('/invites/:inviteId/decline', guildJoinLimiter, declineInvite);

router.get('/', guildsListLimiter, listGuilds);
router.post('/', guildCreateLimiter, createGuild);

router.get('/:id', guildsListLimiter, getGuild);
router.get('/:id/members', guildsListLimiter, getGuildMembers);
router.get('/:id/messages', guildsListLimiter, getGuildHistory);
router.patch('/:id', guildInviteLimiter, updateGuild);
router.delete('/:id', guildInviteLimiter, disbandGuild);

router.post('/:id/join', guildJoinLimiter, joinGuild);
router.post('/:id/apply', guildJoinLimiter, applyToGuild);
router.get('/:id/applications', guildsListLimiter, listApplications);
router.post('/:id/applications/:appId/approve', guildInviteLimiter, approveApplication);
router.post('/:id/applications/:appId/deny', guildInviteLimiter, denyApplication);
router.get('/:id/invite-search', guildsListLimiter, inviteSearch);
router.post('/:id/invite', guildInviteLimiter, inviteToGuild);
router.post('/:id/leave', guildJoinLimiter, leaveGuild);
router.post('/:id/kick', guildInviteLimiter, kickMember);
router.post('/:id/promote', guildInviteLimiter, promoteMember);
router.post('/:id/demote', guildInviteLimiter, demoteMember);
router.post('/:id/transfer', guildInviteLimiter, transferLeadership);
router.post('/:id/claim', guildInviteLimiter, claimLeadership);

export default router;
