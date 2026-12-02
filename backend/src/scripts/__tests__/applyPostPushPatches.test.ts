import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyPostPushPatches, POST_PUSH_PATCHES } from '../applyPostPushPatches';

test('post-push patch set is static, ordered, and complete', () => {
  assert.deepEqual(
    POST_PUSH_PATCHES.map((patch) => patch.name),
    [
      'required-pg-trgm-extension',
      'messages-source-check',
      'default-targeted-automod-policy',
      'ai-moderation-safe-defaults',
      'remove-legacy-broad-chat-profanity-filters',
      'embed-assets-normalize-status',
      'embed-assets-remove-invalid-pending',
      'embed-assets-clear-ready-leases',
      'embed-assets-status-constraint',
      'embed-assets-pending-lease-constraint',
      'mcp-oauth-s256-constraint',
      'mcp-oauth-code-scopes-constraint',
      'mcp-oauth-grant-scopes-constraint',
      'restore-missing-event-commands',
      'correct-sos-event-name',
      'add-sts-event-shortcut',
      'retire-parties-wipe',
    ],
  );

  assert.match(POST_PUSH_PATCHES[0].sql, /CREATE EXTENSION IF NOT EXISTS pg_trgm/);
  const sourceSql = POST_PUSH_PATCHES[1].sql;
  for (const source of ['game', 'discord', 'hud', 'relay', 'mcp', 'ws', 'bot', 'web']) {
    assert.match(sourceSql, new RegExp(`'${source}'`));
  }
  assert.match(sourceSql, /position\('bot' IN definition\) = 0/);
  assert.match(sourceSql, /position\('''web''::text' IN definition\) = 0/);
  assert.match(POST_PUSH_PATCHES[2].sql, /require_target/);
  assert.match(POST_PUSH_PATCHES[3].sql, /ON CONFLICT/);
  assert.match(POST_PUSH_PATCHES[4].sql, /fuck/);
  assert.match(POST_PUSH_PATCHES[4].sql, /assh/);
  assert.match(POST_PUSH_PATCHES[4].sql, /chat_profanity_literal_cleanup_v1/);
  for (const constraint of [
    'embed_assets_status_check',
    'embed_assets_pending_lease_check',
  ]) {
    assert.ok(POST_PUSH_PATCHES.some((patch) => new RegExp(constraint).test(patch.sql)));
  }
  for (const constraint of [
    'mcp_oauth_codes_s256_check',
    'mcp_oauth_codes_scopes_check',
    'mcp_oauth_grants_scopes_check',
  ]) {
    assert.ok(POST_PUSH_PATCHES.some((patch) => new RegExp(constraint).test(patch.sql)));
  }
  const migration = readFileSync(join(process.cwd(),
    'prisma/migrations/20260926000000_restore_missing_event_commands/migration.sql'), 'utf8');
  const seed = POST_PUSH_PATCHES.find((patch) => patch.name === 'restore-missing-event-commands');
  assert.equal(seed?.sql.trim(), migration.slice(migration.indexOf('INSERT INTO chat_commands')).trim());
});

test('bot giveaway announcements are accepted by the idempotent migration', () => {
  const sql = readFileSync(join(process.cwd(), 'prisma/migrations/20260925193000_allow_bot_message_source/migration.sql'), 'utf8');
  assert.match(sql, /position\('bot' IN definition\) = 0/);
  for (const source of ['game', 'discord', 'hud', 'relay', 'mcp', 'ws', 'bot']) {
    assert.match(sql, new RegExp(`'${source}'::text`));
  }
});

test('web-source migration exactly matches the post-push compatibility patch', () => {
  const sql = readFileSync(join(process.cwd(), 'prisma/migrations/20261015070000_allow_web_message_source/migration.sql'), 'utf8');
  assert.equal(sql.slice(sql.indexOf('DO $$')).trim(), POST_PUSH_PATCHES[1].sql.trim());
  assert.match(sql, /position\('''web''::text' IN definition\) = 0/);
  assert.match(sql, /t\.oid = 'messages'::regclass/);
});

test('applyPostPushPatches executes every patch exactly once', async () => {
  const executed: string[] = [];
  await applyPostPushPatches({
    $executeRawUnsafe: async (sql: string) => {
      executed.push(sql);
    },
  });

  assert.deepEqual(executed, POST_PUSH_PATCHES.map((patch) => patch.sql));
});

// Data repairs must run in both manual migrations and the hosted db-push path.
test('sos repair targets only that shortcut and preserves response templates and settings', () => {
  const patch = POST_PUSH_PATCHES.find((item) => item.name === 'correct-sos-event-name');
  assert.ok(patch);
  const migration = readFileSync(join(process.cwd(),
    'prisma/migrations/20261006180000_correct_sos_event_name/migration.sql'), 'utf8');
  assert.equal(patch.sql.trim(), migration.trim());
  assert.match(patch.sql, /WHERE trigger = '\/sos'/);
  assert.match(patch.sql, /replace\(response, 'Surface to Air', 'Swarm of Suitors'\)/);
  assert.doesNotMatch(patch.sql, /SET\s+(enabled|cooldown_sec|target_channel_id|allowed_channel_id|action_type)\s*=/i);
});

test('sts announces Surface to Air and preserves an existing administrator command', () => {
  const patch = POST_PUSH_PATCHES.find((item) => item.name === 'add-sts-event-shortcut');
  assert.ok(patch);
  const migration = readFileSync(join(process.cwd(),
    'prisma/migrations/20261006221000_add_sts_event_shortcut/migration.sql'), 'utf8');
  assert.equal(patch.sql.trim(), migration.trim());
  assert.match(patch.sql, /VALUES \('\/sts', 'Announce Surface to Air', 'Surface to Air event on this server\.'/);
  assert.match(patch.sql, /ON CONFLICT \(trigger\) DO NOTHING/);
});

test('party retirement wipe matches its migration, deletes children first and drops nothing', () => {
  const patch = POST_PUSH_PATCHES.find((item) => item.name === 'retire-parties-wipe');
  assert.ok(patch);
  const migration = readFileSync(join(process.cwd(),
    'prisma/migrations/20261202000100_retire_parties_wipe/migration.sql'), 'utf8');
  assert.equal(patch.sql.trim(), migration.trim());
  const order = ['party_messages', 'party_invites', 'party_members', '"parties"'].map((table) => patch.sql.indexOf(`DELETE FROM "${table.replace(/"/g, '')}"`));
  assert.ok(order.every((index) => index > 0));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.doesNotMatch(patch.sql, /DROP|TRUNCATE/i);
});
