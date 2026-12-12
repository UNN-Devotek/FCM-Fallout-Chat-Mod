/**
 * Guild colors are the FREE name-color presets. This is a mirror of
 * `FREE_COLORS` in backend/src/services/cosmetics/presets.ts (the overlay and the
 * public website cannot rely on the authenticated cosmetics catalog), and
 * `guildColors.test.ts` fails if the two lists drift apart.
 */
export interface GuildColorPreset { id: string; label: string; hex: string }

export const GUILD_COLOR_PRESETS: readonly GuildColorPreset[] = [
  { id: 'rose-quartz',     label: 'Rose Quartz',     hex: '#EDABAB' },
  { id: 'wasteland-wheat', label: 'Wasteland Wheat', hex: '#EAEA9A' },
  { id: 'sage',            label: 'Sage',            hex: '#B8CF81' },
  { id: 'mutagen',         label: 'Mutagen',         hex: '#8CDB57' },
  { id: 'stimpak',         label: 'Stimpak',         hex: '#ABEDB5' },
  { id: 'seafoam',         label: 'Seafoam',         hex: '#7EC8AE' },
  { id: 'cryo',            label: 'Cryo',            hex: '#57DBDB' },
  { id: 'frost',           label: 'Frost',           hex: '#ABBFED' },
  { id: 'dusk',            label: 'Dusk',            hex: '#868DCB' },
  { id: 'orchid',          label: 'Orchid',          hex: '#EBA2EB' },
  { id: 'magenta-dust',    label: 'Magenta Dust',    hex: '#DF68C7' },
  { id: 'dusty-rose',      label: 'Dusty Rose',      hex: '#C87E98' },
];

export const DEFAULT_GUILD_COLOR_ID = GUILD_COLOR_PRESETS[0].id;

/** Hex for a preset id, or null for an unknown/empty id. */
export function guildColorHex(presetId: string | null | undefined): string | null {
  if (!presetId) return null;
  return GUILD_COLOR_PRESETS.find(p => p.id === presetId)?.hex ?? null;
}

/** Accept only a `#RRGGBB` hex (message payloads carry `guildColor` as hex). */
export function safeGuildHex(value: unknown): string | null {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value : null;
}
