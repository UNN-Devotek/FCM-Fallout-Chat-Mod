// The profile header renders the [GUILD] chip from the `guildTag` / `guildColor`
// fields GET /api/users/:id/profile adds for a user in a tagged guild.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiGet = vi.fn();
vi.mock('../../../services/api', () => ({ api: { get: (...args: unknown[]) => apiGet(...args) } }));
vi.mock('../CosmeticsPanel', () => ({ default: () => null }));
vi.mock('../ApiTokensPanel', () => ({ default: () => null }));
vi.mock('../ConnectedAccountsPanel', () => ({ default: () => null }));
vi.mock('../ChatNamePanel', () => ({ default: () => null }));

import Profile from '../Profile';

const baseProfile = {
  id: 'u-1', username: 'vault_dweller', chatName: null, createdAt: '2026-01-01T00:00:00.000Z',
  discordId: null, discordUsername: null, discordDisplayName: null, discordAvatar: null,
  isBanned: false, isMuted: false, muteExpiresAt: null, role: 'user',
};

function renderProfile(profile: Record<string, unknown>) {
  apiGet.mockImplementation((path: string) => Promise.resolve(path === '/api/users/u-1/profile' ? profile : []));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/profile/u-1']}>
        <Routes>
          <Route element={<Outlet context={{ user: { id: 'u-viewer', username: 'Viewer', role: 'user' } }} />}>
            <Route path="/profile/:userId" element={<Profile />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => { cleanup(); apiGet.mockReset(); });

describe('Profile guild chip', () => {
  it('renders [TAG] in the guild color before the name', async () => {
    const { container } = renderProfile({ ...baseProfile, guildTag: 'RAID', guildColor: '#8CDB57' });
    const heading = await screen.findByRole('heading', { level: 2 });
    const chip = container.querySelector('[data-fcm-guild-tag="true"]') as HTMLElement;
    expect(chip.textContent).toBe('[RAID]');
    expect(chip.style.color).toBe('rgb(140, 219, 87)');
    expect(heading.textContent).toBe('[RAID] vault_dweller');
  });

  it('renders no chip without a guild tag', async () => {
    const { container } = renderProfile(baseProfile);
    const heading = await screen.findByRole('heading', { level: 2 });
    expect(heading.textContent).toBe('vault_dweller');
    expect(container.querySelector('[data-fcm-guild-tag="true"]')).toBeNull();
  });
});
