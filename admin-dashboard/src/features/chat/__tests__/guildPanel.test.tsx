// RTL coverage for the Guild tab panels (directory, create dialog, roster,
// settings) with the REST API mocked. Guild chat itself renders in ChatOverlay.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiGet = vi.fn();
const apiPost = vi.fn();
const apiPatch = vi.fn();
const apiDelete = vi.fn();
vi.mock('../../../services/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    post: (...args: unknown[]) => apiPost(...args),
    patch: (...args: unknown[]) => apiPatch(...args),
    delete: (...args: unknown[]) => apiDelete(...args),
  },
}));

import { GuildPanel, GuildMotdBanner, type GuildPanelProps } from '../guilds/GuildPanel';
import { GuildChip } from '../guilds/GuildChip';
import type { GuildDetail, GuildMe, GuildSummary } from '../guilds/guildTypes';

const ui = {
  primaryColor: '#C8A840', textColor: '#ffffff', dimText: '#999999', fontFamily: 'monospace',
  fontSize: 12, borderColor: '#333333', inputBg: '#000000', panelBg: '#111111',
};

const summary = (over: Partial<GuildSummary>): GuildSummary => ({
  id: 'g', name: 'Guild', tag: 'TAG', colorPresetId: 'cryo', color: '#57DBDB', description: null,
  emblemUrl: null, recruitment: 'open', memberCount: 3, maxMembers: 50, activeMembers7d: 1, ...over,
});
const detail = (over: Partial<GuildDetail> = {}): GuildDetail => ({
  ...summary({ id: 'g1', name: 'Raiders', tag: 'RAID' }), motd: 'Raid at 8',
  tagChangedAt: null, tagChangesLeft: 3, nextTagChangeAt: null, createdAt: '2026-11-01T00:00:00Z', ...over,
});
const noGuild: GuildMe = { guild: null, rank: null, pendingApplicationCount: 0, invites: [], applications: [] };

function renderPanel(over: Partial<GuildPanelProps>): { onChanged: ReturnType<typeof vi.fn> } {
  const onChanged = vi.fn();
  const props: GuildPanelProps = {
    view: 'directory', ui, isPublicMode: false, me: noGuild, userId: 'u-me',
    directory: [
      summary({ id: 'g-open', name: 'Open Crew', tag: 'OPEN', recruitment: 'open' }),
      summary({ id: 'g-apply', name: 'Apply Crew', tag: 'APP', recruitment: 'apply', description: 'We raid daily' }),
      summary({ id: 'g-inv', name: 'Invite Crew', tag: 'INV', recruitment: 'invite' }),
    ],
    directoryError: false, onRetryDirectory: vi.fn(), search: '', onSearchChange: vi.fn(),
    recruitmentFilter: 'all', onRecruitmentFilterChange: vi.fn(), onChanged, onOpenChat: vi.fn(),
    ...over,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><GuildPanel {...props} /></QueryClientProvider>);
  return { onChanged };
}

beforeEach(() => {
  apiGet.mockReset(); apiPost.mockReset(); apiPatch.mockReset(); apiDelete.mockReset();
  apiPost.mockResolvedValue({});
  apiPatch.mockResolvedValue({});
  apiDelete.mockResolvedValue(null);
});
afterEach(() => cleanup());

describe('GuildChip', () => {
  it('renders [TAG] in the guild color and nothing without a tag', () => {
    const { container, rerender } = render(<GuildChip tag="RAID" color="#8CDB57" />);
    const chip = container.querySelector('[data-fcm-guild-tag="true"]') as HTMLElement;
    expect(chip.textContent).toBe('[RAID]');
    expect(chip.style.color).toBe('rgb(140, 219, 87)');
    rerender(<GuildChip tag={null} color="#8CDB57" />);
    expect(container.querySelector('[data-fcm-guild-tag="true"]')).toBeNull();
  });
});

describe('GuildPanel directory', () => {
  it('lists guilds in server order with chips and per-recruitment actions', () => {
    renderPanel({});
    const rows = screen.getAllByTestId('guild-directory-row');
    expect(rows.map(r => within(r).getByText(/Crew/).textContent)).toEqual(['Open Crew', 'Apply Crew', 'Invite Crew']);
    expect(within(rows[0]).getByText('[OPEN]')).toBeTruthy();
    expect(within(rows[0]).getByRole('button', { name: 'JOIN' })).toBeTruthy();
    expect(within(rows[1]).getByRole('button', { name: 'APPLY' })).toBeTruthy();
    expect(within(rows[1]).getByText('We raid daily')).toBeTruthy();
    expect(within(rows[2]).getByText('INVITE ONLY')).toBeTruthy();
    expect(screen.getByRole('button', { name: '+ CREATE GUILD' })).toBeTruthy();
  });

  it('joins an open guild and opens guild chat', async () => {
    const onOpenChat = vi.fn();
    renderPanel({ onOpenChat });
    fireEvent.click(screen.getByRole('button', { name: 'JOIN' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/api/guilds/g-open/join', {}));
    await waitFor(() => expect(onOpenChat).toHaveBeenCalled());
  });

  it('applies with an optional message capped at 200 characters', async () => {
    renderPanel({});
    fireEvent.click(screen.getByRole('button', { name: 'APPLY' }));
    const box = screen.getByLabelText('Application message (optional)') as HTMLTextAreaElement;
    expect(box.maxLength).toBe(200);
    fireEvent.change(box, { target: { value: 'Level 300 raider' } });
    fireEvent.click(screen.getByRole('button', { name: 'SEND' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/api/guilds/g-apply/apply', { message: 'Level 300 raider' }));
  });

  it('shows pending invites and applications with accept / decline / withdraw', async () => {
    renderPanel({
      me: {
        ...noGuild,
        invites: [{ id: 'inv-1', guildId: 'g-inv', guildName: 'Invite Crew', guildTag: 'INV', guildColor: null, inviterName: 'Boss', createdAt: null }],
        applications: [{ id: 'app-1', guildId: 'g-apply', guildName: 'Apply Crew', guildTag: 'APP', message: null, createdAt: null }],
      },
    });
    const pending = screen.getByTestId('guild-pending');
    fireEvent.click(within(pending).getByRole('button', { name: 'ACCEPT' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/api/guilds/invites/inv-1/accept', {}));
    fireEvent.click(within(pending).getByRole('button', { name: 'DECLINE' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/api/guilds/invites/inv-1/decline', {}));
    fireEvent.click(within(pending).getByRole('button', { name: 'WITHDRAW' }));
    await waitFor(() => expect(apiDelete).toHaveBeenCalledWith('/api/guilds/applications/app-1'));
  });

  it('public mode is read-only: no join/apply, no create, no pending data', () => {
    renderPanel({ isPublicMode: true, me: null, userId: null });
    expect(screen.getAllByTestId('guild-directory-row')).toHaveLength(3);
    expect(screen.queryByRole('button', { name: 'JOIN' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'APPLY' })).toBeNull();
    expect(screen.queryByRole('button', { name: '+ CREATE GUILD' })).toBeNull();
    expect(screen.queryByTestId('guild-pending')).toBeNull();
    expect(screen.queryByTestId('guild-roster')).toBeNull();
  });
});

describe('GuildPanel create dialog', () => {
  it('uppercases the tag live, validates it and shows server rejection reasons', async () => {
    const onModalOpenChange = vi.fn();
    renderPanel({ onModalOpenChange });
    fireEvent.click(screen.getByRole('button', { name: '+ CREATE GUILD' }));
    expect(onModalOpenChange).toHaveBeenLastCalledWith(true);
    const dialog = screen.getByRole('dialog', { name: 'CREATE GUILD' });
    fireEvent.change(within(dialog).getByLabelText('NAME'), { target: { value: 'Night Raiders' } });
    const tag = within(dialog).getByLabelText('TAG') as HTMLInputElement;
    fireEvent.change(tag, { target: { value: 'r' } });
    expect(tag.value).toBe('R');
    expect(within(dialog).getByText(/at least 2/)).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'CREATE' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(tag, { target: { value: 'raid-76!' } });
    expect(tag.value).toBe('RAID7');
    apiPost.mockRejectedValueOnce(Object.assign(new Error('Conflict'), { status: 409, data: { code: 'tag_taken', detail: 'taken' } }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'CREATE' }));
    await waitFor(() => expect(within(dialog).getByText('Another guild already uses that tag.')).toBeTruthy());
    // The backend reads the preset id from `color` (guildService.createGuild).
    expect(apiPost).toHaveBeenCalledWith('/api/guilds', expect.objectContaining({ name: 'Night Raiders', tag: 'RAID7', color: 'rose-quartz', recruitment: 'open' }));
    expect(apiPost.mock.calls[0][1]).not.toHaveProperty('colorPresetId');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(onModalOpenChange).toHaveBeenLastCalledWith(false));
  });
});

describe('GuildPanel roster', () => {
  // Backend listMembers shape: displayName (not username), plus avatar/activity fields.
  const row = (userId: string, displayName: string, rank: string, online: boolean) => ({
    userId, displayName, rank, online, avatarUrl: null, joinedAt: '2026-11-01T00:00:00Z', lastActiveAt: null, blocked: false,
  });
  const members = {
    members: [
      row('u-gm', 'Boss', 'master', true),
      row('u-me', 'Me', 'officer', true),
      row('u-off', 'Other Officer', 'officer', false),
      row('u-mem', 'Rookie', 'member', false),
    ],
  };

  it('shows ranks and online flags; Officers review applications and kick Members only', async () => {
    apiGet.mockImplementation((path: string) => Promise.resolve(
      path.endsWith('/members') ? members
      : path.endsWith('/applications') ? { applications: [{ id: 'a1', applicantId: 'u-x', applicantName: 'Newbie', message: 'hi' }] }
      : {},
    ));
    renderPanel({ view: 'roster', me: { ...noGuild, guild: detail(), rank: 'officer' } });
    await waitFor(() => expect(screen.getAllByTestId('guild-roster-row')).toHaveLength(4));
    const rows = screen.getAllByTestId('guild-roster-row');
    expect(within(rows[0]).getByText('Guild Master')).toBeTruthy();
    expect(within(rows[0]).getByLabelText('online')).toBeTruthy();
    expect(within(rows[3]).getByLabelText('offline')).toBeTruthy();
    expect(within(rows[0]).queryByRole('button', { name: 'KICK' })).toBeNull();
    expect(within(rows[2]).queryByRole('button', { name: 'KICK' })).toBeNull();
    expect(within(rows[3]).getByRole('button', { name: 'KICK' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'PROMOTE' })).toBeNull();

    const review = await screen.findByTestId('guild-review-applications');
    fireEvent.click(within(review).getByRole('button', { name: 'APPROVE' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/api/guilds/g1/applications/a1/approve', {}));

    fireEvent.click(within(rows[3]).getByRole('button', { name: 'KICK' }));
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/api/guilds/g1/kick', { userId: 'u-mem' }));
  });

  it('searches invitees through the guild invite-search endpoint and flags players already in a guild', async () => {
    apiGet.mockImplementation((path: string) => Promise.resolve(
      path.endsWith('/members') ? members
      : path.includes('/invite-search') ? { users: [
        { userId: 'u-free', displayName: 'Free Agent', avatarUrl: null, inGuild: false },
        { userId: 'u-taken', displayName: 'Taken Player', avatarUrl: null, inGuild: true },
      ] }
      : { applications: [] },
    ));
    renderPanel({ view: 'roster', me: { ...noGuild, guild: detail(), rank: 'officer' } });
    fireEvent.change(screen.getByLabelText('Invite a player'), { target: { value: 'pla' } });
    const rows = await screen.findAllByTestId('guild-invite-candidate', {}, { timeout: 2000 });
    expect(apiGet).toHaveBeenCalledWith('/api/guilds/g1/invite-search?q=pla');
    expect(apiGet.mock.calls.some(([path]) => String(path).includes('/api/block/search'))).toBe(false);
    expect(rows).toHaveLength(2);
    expect(within(rows[1]).getByText('IN A GUILD')).toBeTruthy();
    expect(within(rows[1]).queryByRole('button', { name: 'INVITE' })).toBeNull();
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'INVITE' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/api/guilds/g1/invite', { userId: 'u-free' }));
    expect(await screen.findByText('Invite sent to Free Agent.')).toBeTruthy();
  });

  it('gives the Guild Master promote / demote / transfer', async () => {
    apiGet.mockImplementation((path: string) => Promise.resolve(path.endsWith('/members') ? members : { applications: [] }));
    renderPanel({ view: 'roster', userId: 'u-gm', me: { ...noGuild, guild: detail(), rank: 'master' } });
    await waitFor(() => expect(screen.getAllByTestId('guild-roster-row')).toHaveLength(4));
    const rows = screen.getAllByTestId('guild-roster-row');
    expect(within(rows[3]).getByRole('button', { name: 'PROMOTE' })).toBeTruthy();
    expect(within(rows[1]).getByRole('button', { name: 'DEMOTE' })).toBeTruthy();
    fireEvent.click(within(rows[3]).getByRole('button', { name: 'PROMOTE' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/api/guilds/g1/promote', { userId: 'u-mem' }));
    fireEvent.click(within(rows[1]).getByRole('button', { name: 'MAKE GM' }));
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/api/guilds/g1/transfer', { userId: 'u-me' }));
  });
});

describe('GuildPanel settings', () => {
  it('lets the Guild Master edit settings and disband, but not leave', async () => {
    renderPanel({ view: 'settings', userId: 'u-gm', me: { ...noGuild, guild: detail({ maxMembers: 20 }), rank: 'master' } });
    expect(screen.getByTestId('guild-master-settings')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'LEAVE GUILD' })).toBeNull();
    expect(screen.getByRole('button', { name: 'DISBAND GUILD' })).toBeTruthy();
    const cap = screen.getByLabelText(/MEMBER CAP/) as HTMLInputElement;
    expect(cap.max).toBe('50');
    fireEvent.change(cap, { target: { value: '80' } });
    fireEvent.click(screen.getByRole('button', { name: 'SAVE SETTINGS' }));
    // Only changed fields are sent, and the cap is clamped to 50.
    await waitFor(() => expect(apiPatch).toHaveBeenCalledWith('/api/guilds/g1', { maxMembers: 50 }));
  });

  it('sends a color change as the preset id in `color`', async () => {
    renderPanel({ view: 'settings', userId: 'u-gm', me: { ...noGuild, guild: detail(), rank: 'master' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Mutagen' }));
    fireEvent.click(screen.getByRole('button', { name: 'SAVE SETTINGS' }));
    await waitFor(() => expect(apiPatch).toHaveBeenCalledWith('/api/guilds/g1', { color: 'mutagen' }));
  });

  it('keeps the tag editable while changes remain and shows how many are left', () => {
    renderPanel({ view: 'settings', userId: 'u-gm', me: { ...noGuild, guild: detail({ tagChangesLeft: 2 }), rank: 'master' } });
    expect((screen.getByLabelText('TAG') as HTMLInputElement).disabled).toBe(false);
    expect(screen.getByText(/2 of 3 tag changes left/)).toBeTruthy();
  });

  it('locks the tag after 3 changes until the oldest leaves the 30-day window', () => {
    const next = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
    renderPanel({ view: 'settings', userId: 'u-gm', me: { ...noGuild, guild: detail({ tagChangesLeft: 0, nextTagChangeAt: next, tagChangedAt: new Date().toISOString() }), rank: 'master' } });
    expect((screen.getByLabelText('TAG') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/at most 3 times every 30 days/)).toBeTruthy();
  });

  it('lets Officers edit only the message of the day, and leave', async () => {
    renderPanel({ view: 'settings', me: { ...noGuild, guild: detail(), rank: 'officer' } });
    expect(screen.queryByTestId('guild-master-settings')).toBeNull();
    fireEvent.change(screen.getByLabelText('MESSAGE OF THE DAY'), { target: { value: '  New motd ' } });
    fireEvent.click(screen.getByRole('button', { name: 'SAVE MOTD' }));
    await waitFor(() => expect(apiPatch).toHaveBeenCalledWith('/api/guilds/g1', { motd: 'New motd' }));
    fireEvent.click(screen.getByRole('button', { name: 'LEAVE GUILD' }));
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/api/guilds/g1/leave', {}));
  });

  it('lets Officers claim leadership (the server enforces the 60-day rule)', async () => {
    renderPanel({ view: 'settings', me: { ...noGuild, guild: detail(), rank: 'officer' } });
    fireEvent.click(screen.getByRole('button', { name: 'CLAIM LEADERSHIP' }));
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/api/guilds/g1/claim', {}));
  });

  it('gives Members no motd or settings controls', () => {
    renderPanel({ view: 'settings', me: { ...noGuild, guild: detail(), rank: 'member' } });
    expect(screen.queryByLabelText('MESSAGE OF THE DAY')).toBeNull();
    expect(screen.queryByTestId('guild-master-settings')).toBeNull();
    expect(screen.getByRole('button', { name: 'LEAVE GUILD' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'CLAIM LEADERSHIP' })).toBeNull();
  });
});

describe('GuildMotdBanner', () => {
  it('renders the motd and nothing when empty', () => {
    const { container, rerender } = render(<GuildMotdBanner guild={{ motd: 'Raid at 8', color: '#57DBDB' }} ui={ui} />);
    expect(screen.getByTestId('guild-motd').textContent).toContain('Raid at 8');
    rerender(<GuildMotdBanner guild={{ motd: null, color: null }} ui={ui} />);
    expect(container.querySelector('[data-testid="guild-motd"]')).toBeNull();
  });
});
