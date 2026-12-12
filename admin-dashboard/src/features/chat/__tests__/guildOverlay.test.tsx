// ChatOverlay-level guild behaviour: the Guild tab, /c routing to guild:send,
// guild messages in the General feed, [GUILD] chips and identity re-renders.
// REST and the WebSocket are faked; no network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiGet = vi.fn();
const apiPost = vi.fn();
const apiDelete = vi.fn();
vi.mock('../../../services/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    post: (...args: unknown[]) => apiPost(...args),
    patch: vi.fn(() => Promise.resolve({})),
    delete: (...args: unknown[]) => apiDelete(...args),
  },
}));
vi.mock('../EmojiPicker', () => ({ default: () => null, extractEmojiTokens: () => [] }));
vi.mock('../GifPicker', () => ({ default: () => null }));
vi.mock('../components/ChatEmbedCard', () => ({ ChatEmbedCard: () => null }));

import ChatOverlay from '../ChatOverlay';

type Frame = { type: string; payload?: Record<string, unknown> };
const sockets: FakeSocket[] = [];
class FakeSocket {
  static OPEN = 1;
  static CLOSED = 3;
  readyState = FakeSocket.OPEN;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: Frame[] = [];
  constructor() { sockets.push(this); setTimeout(() => this.onopen?.(), 0); }
  send(raw: string) { this.sent.push(JSON.parse(raw) as Frame); }
  close() { this.readyState = FakeSocket.CLOSED; this.onclose?.(); }
  addEventListener() {}
  removeEventListener() {}
}
const lastSocket = () => sockets[sockets.length - 1];
const emit = (frame: Frame) => lastSocket().onmessage?.({ data: JSON.stringify(frame) });

// Backend serializeGuild shape: `color` is the preset id, `colorHex` its hex.
const myGuild = {
  id: 'g-1', name: 'Night Raiders', tag: 'RAID', color: 'mutagen', colorHex: '#8CDB57', description: null, emblemUrl: null,
  recruitment: 'open', memberCount: 4, maxMembers: 50, activeMembers7d: 1, messages7d: 3, activityScore: 28,
  tagChangedAt: null, tagChangesLeft: 3, nextTagChangeAt: null, createdAt: '2026-11-01T00:00:00.000Z', motd: 'Raid at 8',
};
let guildMe: unknown;

function renderOverlay(user: Record<string, unknown>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Routes>
          <Route element={<Outlet context={{ user }} />}>
            <Route path="/" element={<ChatOverlay />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const chatMessage = (over: Record<string, unknown>): Frame => ({
  type: 'chat:message',
  payload: { id: 'm', content: 'x', username: 'Someone', userId: 'u-x', channelId: 'general', source: 'game', createdAt: '2026-12-02T10:00:00.000Z', ...over },
});

describe('ChatOverlay guild integration', () => {
  const realFetch = globalThis.fetch;
  const realWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    sockets.length = 0;
    guildMe = { guild: myGuild, rank: 'officer', joinedAt: '2026-11-01T00:00:00.000Z', pendingApplicationCount: 0, invites: [], applications: [] };
    if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
    else vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    apiGet.mockImplementation((path: string) => {
      if (path === '/api/channels') {
        return Promise.resolve([{ id: 'main-1', name: 'Fallout 76', color: '#C8A840', parentId: null, children: [
          { id: 'general', name: 'General', color: '#C8A840', parentId: 'main-1' },
        ] }]);
      }
      if (path === '/api/block') return Promise.resolve({ blocked: [] });
      if (path === '/api/guilds/me') {
        return guildMe === 404
          ? Promise.reject(Object.assign(new Error('Not found'), { status: 404 }))
          : Promise.resolve(guildMe);
      }
      if (path.startsWith('/api/guilds')) return Promise.resolve({ guilds: [myGuild], nextCursor: null });
      if (path.startsWith('/api/presence/same-server')) return Promise.resolve({ serverEndpoint: null, users: [], totalChatMod: 0, allPlayers: null });
      return Promise.resolve([]);
    });
    apiPost.mockResolvedValue({});
    apiDelete.mockResolvedValue({});
    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.includes('/auth/ws-ticket') ? { data: { ticket: 't' } } : { data: [] };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as unknown as Response);
    }) as unknown as typeof fetch;
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    globalThis.fetch = realFetch;
    globalThis.WebSocket = realWebSocket;
  });

  it('replaces the Party tab with a Guild tab and hides it only when /api/guilds is 404', async () => {
    const { container, unmount } = renderOverlay({ id: 'u-me', username: 'Me', role: 'user' });
    await waitFor(() => expect(container.querySelector('[data-fcm-main-tab="guild"]')).not.toBeNull());
    expect(container.querySelector('[data-fcm-main-tab="guild"]')?.textContent).toContain('GUILD');
    expect(screen.queryByText(/^PARTY$/)).toBeNull();
    unmount();
    guildMe = 404;
    const second = renderOverlay({ id: 'u-me', username: 'Me', role: 'user' });
    await screen.findByText('Fallout 76');
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/api/guilds/me'));
    await waitFor(() => expect(second.container.querySelector('[data-fcm-main-tab="guild"]')).toBeNull());
  });

  it('routes /c <message> to guild:send and never to a channel', async () => {
    renderOverlay({ id: 'u-me', username: 'Me', role: 'user' });
    await screen.findByText('Fallout 76');
    await waitFor(() => expect(lastSocket()).toBeTruthy());
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/api/guilds/me'));
    const composer = await screen.findByPlaceholderText('Type a message...');
    await waitFor(() => {
      fireEvent.change(composer, { target: { value: '/c meet at the vault' } });
      fireEvent.keyDown(composer, { key: 'Enter', code: 'Enter' });
      expect(lastSocket().sent.some(f => f.type === 'guild:send' && f.payload?.content === 'meet at the vault')).toBe(true);
    });
    expect(lastSocket().sent.some(f => f.type === 'chat:send' && String(f.payload?.content ?? '').includes('meet at the vault'))).toBe(false);
  });

  it('sends a .guild command as /guild so the server runs it instead of posting it', async () => {
    renderOverlay({ id: 'u-me', username: 'Me', role: 'user' });
    await screen.findByText('Fallout 76');
    await waitFor(() => expect(lastSocket()).toBeTruthy());
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/api/guilds/me'));
    const composer = await screen.findByPlaceholderText('Type a message...');
    await waitFor(() => {
      fireEvent.change(composer, { target: { value: '.guild join VT' } });
      fireEvent.keyDown(composer, { key: 'Enter', code: 'Enter' });
      expect(lastSocket().sent.some(f => f.type === 'chat:send' && f.payload?.content === '/guild join VT')).toBe(true);
    });
    expect(lastSocket().sent.some(f => String(f.payload?.content ?? '').startsWith('.guild'))).toBe(false);
  });

  it('shows own-guild messages in the General feed with the [GUILD] chip, and re-renders it on identity updates', async () => {
    const { container } = renderOverlay({ id: 'u-me', username: 'Me', role: 'user' });
    await screen.findByText('Fallout 76');
    await waitFor(() => expect(lastSocket()).toBeTruthy());
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/api/guilds/me'));
    await act(async () => {
      emit(chatMessage({ id: 'g-msg', content: 'guild hello', userId: 'u-ally', username: 'Ally', channelId: 'g-1', source: 'guild', guildTag: 'RAID', guildColor: '#8CDB57' }));
      emit(chatMessage({ id: 'foreign', content: 'foreign guild hello', channelId: 'g-other', source: 'guild', guildTag: 'ZZZ', guildColor: '#57DBDB' }));
      emit(chatMessage({ id: 'gen', content: 'general hello', userId: 'u-ally', username: 'Ally', guildTag: 'RAID', guildColor: '#8CDB57' }));
    });
    await screen.findByText('guild hello');
    expect(screen.queryByText('foreign guild hello')).toBeNull();
    const chips = () => [...container.querySelectorAll('[data-fcm-guild-tag="true"]')].map(el => el.textContent);
    await waitFor(() => expect(chips().filter(t => t === '[RAID]').length).toBeGreaterThanOrEqual(2));
    await act(async () => {
      emit({ type: 'user:identity_updated', payload: { userId: 'u-ally', guildTag: 'NEW', guildColor: '#57DBDB' } });
    });
    await waitFor(() => expect(chips()).not.toContain('[RAID]'));
    expect(chips().filter(t => t === '[NEW]').length).toBeGreaterThanOrEqual(2);
    await act(async () => {
      emit({ type: 'user:identity_updated', payload: { userId: 'u-ally', guildTag: null } });
    });
    await waitFor(() => expect(chips()).not.toContain('[NEW]'));
  });

  it('lets moderators observe foreign guild chat in General', async () => {
    renderOverlay({ id: 'u-mod', username: 'Mod', role: 'moderator' });
    await screen.findByText('Fallout 76');
    await waitFor(() => expect(lastSocket()).toBeTruthy());
    await act(async () => {
      emit(chatMessage({ id: 'foreign', content: 'foreign guild hello', channelId: 'g-other', source: 'guild' }));
    });
    expect(await screen.findByText('foreign guild hello')).toBeTruthy();
  });

  it('shows a live guild:invite (backend inviteId / guildColorHex) and accepts it by inviteId', async () => {
    renderOverlay({ id: 'u-me', username: 'Me', role: 'user' });
    await screen.findByText('Fallout 76');
    await waitFor(() => expect(lastSocket()).toBeTruthy());
    await act(async () => {
      emit({ type: 'guild:invite', payload: {
        inviteId: 'inv-9', guildId: 'g-2', guildName: 'Dawn Crew', guildTag: 'DAWN', guildColorHex: '#57DBDB',
        inviterName: 'Boss', createdAt: '2026-12-02T10:00:00.000Z',
      } });
    });
    const toast = await screen.findByTestId('guild-invite-toast');
    const chip = toast.querySelector('[data-fcm-guild-tag="true"]') as HTMLElement;
    expect(chip.textContent).toBe('[DAWN]');
    expect(chip.style.color).toBe('rgb(87, 219, 219)');
    fireEvent.click(within(toast).getByRole('button', { name: 'ACCEPT' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/api/guilds/invites/inv-9/accept'));
  });

  it('badges the Roster sub-tab with pending applications for Officers', async () => {
    guildMe = { guild: myGuild, rank: 'officer', joinedAt: null, pendingApplicationCount: 3, invites: [], applications: [] };
    const { container } = renderOverlay({ id: 'u-me', username: 'Me', role: 'user' });
    await screen.findByText('Fallout 76');
    await waitFor(() => expect(container.querySelector('[data-fcm-main-tab="guild"]')).not.toBeNull());
    fireEvent.click(container.querySelector('[data-fcm-main-tab="guild"]') as HTMLElement);
    const roster = await waitFor(() => {
      const el = container.querySelector('[data-fcm-guild-subtab="roster"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(roster.textContent).toContain('3');
  });

  it('opens guild chat with the motd and requests guild history', async () => {
    const { container } = renderOverlay({ id: 'u-me', username: 'Me', role: 'user' });
    await screen.findByText('Fallout 76');
    await waitFor(() => expect(container.querySelector('[data-fcm-main-tab="guild"]')).not.toBeNull());
    await waitFor(() => expect(lastSocket()).toBeTruthy());
    fireEvent.click(container.querySelector('[data-fcm-main-tab="guild"]') as HTMLElement);
    expect((await screen.findByTestId('guild-motd')).textContent).toContain('Raid at 8');
    await waitFor(() => expect(lastSocket().sent.some(f => f.type === 'guild:history')).toBe(true));
  });
});
