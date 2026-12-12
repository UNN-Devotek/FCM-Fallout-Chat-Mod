import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { GUILD_COLOR_PRESETS, DEFAULT_GUILD_COLOR_ID, guildColorHex, safeGuildHex } from '../guilds/guildColors';

// The guild color picker mirrors the backend's FREE name-color presets. The backend
// file is the source of truth; parse its FREE_COLORS block so the two cannot drift.
function backendFreeColors(): { id: string; label: string; hex: string }[] {
  const src = readFileSync(resolve(__dirname, '../../../../../backend/src/services/cosmetics/presets.ts'), 'utf8');
  const start = src.indexOf('export const FREE_COLORS');
  expect(start, 'FREE_COLORS not found in backend presets.ts').toBeGreaterThan(-1);
  const block = src.slice(start, src.indexOf('] as const;', start));
  return [...block.matchAll(/\{\s*id:\s*'([^']+)',\s*label:\s*'([^']+)',\s*hex:\s*'(#[0-9A-Fa-f]{6})'/g)]
    .map(m => ({ id: m[1], label: m[2], hex: m[3] }));
}

describe('guild color presets', () => {
  it('match the backend FREE_COLORS exactly (ids, labels, hex, order)', () => {
    const backend = backendFreeColors();
    expect(backend.length).toBeGreaterThan(0);
    expect(GUILD_COLOR_PRESETS.map(p => ({ id: p.id, label: p.label, hex: p.hex }))).toEqual(backend);
  });

  it('resolves preset ids and only accepts #RRGGBB hex', () => {
    expect(guildColorHex(DEFAULT_GUILD_COLOR_ID)).toBe(GUILD_COLOR_PRESETS[0].hex);
    expect(guildColorHex('cryo')).toBe('#57DBDB');
    expect(guildColorHex('supporter-only')).toBeNull();
    expect(guildColorHex(null)).toBeNull();
    expect(safeGuildHex('#a1B2c3')).toBe('#a1B2c3');
    expect(safeGuildHex('#abc')).toBeNull();
    expect(safeGuildHex('red')).toBeNull();
    expect(safeGuildHex(42)).toBeNull();
  });
});
