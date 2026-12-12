import { safeGuildHex } from './guildColors';

/**
 * `[TAG]` guild chip. Always rendered BEFORE the supporter `[tag]`, the star and
 * the name (docs/product/guilds.md "Names and tags on messages"). Renders nothing
 * for an empty tag so callers can pass message fields straight through.
 */
export function GuildChip({ tag, color, fallbackColor }: {
  tag: string | null | undefined;
  color?: string | null;
  fallbackColor?: string;
}) {
  const text = typeof tag === 'string' ? tag.trim() : '';
  if (!text) return null;
  return (
    <span className="fcm-guild-tag" data-fcm-guild-tag="true" title={`Guild ${text}`}
      style={{ color: safeGuildHex(color) ?? fallbackColor }}>
      [{text}]
    </span>
  );
}
