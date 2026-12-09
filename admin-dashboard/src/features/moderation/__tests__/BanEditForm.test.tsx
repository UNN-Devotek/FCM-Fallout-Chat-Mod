import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../../services/api';
import BanEditForm, { banEditBody, isBanEditable, type BanEditDraft, type EditableBan } from '../BanEditForm';

const NOW = Date.parse('2026-12-08T00:00:00Z');
const ban: EditableBan = { id: 'ban-1', reasonCategory: 'Spam', reasonText: 'flooding chat', bannedUntil: '2026-12-15T00:00:00.000Z' };
const draft = (change: Partial<BanEditDraft> = {}): BanEditDraft => ({ category: 'Spam', reasonText: 'flooding chat', length: 'keep', days: '7', ...change });

afterEach(() => vi.restoreAllMocks());

describe('banEditBody', () => {
  it('sends only what changed, and nothing when nothing did', () => {
    expect(banEditBody(ban, draft(), NOW)).toBeNull();
    expect(banEditBody(ban, draft({ category: 'Harassment' }), NOW)).toEqual({ category: 'Harassment' });
    expect(banEditBody(ban, draft({ reasonText: '  targeted abuse ' }), NOW)).toEqual({ reasonText: 'targeted abuse' });
  });

  it('counts a new length from now and sends null for permanent', () => {
    expect(banEditBody(ban, draft({ length: 'days', days: '30' }), NOW)).toEqual({ bannedUntil: '2027-01-07T00:00:00.000Z' });
    expect(banEditBody(ban, draft({ length: 'permanent' }), NOW)).toEqual({ bannedUntil: null });
    expect(banEditBody({ ...ban, bannedUntil: null }, draft({ length: 'permanent' }), NOW)).toBeNull();
  });

  it('refuses a blank reason and a length outside 1 to 3650 whole days', () => {
    expect(banEditBody(ban, draft({ reasonText: '   ', category: 'Harassment' }), NOW)).toBeNull();
    for (const days of ['', '0', '1.5', '3651', 'soon']) expect(banEditBody(ban, draft({ length: 'days', days }), NOW)).toBeNull();
  });
});

describe('isBanEditable', () => {
  it('is true only while the ban still holds', () => {
    expect(isBanEditable({ reversedAt: null, bannedUntil: null }, NOW)).toBe(true);
    expect(isBanEditable({ reversedAt: null, bannedUntil: '2026-12-15T00:00:00Z' }, NOW)).toBe(true);
    expect(isBanEditable({ reversedAt: null, bannedUntil: '2026-12-01T00:00:00Z' }, NOW)).toBe(false);
    expect(isBanEditable({ reversedAt: '2026-12-02T00:00:00Z', bannedUntil: null }, NOW)).toBe(false);
  });
});

describe('BanEditForm', () => {
  it('saves a permanent length and shows the warning the server returned', async () => {
    const outcome = { bannedUntil: null, effectiveUntil: null, warnings: ['Discord bot not connected — no Discord propagation'] };
    const patch = vi.spyOn(api, 'patch').mockResolvedValue(outcome);
    const onSaved = vi.fn();
    render(<BanEditForm ban={ban} onSaved={onSaved} />);

    const save = screen.getByRole('button', { name: 'SAVE CHANGES' });
    // The form opens on the ban as stored, with nothing to save yet.
    expect(screen.getByLabelText('CATEGORY')).toHaveValue('Spam');
    expect(screen.getByLabelText('REASON (audited)')).toHaveValue('flooding chat');
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('LENGTH'), { target: { value: 'permanent' } });
    fireEvent.click(save);

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(outcome));
    expect(patch).toHaveBeenCalledWith('/api/moderation/bans/ban-1', { bannedUntil: null });
    expect(screen.getByRole('status')).toHaveTextContent('Discord bot not connected');
  });

  it('shows the refusal and leaves the draft in place when the save fails', async () => {
    vi.spyOn(api, 'patch').mockRejectedValue(new Error('Ban already reversed'));
    const onSaved = vi.fn();
    render(<BanEditForm ban={ban} onSaved={onSaved} />);

    fireEvent.change(screen.getByLabelText('REASON (audited)'), { target: { value: 'targeted abuse' } });
    fireEvent.click(screen.getByRole('button', { name: 'SAVE CHANGES' }));

    expect(await screen.findByText('Ban already reversed')).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByLabelText('REASON (audited)')).toHaveValue('targeted abuse');
  });
});
