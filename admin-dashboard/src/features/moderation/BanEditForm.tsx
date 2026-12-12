import React, { useState } from 'react';
import { api } from '../../services/api';
import { CATEGORIES } from './BanForm';

export interface EditableBan { id: string; reasonCategory: string; reasonText: string; bannedUntil: string | null }
export interface BanEditOutcome { bannedUntil: string | null; effectiveUntil: string | null; warnings: string[] }
export type BanLengthChoice = 'keep' | 'days' | 'permanent';
export interface BanEditDraft { category: string; reasonText: string; length: BanLengthChoice; days: string }

const MAX_DAYS = 3650;

/** A ban can be edited while it still holds: not reversed and not past its end. */
export function isBanEditable(ban: { reversedAt: string | null; bannedUntil: string | null }, now: number = Date.now()): boolean {
  return !ban.reversedAt && (!ban.bannedUntil || new Date(ban.bannedUntil).getTime() > now);
}

/** Only the fields the moderator changed; null when the draft changes nothing or is not valid. */
export function banEditBody(ban: EditableBan, draft: BanEditDraft, now: number = Date.now()): Record<string, string | null> | null {
  const reasonText = draft.reasonText.trim();
  if (!reasonText) return null;
  const body: Record<string, string | null> = {};
  if (draft.category !== ban.reasonCategory) body.category = draft.category;
  if (reasonText !== ban.reasonText) body.reasonText = reasonText;
  if (draft.length === 'permanent' && ban.bannedUntil !== null) body.bannedUntil = null;
  if (draft.length === 'days') {
    const days = Number(draft.days);
    if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) return null;
    body.bannedUntil = new Date(now + days * 86_400_000).toISOString();
  }
  return Object.keys(body).length > 0 ? body : null;
}

const labelStyle: React.CSSProperties = { display: 'block', fontSize: '11px', color: 'var(--text-secondary)', marginBottom: '4px', letterSpacing: '0.08em' };

/** Edit an active ban's category, reason and length. The length is counted from now. */
export default function BanEditForm({ ban, onSaved, onCancel }: {
  ban: EditableBan;
  onSaved: (outcome: BanEditOutcome) => void;
  onCancel?: () => void;
}) {
  const [draft, setDraft] = useState<BanEditDraft>({ category: ban.reasonCategory, reasonText: ban.reasonText, length: 'keep', days: '7' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<BanEditOutcome | null>(null);
  const body = banEditBody(ban, draft);
  const set = (change: Partial<BanEditDraft>) => { setDraft(current => ({ ...current, ...change })); setSaved(null); };

  async function handleSave() {
    if (!body) return;
    setBusy(true);
    setError(null);
    try {
      const outcome = await api.patch<BanEditOutcome>(`/api/moderation/bans/${ban.id}`, body);
      // The saved length is now the current one; saving again must not extend it a second time.
      setDraft(current => ({ ...current, reasonText: current.reasonText.trim(), length: 'keep' }));
      setSaved(outcome);
      onSaved(outcome);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The ban could not be updated');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '10px' }}>
        <div>
          <label style={labelStyle} htmlFor="ban-edit-category">CATEGORY</label>
          <select id="ban-edit-category" value={draft.category} onChange={e => set({ category: e.target.value })} style={{ width: '100%' }}>
            {/* A category the list no longer offers stays selectable so an unrelated edit does not change it. */}
            {!(CATEGORIES as readonly string[]).includes(ban.reasonCategory) && <option value={ban.reasonCategory}>{ban.reasonCategory}</option>}
            {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
        <div>
          <label style={labelStyle} htmlFor="ban-edit-length">LENGTH</label>
          <select id="ban-edit-length" value={draft.length} onChange={e => set({ length: e.target.value as BanLengthChoice })} style={{ width: '100%' }}>
            <option value="keep">
              {ban.bannedUntil ? `Keep (${new Date(ban.bannedUntil).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })})` : 'Keep (permanent)'}
            </option>
            <option value="days">New length</option>
            {ban.bannedUntil && <option value="permanent">Permanent</option>}
          </select>
          {draft.length === 'days' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '6px' }}>
              <input type="number" aria-label="Days from now" min="1" max={MAX_DAYS} value={draft.days} onChange={e => set({ days: e.target.value })} style={{ width: '90px' }} />
              <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>days from now</span>
            </div>
          )}
        </div>
      </div>
      <label style={labelStyle} htmlFor="ban-edit-reason">REASON (audited)</label>
      <textarea id="ban-edit-reason" value={draft.reasonText} onChange={e => set({ reasonText: e.target.value })} rows={3} maxLength={4000} style={{ width: '100%', resize: 'vertical', marginBottom: '8px' }} />
      {error && <div className="error-message" style={{ marginBottom: '8px' }}>{error}</div>}
      {saved && (
        <div role="status" style={{ fontSize: '12px', marginBottom: '8px', color: saved.warnings.length > 0 ? 'var(--warning)' : 'var(--text-secondary)' }}>
          Ban updated.{saved.warnings.map(warning => <div key={warning}>{warning}</div>)}
        </div>
      )}
      <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
        {onCancel && <button onClick={onCancel} disabled={busy}>CLOSE</button>}
        <button onClick={handleSave} disabled={busy || !body}>{busy ? 'SAVING...' : 'SAVE CHANGES'}</button>
      </div>
    </div>
  );
}
