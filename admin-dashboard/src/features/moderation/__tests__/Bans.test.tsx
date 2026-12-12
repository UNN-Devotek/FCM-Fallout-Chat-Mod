import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../../../services/api';
import Bans from '../Bans';

const who = (name: string) => ({ id: name, username: name, discordId: null, discordDisplayName: name, discordUsername: name, discordAvatar: null, isBanned: true });
const ban = (id: string, change: Record<string, unknown> = {}) => ({
  id, reasonCategory: 'Spam', reasonText: `reason for ${id}`, bannedUntil: null, createdAt: '2026-12-01T00:00:00Z',
  reversedAt: null, reverseReason: null, user: who(`user-${id}`), bannedBy: who('moderator'), reversedBy: null, evidence: [], ...change,
});

async function renderBans() {
  vi.spyOn(api, 'get').mockResolvedValue([
    ban('active'),
    ban('expired', { bannedUntil: '2020-01-01T00:00:00Z' }),
    ban('reversed', { reversedAt: '2026-12-02T00:00:00Z' }),
  ]);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><Bans /></MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText('user-active');
}
const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;

afterEach(() => vi.restoreAllMocks());

it('keeps every cell a table cell so the row lines stay aligned', async () => {
  await renderBans();
  // A flex <td> draws its bottom border under its own content instead of the row.
  for (const cell of document.querySelectorAll('td')) expect(cell.style.display).toBe('');
});

it('offers EDIT only for a ban that still holds, and opens its form', async () => {
  await renderBans();
  expect(within(rowOf('user-expired')).queryByRole('button', { name: 'EDIT' })).toBeNull();
  expect(within(rowOf('user-reversed')).queryByRole('button', { name: 'EDIT' })).toBeNull();

  fireEvent.click(within(rowOf('user-active')).getByRole('button', { name: 'EDIT' }));

  expect(screen.getByText('Edit ban: user-active')).toBeInTheDocument();
  expect(screen.getByLabelText('REASON (audited)')).toHaveValue('reason for active');
});
