/**
 * Unit tests for spaFallback.ts — which unanswered GET paths receive the dashboard's index.html.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { isSpaFallbackPath } from '../spaFallback';

describe('isSpaFallbackPath', () => {
  test('client-side routes fall back to the dashboard', () => {
    for (const path of ['/', '/link', '/report', '/guilds/abc', '/downloads', '/well-known', '/apix', '/relay-status']) {
      assert.equal(isSpaFallbackPath(path), true, path);
    }
  });

  test('API, auth and socket paths reach the JSON 404', () => {
    for (const path of ['/api/unknown', '/auth/unknown', '/ws', '/ws/chat', '/relay']) {
      assert.equal(isSpaFallbackPath(path), false, path);
    }
  });

  test('unknown /.well-known/ documents are not answered with the site HTML', () => {
    for (const path of ['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration',
      '/.well-known/oauth-protected-resource/mcp', '/.well-known/security.txt']) {
      assert.equal(isSpaFallbackPath(path), false, path);
    }
  });
});
