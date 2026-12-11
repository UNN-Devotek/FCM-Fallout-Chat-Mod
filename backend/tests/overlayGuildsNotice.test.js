'use strict';

/**
 * The "parties replaced by guilds, please update" notice for overlays released before guilds:
 * which versions get it, and that reconnects do not repeat it.
 */
const notice = require('../src/services/overlayGuildsNotice');

beforeEach(() => notice.resetOverlayGuildsNotices());

describe('overlayNeedsGuildsUpdate', () => {
  test('flags plain release overlays older than the first guilds release', () => {
    expect(notice.MIN_OVERLAY_GUILDS_VERSION).toBe('1.4.5');
    for (const version of ['1.4.4', '1.4.3', 'v1.3.100', ' 1.0.0 ']) {
      expect(notice.overlayNeedsGuildsUpdate(version)).toBe(true);
    }
  });

  test('leaves guild-capable, QA, website and malformed clients alone', () => {
    for (const version of ['1.4.5', '1.5.0', '2.0.0', '1.4.4-qa.20261211000000', '1.3.91-qa.1', '', 'garbage',
      undefined, null, ['1.4.4'], 144]) {
      expect(notice.overlayNeedsGuildsUpdate(version)).toBe(false);
    }
  });
});

describe('claimOverlayGuildsNotice', () => {
  test('sends once per user per interval, then again after it', () => {
    const start = 1_000_000;
    expect(notice.claimOverlayGuildsNotice('u-1', '1.4.4', start)).toBe(true);
    expect(notice.claimOverlayGuildsNotice('u-1', '1.4.4', start + 60_000)).toBe(false);
    expect(notice.claimOverlayGuildsNotice('u-2', '1.4.4', start + 60_000)).toBe(true);
    expect(notice.claimOverlayGuildsNotice('u-1', '1.4.4', start + notice.NOTICE_INTERVAL_MS)).toBe(true);
  });

  test('never claims for an up-to-date client or a missing user', () => {
    expect(notice.claimOverlayGuildsNotice('u-3', '1.4.5')).toBe(false);
    expect(notice.claimOverlayGuildsNotice('u-3', undefined)).toBe(false);
    expect(notice.claimOverlayGuildsNotice('', '1.4.4')).toBe(false);
    // A later old-build connection for the same user is still told.
    expect(notice.claimOverlayGuildsNotice('u-3', '1.4.4')).toBe(true);
  });

  test('the notice names guilds and how to update, with no emoji', () => {
    expect(notice.OVERLAY_GUILDS_UPDATE_NOTICE).toMatch(/Parties have been replaced by Guilds/);
    expect(notice.OVERLAY_GUILDS_UPDATE_NOTICE).toMatch(/falloutchatmod\.com/);
    expect(/[^\x20-\x7e]/.test(notice.OVERLAY_GUILDS_UPDATE_NOTICE)).toBe(false);
  });
});
