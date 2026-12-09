import { guildSubTabs, type GuildTabView } from './guilds/guildHelpers';

/**
 * One stop in the channel:next / channel:prev keybind cycle. The order matches the
 * in-game HUD's Page Up / Page Down: the Fallout 76 sub-channels, then each Guild view
 * (chat, roster, settings, directory; only the directory without a guild), then PM.
 */
export type NavigationSlot =
  | { kind: 'sub'; id: string; parentId: string }
  | { kind: 'guild'; view: GuildTabView }
  | { kind: 'pm' };

export interface NavigationPosition {
  mainId: string;
  subId: string;
  /** The Guild tab's visible view; only read while the Guild tab is active. */
  guildView: GuildTabView;
}

export interface NavigationTabs {
  guildMainId: string;
  pmMainId: string;
}

/** The full cycle for the current viewer. */
export function navigationSlots(
  subs: Array<{ id: string; parentId?: string | null }>,
  opts: { hasGuild: boolean; isPublicMode: boolean },
): NavigationSlot[] {
  return [
    ...subs.map(sub => ({ kind: 'sub' as const, id: sub.id, parentId: sub.parentId ?? '' })),
    ...guildSubTabs(opts).map(view => ({ kind: 'guild' as const, view })),
    ...(opts.isPublicMode ? [] : [{ kind: 'pm' as const }]),
  ];
}

export function nextConversation(
  slots: NavigationSlot[], current: NavigationPosition, tabs: NavigationTabs, direction: 1 | -1,
): NavigationSlot | null {
  if (!slots.length) return null;
  const index = slots.findIndex(slot => {
    if (current.mainId === tabs.guildMainId) return slot.kind === 'guild' && slot.view === current.guildView;
    if (current.mainId === tabs.pmMainId) return slot.kind === 'pm';
    return slot.kind === 'sub' && slot.id === current.subId;
  });
  if (index < 0) return slots[direction === 1 ? 0 : slots.length - 1];
  return slots[(index + direction + slots.length) % slots.length];
}
