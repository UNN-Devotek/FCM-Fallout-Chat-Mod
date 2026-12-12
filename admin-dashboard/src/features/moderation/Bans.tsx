import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../services/api';
import { userDisplayName, type DisplayNameFields } from '../../utils/userDisplayName';
import BanEditForm, { isBanEditable } from './BanEditForm';

interface Ban {
  id: string;
  reasonCategory: string;
  reasonText: string;
  bannedUntil: string | null;
  createdAt: string;
  reversedAt: string | null;
  reverseReason: string | null;
  user: { id: string; username: string; discordId: string | null; discordDisplayName: string | null; discordUsername: string | null; discordAvatar: string | null; isBanned: boolean };
  bannedBy: { id: string; username: string; discordDisplayName: string | null; discordUsername: string | null } | null;
  reversedBy: { id: string; username: string; discordDisplayName: string | null; discordUsername: string | null } | null;
  evidence: Array<{ id: string; type: 'text' | 'image'; mime: string | null }>;
}

const displayName = (u: DisplayNameFields | null): string => userDisplayName(u);

// discordAvatar is the raw Discord avatar HASH — build the CDN URL from it + discordId.
function avatarUrl(u: { discordId: string | null; discordAvatar: string | null }, size = 32): string | null {
  if (!u.discordAvatar) return null;
  if (u.discordAvatar.startsWith('http')) return u.discordAvatar;
  if (!u.discordId) return null;
  return `https://cdn.discordapp.com/avatars/${u.discordId}/${u.discordAvatar}.png?size=${size}`;
}

// Flex belongs on a wrapper inside the cell: a flex <td> is no longer a table
// cell, so its bottom border follows its own content and the row lines stagger.
const cellRow: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: '8px', whiteSpace: 'nowrap' };
// The reason takes whatever width the other columns leave and truncates, so the
// row actions stay on screen instead of being pushed into a horizontal scroll.
const reasonCell: React.CSSProperties = { width: '100%', maxWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
// VIEW is a link beside two buttons: the box model is spelled out so all three
// are the same size (buttons keep the global 44px touch target).
const rowAction: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', boxSizing: 'border-box', minHeight: '44px',
  padding: '4px 10px', fontSize: '11px', whiteSpace: 'nowrap',
  border: '1px solid var(--border-color)', textDecoration: 'none', color: 'var(--text-primary)',
};

function statusLabel(b: Ban): { text: string; color: string } {
  if (b.reversedAt) return { text: 'REVERSED', color: 'var(--text-muted)' };
  if (b.bannedUntil && new Date(b.bannedUntil) < new Date()) return { text: 'EXPIRED', color: 'var(--text-muted)' };
  if (b.bannedUntil) return { text: `UNTIL ${new Date(b.bannedUntil).toLocaleDateString()}`, color: 'var(--warning)' };
  return { text: 'PERMANENT', color: 'var(--error)' };
}

export default function Bans() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ['bans'],
    queryFn: () => api.get<Ban[]>('/api/moderation/bans'),
  });
  const [reversingId, setReversingId] = useState<string | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const editing = (data ?? []).find(b => b.id === editingId) ?? null;

  async function handleReverse(id: string) {
    if (!reverseReason.trim()) return;
    setBusy(true);
    try {
      await api.post(`/api/moderation/bans/${id}/reverse`, { reason: reverseReason });
      setReversingId(null);
      setReverseReason('');
      qc.invalidateQueries({ queryKey: ['bans'] });
    } catch (err: any) {
      alert(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
        <h1 style={{ fontSize: '18px', margin: 0 }}>◈ BANS</h1>
        <button onClick={() => navigate('/moderation/bans/new')} style={{ fontSize: '12px', letterSpacing: '0.08em' }}>+ NEW BAN</button>
      </div>

      {error && <div className="error-message" style={{ marginBottom: '12px' }}>{(error as Error).message}</div>}
      {isLoading ? <div className="loading">Loading...</div> : (
        <div className="table-responsive"><table style={{ minWidth: '960px' }}>
          <thead>
            <tr><th>User</th><th>Category</th><th>Reason</th><th>Status</th><th>By</th><th>When</th><th>Evidence</th><th></th></tr>
          </thead>
          <tbody>
            {(data ?? []).map(b => {
              const s = statusLabel(b);
              const imgCount = b.evidence.filter(e => e.type === 'image').length;
              const txtCount = b.evidence.filter(e => e.type === 'text').length;
              return (
                <tr key={b.id} style={{ opacity: b.reversedAt ? 0.55 : 1 }}>
                  <td>
                    <div style={cellRow}>
                      {avatarUrl(b.user, 32) && <img src={avatarUrl(b.user, 32)!} alt="" style={{ width: '24px', height: '24px', borderRadius: '50%' }} />}
                      <Link to={`/profile/${b.user.id}`} style={{ color: 'var(--phosphor-color)' }}>{displayName(b.user)}</Link>
                    </div>
                  </td>
                  <td style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{b.reasonCategory}</td>
                  <td style={reasonCell} title={b.reasonText}>{b.reasonText}</td>
                  <td style={{ fontSize: '11px', color: s.color, fontWeight: 'bold', whiteSpace: 'nowrap' }}>{s.text}</td>
                  <td style={{ fontSize: '11px' }}>{displayName(b.bannedBy)}</td>
                  <td style={{ fontSize: '11px', color: 'var(--text-muted)', whiteSpace: 'nowrap' }} title={new Date(b.createdAt).toLocaleString()}>
                    {new Date(b.createdAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}
                  </td>
                  <td style={{ fontSize: '11px', whiteSpace: 'nowrap' }}>{imgCount > 0 && `📷 ${imgCount}`} {txtCount > 0 && `📝 ${txtCount}`}</td>
                  <td>
                    <div style={{ ...cellRow, gap: '6px' }}>
                      <Link to={`/moderation/bans/${b.id}`} style={rowAction}>VIEW</Link>
                      {isBanEditable(b) && (
                        <button onClick={() => setEditingId(b.id)} style={rowAction}>EDIT</button>
                      )}
                      {!b.reversedAt && (
                        <button onClick={() => { setReversingId(b.id); setReverseReason(''); }} style={rowAction}>UNBAN</button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {(data ?? []).length === 0 && (
              <tr><td colSpan={8} style={{ color: 'var(--text-muted)' }}>No bans recorded.</td></tr>
            )}
          </tbody>
        </table></div>
      )}

      {editing && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }} onClick={() => setEditingId(null)}>
          <div style={{ background: 'var(--bg-panel)', border: '1px solid var(--border-color)', padding: '20px', width: '560px', maxWidth: '90vw' }} onClick={e => e.stopPropagation()}>
            <h2 style={{ marginTop: 0, fontSize: '14px' }}>Edit ban: {displayName(editing.user)}</h2>
            <BanEditForm
              key={editing.id}
              ban={editing}
              onCancel={() => setEditingId(null)}
              onSaved={(outcome) => {
                qc.invalidateQueries({ queryKey: ['bans'] });
                qc.invalidateQueries({ queryKey: ['ban', editing.id] });
                // Stay open when the save came back with something the moderator should read.
                if (outcome.warnings.length === 0) setEditingId(null);
              }}
            />
          </div>
        </div>
      )}

      {reversingId && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }} onClick={() => !busy && setReversingId(null)}>
          <div style={{ background: 'var(--bg-panel)', border: '1px solid var(--border-color)', padding: '20px', minWidth: '400px', maxWidth: '90vw' }} onClick={e => e.stopPropagation()}>
            <h2 style={{ marginTop: 0, fontSize: '14px' }}>Reverse this ban</h2>
            <label style={{ display: 'block', fontSize: '11px', color: 'var(--text-secondary)', marginBottom: '4px' }}>REASON (required, will be audited)</label>
            <textarea value={reverseReason} onChange={e => setReverseReason(e.target.value)} rows={3} style={{ width: '100%', resize: 'vertical' }} maxLength={500} autoFocus />
            <div style={{ display: 'flex', gap: '10px', marginTop: '12px', justifyContent: 'flex-end' }}>
              <button onClick={() => setReversingId(null)} disabled={busy}>CANCEL</button>
              <button onClick={() => handleReverse(reversingId)} disabled={busy || !reverseReason.trim()} className="danger">{busy ? 'REVERSING...' : 'CONFIRM UNBAN'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
