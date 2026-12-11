import { describe, expect, it } from 'vitest';
import { navigationSlots, nextConversation } from '../channelNavigation';

const TABS = { guildMainId: '__guild__', pmMainId: '__pm__' };
const subs = [{ id: 'general', parentId: 'fo76' }, { id: 'events', parentId: 'fo76' }];
const on = (mainId: string, subId = '', guildView: 'chat' | 'roster' | 'settings' | 'directory' = 'chat') => ({ mainId, subId, guildView });

describe('conversation cycling', () => {
  it('walks Fallout 76 channels, every Guild view, then PM, and wraps both ways (same order as the HUD)', () => {
    const slots = navigationSlots(subs, { hasGuild: true, isPublicMode: false });
    expect(slots.map(slot => (slot.kind === 'sub' ? slot.id : slot.kind === 'guild' ? `guild:${slot.view}` : 'pm')))
      .toEqual(['general', 'events', 'guild:chat', 'guild:roster', 'guild:settings', 'guild:directory', 'pm']);
    expect(nextConversation(slots, on('fo76', 'events'), TABS, 1)).toEqual({ kind: 'guild', view: 'chat' });
    expect(nextConversation(slots, on('__guild__', '', 'roster'), TABS, 1)).toEqual({ kind: 'guild', view: 'settings' });
    expect(nextConversation(slots, on('__guild__', '', 'directory'), TABS, 1)).toEqual({ kind: 'pm' });
    expect(nextConversation(slots, on('__pm__'), TABS, 1)).toEqual(slots[0]);
    expect(nextConversation(slots, on('fo76', 'general'), TABS, -1)).toEqual({ kind: 'pm' });
    expect(nextConversation(slots, on('__guild__', '', 'chat'), TABS, -1)).toEqual(slots[1]);
  });

  it('offers only the directory without a guild and drops PM on the public site', () => {
    const noGuild = navigationSlots(subs, { hasGuild: false, isPublicMode: false });
    expect(nextConversation(noGuild, on('fo76', 'events'), TABS, 1)).toEqual({ kind: 'guild', view: 'directory' });
    expect(nextConversation(noGuild, on('__guild__', '', 'directory'), TABS, 1)).toEqual({ kind: 'pm' });
    const publicSlots = navigationSlots(subs, { hasGuild: true, isPublicMode: true });
    expect(publicSlots.some(slot => slot.kind === 'pm')).toBe(false);
    expect(publicSlots.filter(slot => slot.kind === 'guild')).toEqual([{ kind: 'guild', view: 'directory' }]);
  });

  it('starts from an end when the current selection is not in the cycle, and handles an empty list', () => {
    const slots = navigationSlots(subs, { hasGuild: true, isPublicMode: false });
    expect(nextConversation(slots, on('fo76', 'hidden-channel'), TABS, 1)).toEqual(slots[0]);
    expect(nextConversation(slots, on('fo76', 'hidden-channel'), TABS, -1)).toEqual({ kind: 'pm' });
    expect(nextConversation([], on('fo76', 'general'), TABS, 1)).toBeNull();
  });
});
