import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { discordEventShortcutName, findEventShortcutCommand } from '../discordOverlayCommandService';

describe('discordEventShortcutName', () => {
  test('converts every requested overlay event trigger to a Discord command name', () => {
    const triggers = [
      '/gu', '/dc', '/lits', '/mj', '/mw', '/nw', '/uf', '/gm', '/dg', '/dpt',
      '/en', '/enc', '/fr', '/ftp', '/hots', '/jb', '/lb', '/ovn', '/pp', '/pte',
      '/rr', '/rs', '/sa', '/sas', '/sbq', '/sos', '/sts', '/tol', '/tt', '/tym', '/ss',
    ];

    assert.deepEqual(triggers.map(discordEventShortcutName), triggers.map((trigger) => trigger.slice(1)));
  });

  test('does not allow malformed or reserved commands to replace existing Discord commands', () => {
    assert.equal(discordEventShortcutName('gu'), null);
    assert.equal(discordEventShortcutName('/wiki'), null);
    assert.equal(discordEventShortcutName('/moderate'), null);
    assert.equal(discordEventShortcutName('/not valid'), null);
    assert.equal(discordEventShortcutName('/cosmetics'), null);
    assert.equal(discordEventShortcutName('/name'), null);
  });
});

describe('findEventShortcutCommand', () => {
  const events = [
    { trigger: '/gu', alias: null },
    { trigger: '/scorched', alias: '/sbq' },
  ];

  test('resolves a configured event by trigger or alias', () => {
    assert.equal(findEventShortcutCommand('gu', events), events[0]);
    assert.equal(findEventShortcutCommand('sbq', events), events[1]);
  });

  test('leaves commands owned by other services alone instead of treating them as unknown events', () => {
    assert.equal(findEventShortcutCommand('cosmetics', events), null);
    assert.equal(findEventShortcutCommand('name', events), null);
    assert.equal(findEventShortcutCommand('ticket', events), null);
    assert.equal(findEventShortcutCommand('gu', []), null);
  });
});
