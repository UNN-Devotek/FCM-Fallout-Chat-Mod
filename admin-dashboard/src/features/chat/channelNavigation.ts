/**
 * One stop in the channel:next / channel:prev keybind cycle: a Fallout 76
 * sub-channel, or the caller's guild chat (at most one; guilds are one per user).
 */
export type NavigationSlot = { kind: 'sub'; id: string; parentId: string } | { kind: 'guild'; id: string };

export function nextConversation(
  slots: NavigationSlot[], current: { mainId: string; subId: string; guildChatOpen: boolean },
  guildMainId: string, direction: 1 | -1,
): NavigationSlot | null {
  if (!slots.length) return null;
  const index = slots.findIndex(slot => current.mainId === guildMainId
    ? slot.kind === 'guild' && current.guildChatOpen
    : slot.kind === 'sub' && slot.id === current.subId);
  if (index < 0) return slots[direction === 1 ? 0 : slots.length - 1];
  return slots[(index + direction + slots.length) % slots.length];
}
