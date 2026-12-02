import { describe, expect, it } from 'vitest';
import { nextConversation, type NavigationSlot } from '../channelNavigation';

const slots: NavigationSlot[] = [
  { kind: 'sub', id: 'general', parentId: 'fo76' },
  { kind: 'sub', id: 'events', parentId: 'fo76' },
  { kind: 'guild', id: 'guild-one' },
];
describe('conversation cycling', () => {
  it('crosses channel/guild boundaries and wraps in both directions', () => {
    expect(nextConversation(slots, { mainId: 'fo76', subId: 'events', guildChatOpen: false }, 'guilds', 1)).toBe(slots[2]);
    expect(nextConversation(slots, { mainId: 'guilds', subId: 'events', guildChatOpen: true }, 'guilds', 1)).toBe(slots[0]);
    expect(nextConversation(slots, { mainId: 'fo76', subId: 'general', guildChatOpen: false }, 'guilds', -1)).toBe(slots[2]);
  });
  it('treats the guild directory/roster as "no selection" and handles an empty list', () => {
    const onDirectory = { mainId: 'guilds', subId: '', guildChatOpen: false };
    expect(nextConversation(slots, onDirectory, 'guilds', 1)).toBe(slots[0]);
    expect(nextConversation(slots, onDirectory, 'guilds', -1)).toBe(slots[2]);
    expect(nextConversation([], onDirectory, 'guilds', 1)).toBeNull();
  });
  it('skips the guild slot entirely for users without a guild', () => {
    const subsOnly = slots.slice(0, 2);
    expect(nextConversation(subsOnly, { mainId: 'fo76', subId: 'events', guildChatOpen: false }, 'guilds', 1)).toBe(subsOnly[0]);
  });
});
