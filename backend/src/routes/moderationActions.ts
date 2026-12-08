import express from 'express';
import multer from 'multer';
import { requireClientOrDiscordRole, requireDiscordRole } from '../middleware/auth';
import env from '../config/environment';
import {
  kickUserHandler, muteUserHandler, unmuteUserHandler, getHudAutoEventMuteHandler, setHudAutoEventMuteHandler,
  getGlobalHudAutoEventMuteHandler, setGlobalHudAutoEventMuteHandler,
  createBanHandler, listBansHandler, getBanHandler, editBanHandler, reverseBanHandler,
  streamBanEvidenceHandler, listEvidenceHandler, lookupUserHandler,
} from '../controllers/moderationActionsController';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 5 }, // 10MB each, max 5 files per ban
});
const router = express.Router();

const mod = requireDiscordRole(env.OWNER_ROLE_ID, env.ADMIN_ROLE_ID, env.MODERATOR_ROLE_ID);

// User lookup for the ban-form prefill / search bar
router.get('/users/lookup', mod, lookupUserHandler);

// Kick / Mute / Unmute
router.post('/kicks', mod, kickUserHandler);
router.post('/mutes', mod, muteUserHandler);
router.delete('/mutes/:userId', mod, unmuteUserHandler);
const hudMod = requireClientOrDiscordRole('moderator');
router.get('/users/:userId/hud-auto-event-mute', hudMod, getHudAutoEventMuteHandler);
router.put('/users/:userId/hud-auto-event-mute', hudMod, setHudAutoEventMuteHandler);
router.get('/hud-auto-event-mute', hudMod, getGlobalHudAutoEventMuteHandler);
router.put('/hud-auto-event-mute', requireClientOrDiscordRole('admin'), setGlobalHudAutoEventMuteHandler);

// Bans
router.post('/bans', mod, upload.array('evidenceFiles', 5), createBanHandler);
router.get('/bans', mod, listBansHandler);
router.get('/bans/:id', mod, getBanHandler);
router.patch('/bans/:id', mod, editBanHandler);
router.post('/bans/:id/reverse', mod, reverseBanHandler);
router.get('/bans/:id/evidence/:fileId', mod, streamBanEvidenceHandler);

// Evidence gallery
router.get('/evidence', mod, listEvidenceHandler);

export default router;
module.exports = router;
