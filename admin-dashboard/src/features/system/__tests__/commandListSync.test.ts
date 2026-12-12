/**
 * Guards the four hand-maintained command lists against drift.
 *
 * Backend `commandService.ts` is the source of truth; these three frontend lists are
 * user-facing documentation and autocomplete data:
 *   - ChatOverlay  BUILTIN_RELAYS / BUILTIN_FORMS   (autocomplete + input tinting)
 *   - HelpContent  BUILTIN_COMMANDS                 (/help page, dashboard + public)
 *   - PublicCommandsKeybindsPage CHANNEL/GUILD/...  (landing page reference)
 *
 * They had drifted badly. The worst case was a PRIVACY bug: HelpContent once documented
 * the public Raids shortcut `/r` as a private command. A user following the published help
 * would have broadcast a private message to a public channel and into Discord.
 *
 * The invariant these tests encode: a PUBLIC channel shortcut must never be described as
 * a guild command, the PRIVATE guild command must never be described as a channel, and
 * the retired party shortcuts (/recent /rp /p1 /p2 /p3) are gone everywhere.
 */
import { describe, it, expect } from 'vitest';

import { BUILTIN_COMMANDS } from '../HelpContent';
import {
  CHANNEL_CMDS,
  GUILD_CMDS,
  GUILD_MOD_CMDS,
  FO76_CMDS,
  GIVEAWAY_CMDS,
  UTILITY_CMDS,
} from '../../auth/PublicCommandsKeybindsPage';
import { BUILTIN_RELAYS, BUILTIN_FORMS } from '../../chat/ChatOverlay';
import { HUD_CHANNEL_COMMANDS, HUD_KEYBIND_ROWS } from '../HudKeybindGuide';

/**
 * Mirrors `commandService.ts` CHANNEL_SHORTCUTS. These are PUBLIC channels that relay to
 * Discord. If a shortcut is added/removed there, update this and the lists will be checked.
 */
const PUBLIC_CHANNEL_TRIGGERS = ['/g', '/t', '/e', '/r', '/raid', '/i'] as const;

/** Private guild command — routed client-side to guild:send, never relayed. */
const GUILD_TRIGGERS = ['/c'] as const;

/** Party shortcuts retired by the guild system (docs/product/guilds.md). */
const RETIRED_PARTY_TRIGGERS = ['/recent', '/rp', '/p1', '/p2', '/p3'] as const;

const GUILD_WORDS = /\bguilds?\b/i;
const PARTY_WORDS = /\bpart(y|ies)\b/i;

describe('command list drift guards', () => {
  describe('public channel shortcuts are never described as guild commands', () => {
    for (const trigger of PUBLIC_CHANNEL_TRIGGERS) {
      it(`${trigger} is not documented as a guild command`, () => {
        const help = BUILTIN_COMMANDS.find(c => c.trigger === trigger);
        if (help) {
          expect(
            GUILD_WORDS.test(help.description) || PARTY_WORDS.test(help.description),
            `HelpContent describes the public channel ${trigger} as a private command: "${help.description}"`,
          ).toBe(false);
        }

        const publicRow = CHANNEL_CMDS.find(c => c.trigger === trigger);
        if (publicRow) {
          expect(GUILD_WORDS.test(publicRow.description)).toBe(false);
        }

        const relay = BUILTIN_RELAYS.find(r => r.cmd.trigger === trigger);
        if (relay) {
          expect(GUILD_WORDS.test(relay.cmd.description)).toBe(false);
        }
      });
    }
  });

  describe('the guild command is described as a guild command everywhere', () => {
    for (const trigger of GUILD_TRIGGERS) {
      it(`${trigger} is documented as a guild command in every list`, () => {
        const descs = [
          BUILTIN_COMMANDS.find(c => c.trigger === trigger)?.description,
          GUILD_CMDS.find(c => c.trigger === trigger)?.description,
          BUILTIN_FORMS.find(c => c.trigger === trigger)?.description,
        ];
        for (const desc of descs) {
          expect(desc, `${trigger} missing from a command list`).toBeDefined();
          expect(GUILD_WORDS.test(desc ?? '')).toBe(true);
        }
      });
    }
  });

  it('the retired party shortcuts are gone from every list', () => {
    const everywhere = [
      ...BUILTIN_RELAYS.map(r => r.cmd.trigger),
      ...BUILTIN_FORMS.map(c => c.trigger),
      ...BUILTIN_COMMANDS.map(c => c.trigger),
      ...[...CHANNEL_CMDS, ...GUILD_CMDS, ...FO76_CMDS, ...GIVEAWAY_CMDS, ...UTILITY_CMDS]
        .flatMap(c => [c.trigger, ...(c.note?.match(/\/[a-z0-9]+/gi) ?? [])]),
    ];
    for (const trigger of RETIRED_PARTY_TRIGGERS) {
      expect(everywhere, `${trigger} is still documented or offered`).not.toContain(trigger);
    }
  });

  it('/g stays the public General relay', () => {
    const g = BUILTIN_RELAYS.find(r => r.cmd.trigger === '/g');
    expect(g?.cmd.description).toMatch(/general/i);
  });

  it('no trigger is classified as both a public channel and a guild command', () => {
    const overlap = PUBLIC_CHANNEL_TRIGGERS.filter(t =>
      (GUILD_TRIGGERS as readonly string[]).includes(t),
    );
    expect(overlap).toEqual([]);
  });

  it('every public channel shortcut is offered by ChatOverlay autocomplete', () => {
    const relayTriggers = BUILTIN_RELAYS.map(r => r.cmd.trigger);
    for (const trigger of PUBLIC_CHANNEL_TRIGGERS) {
      expect(relayTriggers, `${trigger} missing from BUILTIN_RELAYS`).toContain(trigger);
    }
  });

  it('aliases noted in one list resolve to a real trigger in another', () => {
    // e.g. CHANNEL_CMDS documents "alias: /raid" on /r — /raid must exist in BUILTIN_RELAYS.
    const allKnown = new Set<string>([
      ...BUILTIN_RELAYS.map(r => r.cmd.trigger),
      ...BUILTIN_FORMS.map(c => c.trigger),
      ...BUILTIN_COMMANDS.map(c => c.trigger),
    ]);
    const rows = [...CHANNEL_CMDS, ...GUILD_CMDS, ...FO76_CMDS, ...GIVEAWAY_CMDS, ...UTILITY_CMDS];
    for (const row of rows) {
      for (const alias of row.note?.match(/alias(?:es)?:\s*(\/[^\s,]+)/gi) ?? []) {
        const trigger = alias.replace(/alias(?:es)?:\s*/i, '');
        // /server-status and /codes are backend-only aliases with no autocomplete entry.
        if (['/server-status', '/codes'].includes(trigger)) continue;
        expect(allKnown, `alias ${trigger} has no corresponding command`).toContain(trigger);
      }
    }
  });

  it('documents the HUD start-typing controls and channel command set', () => {
    const start = HUD_KEYBIND_ROWS.find(row => row.key === 'Insert');
    expect(start?.config).toContain('openKey=INSERT');
    expect(start?.config).not.toContain('OpenChatKey=INSERT');
    expect(start?.description).toMatch(/start typing/i);
    expect(HUD_KEYBIND_ROWS.map(row => row.key)).toEqual(
      expect.arrayContaining(['Enter', 'Escape', 'Arrow Up / Down', 'Optional newest key', 'Page Down', 'Page Up', 'F11']),
    );
    expect(HUD_KEYBIND_ROWS.find(row => row.key === 'Arrow Up / Down')?.description).toMatch(/ignored until Insert/i);
    expect(HUD_KEYBIND_ROWS.find(row => row.key === 'Optional newest key')?.description).toMatch(/packaged default is unbound/i);
    expect(HUD_CHANNEL_COMMANDS).toEqual(['/g', '/t', '/e', '/i', '/r', '/s']);
  });

  it('documents the shared /guild command set and the moderator mutes on every list', () => {
    for (const trigger of ['/guild', '/guild mute']) {
      expect(BUILTIN_COMMANDS.some(c => c.trigger === trigger), `${trigger} missing from HelpContent`).toBe(true);
      expect(BUILTIN_FORMS.some(c => c.trigger === trigger), `${trigger} missing from overlay autocomplete`).toBe(true);
    }
    expect(GUILD_CMDS.map(c => c.trigger)).toEqual(expect.arrayContaining(['/c', '/guild', '/guild roster', '/guild join']));
    expect(GUILD_MOD_CMDS.map(c => c.trigger)).toEqual(['/guild mute', '/guild unmute', '/guild muted']);
  });
});
