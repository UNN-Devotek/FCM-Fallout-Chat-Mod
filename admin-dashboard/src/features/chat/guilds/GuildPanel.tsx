/**
 * Guild tab content (everything except the guild chat itself, which renders in
 * ChatOverlay's normal message list): the ranked directory, pending invites and
 * applications, the create dialog, the roster and the settings panel.
 *
 * Rendered by ChatOverlay on all three surfaces. Public mode is a hard lockdown:
 * only the read-only directory renders (no join/apply, no roster, no settings),
 * and ChatOverlay never passes membership data in public mode.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../services/api';
import { GuildChip } from './GuildChip';
import { DEFAULT_GUILD_COLOR_ID, GUILD_COLOR_PRESETS, guildColorHex } from './guildColors';
import {
  GUILD_APPLICATION_MAX, GUILD_DESCRIPTION_MAX, GUILD_MEMBER_CAP_MAX, GUILD_MEMBER_CAP_MIN, GUILD_MOTD_MAX,
  GUILD_NAME_MAX, GUILD_RANK_LABELS, GUILD_RECRUITMENT_LABELS, clampGuildMemberCap, filterGuildDirectory,
  guildDirectoryAction, guildErrorMessage, guildInviteSearchPath, guildMemberActions, guildPermissions, nextGuildTagChangeAt,
  normalizeGuildMembers, normalizeInviteCandidates, normalizeReviewApplications, normalizeGuildTagInput, sortGuildRoster,
  validateGuildName, validateGuildTag, type GuildMemberAction,
} from './guildHelpers';
import type {
  GuildDetail, GuildInviteCandidate, GuildMe, GuildMember, GuildRecruitment, GuildReviewApplication, GuildSummary,
} from './guildTypes';

export type GuildPanelView = 'directory' | 'roster' | 'settings';

export interface GuildUi {
  primaryColor: string;
  textColor: string;
  dimText: string;
  fontFamily: string;
  fontSize: number;
  borderColor: string;
  inputBg: string;
  /** Opaque background for dialogs and menus. */
  panelBg: string;
}

export interface GuildPanelProps {
  view: GuildPanelView;
  ui: GuildUi;
  isPublicMode: boolean;
  /** Caller membership; always null in public mode. */
  me: GuildMe | null;
  userId: string | null;
  directory: GuildSummary[] | undefined;
  directoryError: boolean;
  onRetryDirectory: () => void;
  search: string;
  onSearchChange: (q: string) => void;
  recruitmentFilter: GuildRecruitment | 'all';
  onRecruitmentFilterChange: (r: GuildRecruitment | 'all') => void;
  /** Refetch membership + directory after any mutation. */
  onChanged: () => void;
  /** Switch to guild chat (after create/join/accept). */
  onOpenChat: () => void;
  /** Upload an emblem image; resolves the served URL. */
  uploadEmblem?: (file: File) => Promise<string>;
  resolveMediaUrl?: (url: string) => string;
  /** True while any guild dialog is open (the overlay holds idle-collapse). */
  onModalOpenChange?: (open: boolean) => void;
}

/** Open-dialog counter so the host can hold idle-collapse while a dialog is up. */
const GuildModalContext = createContext<((delta: 1 | -1) => void) | null>(null);

// ── Small presentational pieces ──────────────────────────────────────────────

function useStyles(ui: GuildUi) {
  return useMemo(() => {
    const small = `${Math.max(9, ui.fontSize - 2)}px`;
    const body = `${Math.max(10, ui.fontSize - 1)}px`;
    const btn = (variant: 'primary' | 'ghost' | 'danger' = 'primary'): React.CSSProperties => ({
      height: '20px', minHeight: 0, boxSizing: 'border-box',
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      padding: '0 7px', fontSize: '11px', fontFamily: ui.fontFamily, lineHeight: 1, whiteSpace: 'nowrap',
      cursor: 'pointer', letterSpacing: '0.04em',
      background: variant === 'primary' ? hexA(ui.primaryColor, 0.15) : 'transparent',
      border: `1px solid ${variant === 'danger' ? 'rgba(255,96,96,0.6)' : hexA(ui.primaryColor, variant === 'primary' ? 0.5 : 0.3)}`,
      color: variant === 'danger' ? '#FF6060' : variant === 'primary' ? ui.primaryColor : hexA(ui.primaryColor, 0.7),
    });
    const input: React.CSSProperties = {
      background: ui.inputBg, border: `1px solid ${hexA(ui.primaryColor, 0.35)}`, color: ui.textColor,
      fontFamily: ui.fontFamily, fontSize: body, padding: '3px 6px', boxSizing: 'border-box', outline: 'none',
    };
    const label: React.CSSProperties = { fontSize: '9px', letterSpacing: '0.1em', color: ui.dimText, marginBottom: '3px', display: 'block' };
    const section: React.CSSProperties = { padding: '6px 8px', borderBottom: `1px solid ${ui.borderColor}`, flexShrink: 0 };
    return { small, body, btn, input, label, section };
  }, [ui]);
}

function hexA(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return hex;
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function ErrorBanner({ text, onClose, ui }: { text: string | null; onClose: () => void; ui: GuildUi }) {
  if (!text) return null;
  return (
    <div role="alert" style={{
      display: 'flex', alignItems: 'center', gap: '6px', padding: '4px 8px', flexShrink: 0,
      background: 'rgba(255,96,96,0.12)', borderBottom: '1px solid rgba(255,96,96,0.4)', color: '#FF6060',
      fontFamily: ui.fontFamily, fontSize: `${Math.max(9, ui.fontSize - 1)}px`,
    }}>
      <span style={{ flex: 1, lineHeight: 1.3 }}>{text}</span>
      <button type="button" aria-label="Dismiss" onClick={onClose}
        style={{ background: 'none', border: 'none', color: 'rgba(255,96,96,0.8)', cursor: 'pointer', fontFamily: ui.fontFamily }}>x</button>
    </div>
  );
}

function Emblem({ url, size, resolve }: { url: string | null; size: number; resolve?: (u: string) => string }) {
  const [broken, setBroken] = useState(false);
  if (!url || broken) return null;
  return <img src={resolve ? resolve(url) : url} alt="" width={size} height={size} onError={() => setBroken(true)}
    style={{ width: size, height: size, objectFit: 'cover', flexShrink: 0, borderRadius: '2px' }} />;
}

function ColorSwatches({ value, onChange, ui }: { value: string; onChange: (id: string) => void; ui: GuildUi }) {
  return (
    <div role="radiogroup" aria-label="Guild color" style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
      {GUILD_COLOR_PRESETS.map(p => {
        const on = p.id === value;
        return (
          <button key={p.id} type="button" role="radio" aria-checked={on} aria-label={p.label} title={p.label}
            onClick={() => onChange(p.id)}
            style={{
              width: '18px', height: '18px', padding: 0, cursor: 'pointer', background: p.hex,
              border: on ? `2px solid ${ui.textColor}` : '1px solid rgba(0,0,0,0.5)',
              boxShadow: on ? `0 0 0 1px ${p.hex}` : 'none',
            }} />
        );
      })}
    </div>
  );
}

function RecruitmentSelect({ value, onChange, ui, includeAll = false, id }: {
  value: GuildRecruitment | 'all'; onChange: (v: GuildRecruitment | 'all') => void; ui: GuildUi; includeAll?: boolean; id?: string;
}) {
  const s = useStyles(ui);
  return (
    <select id={id} value={value} onChange={e => onChange(e.target.value as GuildRecruitment | 'all')}
      style={{ ...s.input, height: '20px', padding: '0 4px' }} aria-label="Recruitment">
      {includeAll && <option value="all">All</option>}
      <option value="open">{GUILD_RECRUITMENT_LABELS.open}</option>
      <option value="apply">{GUILD_RECRUITMENT_LABELS.apply}</option>
      <option value="invite">{GUILD_RECRUITMENT_LABELS.invite}</option>
    </select>
  );
}

/** Tag input: auto-uppercase, A-Z0-9 only, 2-5 chars, live validation. */
export function GuildTagInput({ value, onChange, ui, id, disabled }: {
  value: string; onChange: (v: string) => void; ui: GuildUi; id?: string; disabled?: boolean;
}) {
  const s = useStyles(ui);
  const problem = value ? validateGuildTag(value) : null;
  return (
    <div>
      <input id={id} value={value} disabled={disabled} maxLength={5} autoComplete="off" spellCheck={false}
        onChange={e => onChange(normalizeGuildTagInput(e.target.value))}
        aria-invalid={!!problem} aria-describedby={id ? `${id}-hint` : undefined}
        style={{ ...s.input, width: '90px', textTransform: 'uppercase', letterSpacing: '0.1em' }} />
      <div id={id ? `${id}-hint` : undefined} style={{ fontSize: '9px', marginTop: '2px', color: problem ? '#FF6060' : ui.dimText }}>
        {problem ?? '2-5 characters, A-Z and 0-9.'}
      </div>
    </div>
  );
}

// ── Directory ────────────────────────────────────────────────────────────────

function DirectoryRow({ guild, props, onError }: { guild: GuildSummary; props: GuildPanelProps; onError: (t: string | null) => void }) {
  const { ui, me, isPublicMode } = props;
  const s = useStyles(ui);
  const [applyOpen, setApplyOpen] = useState(false);
  const [applyMsg, setApplyMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const action = guildDirectoryAction(guild, {
    isPublicMode,
    myGuildId: me?.guild?.id ?? null,
    appliedGuildIds: (me?.applications ?? []).map(a => a.guildId),
    invitedGuildIds: (me?.invites ?? []).map(i => i.guildId),
  });
  const run = async (fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    try { await fn(); onError(null); props.onChanged(); after?.(); } catch (err) { onError(guildErrorMessage(err)); } finally { setBusy(false); }
  };
  const color = guild.color ?? guildColorHex(guild.colorPresetId) ?? ui.primaryColor;
  return (
    <div data-testid="guild-directory-row" style={{ padding: '5px 8px', borderBottom: `1px solid ${hexA(ui.primaryColor, 0.12)}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
        <Emblem url={guild.emblemUrl} size={Math.max(16, ui.fontSize + 4)} resolve={props.resolveMediaUrl} />
        <GuildChip tag={guild.tag} color={color} />
        <span style={{ fontWeight: 'bold', color: ui.textColor, minWidth: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: s.body }}>
          {guild.name}
        </span>
        <span title={`${guild.memberCount} of ${guild.maxMembers} members`} style={{ fontSize: s.small, color: ui.dimText, whiteSpace: 'nowrap' }}>
          {guild.memberCount}/{guild.maxMembers}
        </span>
        <span title="Members active in the last 7 days" style={{ fontSize: s.small, color: guild.activeMembers7d > 0 ? '#18FF62' : ui.dimText, whiteSpace: 'nowrap' }}>
          {guild.activeMembers7d} active
        </span>
        <span style={{ fontSize: s.small, color: ui.dimText, whiteSpace: 'nowrap' }}>{GUILD_RECRUITMENT_LABELS[guild.recruitment]}</span>
        {action === 'join' && (
          <button type="button" disabled={busy} style={s.btn()} onClick={() => run(() => api.post(`/api/guilds/${guild.id}/join`, {}), props.onOpenChat)}>JOIN</button>
        )}
        {action === 'apply' && !applyOpen && (
          <button type="button" disabled={busy} style={s.btn()} onClick={() => setApplyOpen(true)}>APPLY</button>
        )}
        {action === 'applied' && <span style={{ fontSize: s.small, color: ui.dimText }}>APPLIED</span>}
        {action === 'invited' && <span style={{ fontSize: s.small, color: ui.primaryColor }}>INVITED</span>}
        {action === 'invite-only' && <span style={{ fontSize: s.small, color: ui.dimText }}>INVITE ONLY</span>}
        {action === 'full' && <span style={{ fontSize: s.small, color: ui.dimText }}>FULL</span>}
        {action === 'member' && <span style={{ fontSize: s.small, color: ui.primaryColor }}>YOUR GUILD</span>}
      </div>
      {guild.description && (
        <div title={guild.description} style={{ fontSize: s.small, color: ui.dimText, marginTop: '2px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {guild.description}
        </div>
      )}
      {applyOpen && action === 'apply' && (
        <div style={{ display: 'flex', gap: '6px', marginTop: '4px', alignItems: 'flex-start' }}>
          <textarea value={applyMsg} maxLength={GUILD_APPLICATION_MAX} rows={2} aria-label="Application message (optional)"
            placeholder="Optional message to the officers" onChange={e => setApplyMsg(e.target.value.slice(0, GUILD_APPLICATION_MAX))}
            style={{ ...s.input, flex: 1, resize: 'none' }} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <button type="button" disabled={busy} style={s.btn()}
              onClick={() => run(() => api.post(`/api/guilds/${guild.id}/apply`, applyMsg.trim() ? { message: applyMsg.trim() } : {}), () => { setApplyOpen(false); setApplyMsg(''); })}>SEND</button>
            <button type="button" style={s.btn('ghost')} onClick={() => setApplyOpen(false)}>CANCEL</button>
          </div>
          <span style={{ fontSize: '9px', color: ui.dimText, alignSelf: 'flex-end' }}>{applyMsg.length}/{GUILD_APPLICATION_MAX}</span>
        </div>
      )}
    </div>
  );
}

function PendingSection({ props, onError }: { props: GuildPanelProps; onError: (t: string | null) => void }) {
  const { me, ui } = props;
  const s = useStyles(ui);
  if (!me || (me.invites.length === 0 && me.applications.length === 0)) return null;
  const act = async (fn: () => Promise<unknown>, openChat = false) => {
    try { await fn(); onError(null); props.onChanged(); if (openChat) props.onOpenChat(); } catch (err) { onError(guildErrorMessage(err)); }
  };
  return (
    <div style={s.section} data-testid="guild-pending">
      {me.invites.map(inv => (
        <div key={inv.id} style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '2px 0', fontSize: s.body }}>
          <span style={{ fontSize: '8px', letterSpacing: '0.08em', color: hexA(ui.primaryColor, 0.7) }}>INVITE</span>
          <GuildChip tag={inv.guildTag} color={inv.guildColor} fallbackColor={ui.primaryColor} />
          <span style={{ flex: 1, minWidth: 0, color: ui.textColor, fontWeight: 'bold', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{inv.guildName}</span>
          <span style={{ fontSize: s.small, color: ui.dimText }}>from {inv.inviterName}</span>
          <button type="button" style={s.btn()} onClick={() => act(() => api.post(`/api/guilds/invites/${inv.id}/accept`, {}), true)}>ACCEPT</button>
          <button type="button" style={s.btn('ghost')} onClick={() => act(() => api.post(`/api/guilds/invites/${inv.id}/decline`, {}))}>DECLINE</button>
        </div>
      ))}
      {me.applications.map(app => (
        <div key={app.id} style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '2px 0', fontSize: s.body }}>
          <span style={{ fontSize: '8px', letterSpacing: '0.08em', color: hexA(ui.primaryColor, 0.7) }}>APPLIED</span>
          <GuildChip tag={app.guildTag} fallbackColor={ui.primaryColor} />
          <span style={{ flex: 1, minWidth: 0, color: ui.textColor, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{app.guildName}</span>
          <button type="button" style={s.btn('ghost')} onClick={() => act(() => api.delete(`/api/guilds/applications/${app.id}`))}>WITHDRAW</button>
        </div>
      ))}
    </div>
  );
}

function DirectoryView({ props }: { props: GuildPanelProps }) {
  const { ui, isPublicMode, me } = props;
  const s = useStyles(ui);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const visible = useMemo(
    () => filterGuildDirectory(props.directory ?? [], { q: props.search, recruitment: props.recruitmentFilter }),
    [props.directory, props.search, props.recruitmentFilter],
  );
  const canCreate = !isPublicMode && !!me && !me.guild;
  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }} data-testid="guild-directory">
      <div style={{ ...s.section, display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
        <input value={props.search} onChange={e => props.onSearchChange(e.target.value)} placeholder="Search guilds by name or tag..."
          aria-label="Search guilds" style={{ ...s.input, flex: 1, minWidth: '80px', height: '20px' }} />
        <RecruitmentSelect value={props.recruitmentFilter} onChange={props.onRecruitmentFilterChange} ui={ui} includeAll />
        {canCreate && <button type="button" style={s.btn()} onClick={() => setCreateOpen(true)}>+ CREATE GUILD</button>}
      </div>
      <ErrorBanner text={error} onClose={() => setError(null)} ui={ui} />
      {!isPublicMode && <PendingSection props={props} onError={setError} />}
      {props.directoryError && (
        <div role="status" style={{ padding: '8px', color: ui.primaryColor, fontSize: s.body }}>
          Guild list temporarily unavailable. Retrying automatically.{' '}
          <button type="button" style={s.btn('ghost')} onClick={props.onRetryDirectory}>RETRY NOW</button>
        </div>
      )}
      <div className="fcm-scrollbar" style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
        {props.directory === undefined && !props.directoryError ? (
          <div style={{ padding: '10px 8px', color: ui.dimText, fontSize: s.body }}>Loading guilds...</div>
        ) : visible.length === 0 ? (
          <div style={{ padding: '10px 8px', color: ui.dimText, fontSize: s.body }}>No guilds found.</div>
        ) : visible.map(g => <DirectoryRow key={g.id} guild={g} props={props} onError={setError} />)}
      </div>
      {createOpen && (
        <CreateGuildDialog ui={ui} onClose={() => setCreateOpen(false)}
          onCreated={() => { setCreateOpen(false); props.onChanged(); props.onOpenChat(); }} />
      )}
    </div>
  );
}

// ── Create dialog ────────────────────────────────────────────────────────────

function Dialog({ title, ui, onClose, children }: { title: string; ui: GuildUi; onClose: () => void; children: React.ReactNode }) {
  const trackModal = useContext(GuildModalContext);
  useEffect(() => {
    trackModal?.(1);
    return () => trackModal?.(-1);
  }, [trackModal]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  return createPortal(
    <div onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}
      style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div role="dialog" aria-modal="true" aria-label={title} style={{
        background: ui.panelBg, border: `1px solid ${hexA(ui.primaryColor, 0.5)}`, color: ui.textColor, fontFamily: ui.fontFamily,
        padding: '14px 16px', width: 'min(380px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 32px)', overflowY: 'auto', boxSizing: 'border-box',
      }}>
        <div style={{ fontSize: '14px', fontWeight: 'bold', letterSpacing: '0.1em', marginBottom: '12px', color: ui.primaryColor }}>{title}</div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

function CreateGuildDialog({ ui, onClose, onCreated }: { ui: GuildUi; onClose: () => void; onCreated: () => void }) {
  const s = useStyles(ui);
  const [name, setName] = useState('');
  const [tag, setTag] = useState('');
  const [colorPresetId, setColorPresetId] = useState(DEFAULT_GUILD_COLOR_ID);
  const [description, setDescription] = useState('');
  const [recruitment, setRecruitment] = useState<GuildRecruitment>('open');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nameProblem = name ? validateGuildName(name) : null;
  const tagProblem = validateGuildTag(tag);
  const canSubmit = !busy && !validateGuildName(name) && !tagProblem;
  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    try {
      await api.post('/api/guilds', {
        name: name.trim(), tag, color: colorPresetId, recruitment,
        ...(description.trim() ? { description: description.trim() } : {}),
      });
      onCreated();
    } catch (err) { setError(guildErrorMessage(err, 'Could not create the guild.')); } finally { setBusy(false); }
  };
  return (
    <Dialog title="CREATE GUILD" ui={ui} onClose={onClose}>
      <label style={s.label} htmlFor="guild-create-name">NAME</label>
      <input id="guild-create-name" value={name} maxLength={GUILD_NAME_MAX} onChange={e => setName(e.target.value)}
        style={{ ...s.input, width: '100%' }} />
      {nameProblem && <div style={{ fontSize: '9px', color: '#FF6060', marginTop: '2px' }}>{nameProblem}</div>}
      <div style={{ height: '8px' }} />
      <label style={s.label} htmlFor="guild-create-tag">TAG</label>
      <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
        <GuildTagInput id="guild-create-tag" value={tag} onChange={setTag} ui={ui} />
        <span aria-label="Tag preview" style={{ paddingTop: '3px' }}><GuildChip tag={tag || 'TAG'} color={guildColorHex(colorPresetId)} /></span>
      </div>
      <div style={{ height: '8px' }} />
      <span style={s.label}>COLOR</span>
      <ColorSwatches value={colorPresetId} onChange={setColorPresetId} ui={ui} />
      <div style={{ height: '8px' }} />
      <label style={s.label} htmlFor="guild-create-desc">DESCRIPTION (OPTIONAL)</label>
      <textarea id="guild-create-desc" value={description} rows={3} maxLength={GUILD_DESCRIPTION_MAX}
        onChange={e => setDescription(e.target.value.slice(0, GUILD_DESCRIPTION_MAX))} style={{ ...s.input, width: '100%', resize: 'none' }} />
      <div style={{ fontSize: '9px', color: ui.dimText, textAlign: 'right' }}>{description.length}/{GUILD_DESCRIPTION_MAX}</div>
      <label style={s.label} htmlFor="guild-create-recruitment">RECRUITMENT</label>
      <RecruitmentSelect id="guild-create-recruitment" value={recruitment} onChange={v => setRecruitment(v as GuildRecruitment)} ui={ui} />
      {error && <div role="alert" style={{ color: '#FF6060', fontSize: s.body, marginTop: '10px' }}>{error}</div>}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '14px' }}>
        <button type="button" style={s.btn('ghost')} onClick={onClose}>CANCEL</button>
        <button type="button" style={{ ...s.btn(), opacity: canSubmit ? 1 : 0.5 }} disabled={!canSubmit} onClick={submit}>CREATE</button>
      </div>
    </Dialog>
  );
}

// ── Roster ───────────────────────────────────────────────────────────────────

const ACTION_LABELS: Record<GuildMemberAction, string> = {
  promote: 'Promote to Officer', demote: 'Demote to Member', transfer: 'Make Guild Master', kick: 'Kick',
};

function RosterView({ props, guild }: { props: GuildPanelProps; guild: GuildDetail }) {
  const { ui, me, userId } = props;
  const s = useStyles(ui);
  const queryClient = useQueryClient();
  const rank = me?.rank ?? null;
  const perms = guildPermissions(rank);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ action: GuildMemberAction; member: GuildMember } | null>(null);
  const { data: members } = useQuery({
    queryKey: ['guild-members', guild.id],
    queryFn: async () => normalizeGuildMembers(await api.get<unknown>(`/api/guilds/${guild.id}/members`)),
    staleTime: 15_000,
  });
  const { data: applications } = useQuery({
    queryKey: ['guild-applications', guild.id],
    queryFn: async () => normalizeReviewApplications(await api.get<unknown>(`/api/guilds/${guild.id}/applications`)),
    enabled: perms.canReviewApplications,
    staleTime: 15_000,
  });
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['guild-members', guild.id] });
    queryClient.invalidateQueries({ queryKey: ['guild-applications', guild.id] });
    props.onChanged();
  };
  const runMemberAction = async (action: GuildMemberAction, member: GuildMember) => {
    try {
      await api.post(`/api/guilds/${guild.id}/${action}`, { userId: member.userId });
      setError(null);
      refresh();
    } catch (err) { setError(guildErrorMessage(err)); }
  };
  const review = async (app: GuildReviewApplication, decision: 'approve' | 'deny') => {
    try { await api.post(`/api/guilds/${guild.id}/applications/${app.id}/${decision}`, {}); setError(null); refresh(); } catch (err) { setError(guildErrorMessage(err)); }
  };
  const roster = sortGuildRoster(members ?? []);
  const online = roster.filter(m => m.online).length;
  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }} data-testid="guild-roster">
      <ErrorBanner text={error} onClose={() => setError(null)} ui={ui} />
      {perms.canInvite && <InviteBox guildId={guild.id} ui={ui} onError={setError} />}
      {perms.canReviewApplications && (applications?.length ?? 0) > 0 && (
        <div style={s.section} data-testid="guild-review-applications">
          <span style={s.label}>APPLICATIONS</span>
          {applications!.map(app => (
            <div key={app.id} style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '2px 0', fontSize: s.body }}>
              <span style={{ fontWeight: 'bold', color: ui.textColor }}>{app.applicantName}</span>
              <span title={app.message ?? ''} style={{ flex: 1, minWidth: 0, color: ui.dimText, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{app.message ?? ''}</span>
              <button type="button" style={s.btn()} onClick={() => review(app, 'approve')}>APPROVE</button>
              <button type="button" style={s.btn('ghost')} onClick={() => review(app, 'deny')}>DENY</button>
            </div>
          ))}
        </div>
      )}
      <div style={{ ...s.section, fontSize: '9px', letterSpacing: '0.1em', color: ui.dimText }}>
        MEMBERS {roster.length}/{guild.maxMembers} · {online} ONLINE
      </div>
      <div className="fcm-scrollbar" style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
        {members === undefined ? (
          <div style={{ padding: '8px', color: ui.dimText, fontSize: s.body }}>Loading roster...</div>
        ) : roster.map(m => {
          const actions = userId ? guildMemberActions({ userId, rank }, m) : [];
          return (
            <div key={m.userId} data-testid="guild-roster-row" style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '3px 8px', fontSize: s.body }}>
              <span aria-label={m.online ? 'online' : 'offline'} style={{ width: '6px', height: '6px', borderRadius: '50%', flexShrink: 0, background: m.online ? '#18FF62' : hexA(ui.primaryColor, 0.25) }} />
              <GuildChip tag={guild.tag} color={guild.color} fallbackColor={ui.primaryColor} />
              <span style={{ flex: 1, minWidth: 0, color: ui.textColor, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: m.userId === userId ? 'bold' : 'normal' }}>{m.username}</span>
              <span style={{ fontSize: s.small, color: m.rank === 'member' ? ui.dimText : ui.primaryColor, whiteSpace: 'nowrap' }}>{GUILD_RANK_LABELS[m.rank]}</span>
              {actions.map(a => (
                <button key={a} type="button" style={s.btn(a === 'kick' || a === 'transfer' ? 'danger' : 'ghost')}
                  onClick={() => (a === 'kick' || a === 'transfer' ? setConfirm({ action: a, member: m }) : runMemberAction(a, m))}>
                  {a === 'promote' ? 'PROMOTE' : a === 'demote' ? 'DEMOTE' : a === 'transfer' ? 'MAKE GM' : 'KICK'}
                </button>
              ))}
            </div>
          );
        })}
      </div>
      {confirm && (
        <Dialog title={ACTION_LABELS[confirm.action].toUpperCase()} ui={ui} onClose={() => setConfirm(null)}>
          <div style={{ fontSize: s.body, lineHeight: 1.4 }}>
            {confirm.action === 'transfer'
              ? `Make ${confirm.member.username} the Guild Master? You become an Officer.`
              : `Remove ${confirm.member.username} from the guild?`}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '14px' }}>
            <button type="button" style={s.btn('ghost')} onClick={() => setConfirm(null)}>CANCEL</button>
            <button type="button" style={s.btn('danger')} onClick={() => { const c = confirm; setConfirm(null); void runMemberAction(c.action, c.member); }}>CONFIRM</button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function InviteBox({ guildId, ui, onError }: { guildId: string; ui: GuildUi; onError: (t: string | null) => void }) {
  const s = useStyles(ui);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<GuildInviteCandidate[]>([]);
  const [sent, setSent] = useState<string | null>(null);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setResults([]); return; }
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        // Officer+ search on the guild itself: excludes banned users and the
        // caller, and flags players who are already in a guild.
        const res = await api.get<unknown>(guildInviteSearchPath(guildId, term));
        if (!cancelled) setResults(normalizeInviteCandidates(res).slice(0, 6));
      } catch { if (!cancelled) setResults([]); }
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [q, guildId]);
  const invite = async (r: GuildInviteCandidate) => {
    try {
      await api.post(`/api/guilds/${guildId}/invite`, { userId: r.userId });
      onError(null); setSent(r.displayName); setQ(''); setResults([]);
    } catch (err) { onError(guildErrorMessage(err, 'Could not send the invite.')); }
  };
  return (
    <div style={s.section}>
      <input value={q} onChange={e => { setQ(e.target.value); setSent(null); }} placeholder="Invite a player by name..."
        aria-label="Invite a player" style={{ ...s.input, width: '100%', height: '20px' }} />
      {sent && <div role="status" style={{ fontSize: s.small, color: ui.primaryColor, marginTop: '3px' }}>Invite sent to {sent}.</div>}
      {results.map(r => (
        <div key={r.userId} data-testid="guild-invite-candidate" style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '2px 0', fontSize: s.body }}>
          <span style={{ flex: 1, color: ui.textColor }}>{r.displayName}</span>
          {r.inGuild
            ? <span style={{ fontSize: s.small, color: ui.dimText }}>IN A GUILD</span>
            : <button type="button" style={s.btn()} onClick={() => invite(r)}>INVITE</button>}
        </div>
      ))}
    </div>
  );
}

// ── Settings ─────────────────────────────────────────────────────────────────

function SettingsView({ props, guild }: { props: GuildPanelProps; guild: GuildDetail }) {
  const { ui, me } = props;
  const s = useStyles(ui);
  const perms = guildPermissions(me?.rank);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [motd, setMotd] = useState(guild.motd ?? '');
  const [name, setName] = useState(guild.name);
  const [tag, setTag] = useState(guild.tag ?? '');
  const [colorPresetId, setColorPresetId] = useState(guild.colorPresetId ?? DEFAULT_GUILD_COLOR_ID);
  const [description, setDescription] = useState(guild.description ?? '');
  const [recruitment, setRecruitment] = useState<GuildRecruitment>(guild.recruitment);
  const [maxMembers, setMaxMembers] = useState(String(guild.maxMembers));
  const [confirm, setConfirm] = useState<'leave' | 'disband' | 'claim' | null>(null);
  const [uploading, setUploading] = useState(false);
  useEffect(() => {
    setMotd(guild.motd ?? ''); setName(guild.name); setTag(guild.tag ?? '');
    setColorPresetId(guild.colorPresetId ?? DEFAULT_GUILD_COLOR_ID); setDescription(guild.description ?? '');
    setRecruitment(guild.recruitment); setMaxMembers(String(guild.maxMembers));
  }, [guild]);
  const tagLockedUntil = nextGuildTagChangeAt(guild);
  const patch = async (body: Record<string, unknown>, what: string) => {
    try { await api.patch(`/api/guilds/${guild.id}`, body); setError(null); setSaved(what); props.onChanged(); } catch (err) { setError(guildErrorMessage(err)); setSaved(null); }
  };
  const saveGuild = () => {
    const body: Record<string, unknown> = {};
    if (name.trim() !== guild.name) body.name = name.trim();
    if (tag !== (guild.tag ?? '')) body.tag = tag;
    if (colorPresetId !== guild.colorPresetId) body.color = colorPresetId;
    if (description.trim() !== (guild.description ?? '')) body.description = description.trim();
    if (recruitment !== guild.recruitment) body.recruitment = recruitment;
    const cap = clampGuildMemberCap(Number(maxMembers));
    if (cap !== guild.maxMembers) body.maxMembers = cap;
    if (Object.keys(body).length === 0) { setSaved('No changes'); return; }
    void patch(body, 'Guild settings saved');
  };
  const nameProblem = validateGuildName(name);
  const tagProblem = tag !== (guild.tag ?? '') ? validateGuildTag(tag) : null;
  const confirmAction = async (kind: 'leave' | 'disband' | 'claim') => {
    try {
      if (kind === 'disband') await api.delete(`/api/guilds/${guild.id}`);
      else if (kind === 'claim') await api.post(`/api/guilds/${guild.id}/claim`, {});
      else await api.post(`/api/guilds/${guild.id}/leave`, {});
      setError(null); if (kind === 'claim') setSaved('You are now the Guild Master'); props.onChanged();
    } catch (err) { setError(guildErrorMessage(err)); }
  };
  const onEmblem = async (file: File | undefined) => {
    if (!file || !props.uploadEmblem) return;
    setUploading(true);
    try { const url = await props.uploadEmblem(file); await patch({ emblemUrl: url }, 'Emblem updated'); } catch (err) { setError(guildErrorMessage(err, 'Emblem upload failed.')); } finally { setUploading(false); }
  };
  return (
    <div className="fcm-scrollbar" style={{ flex: 1, overflowY: 'auto', minHeight: 0 }} data-testid="guild-settings">
      <ErrorBanner text={error} onClose={() => setError(null)} ui={ui} />
      {saved && <div role="status" style={{ ...s.section, color: ui.primaryColor, fontSize: s.body }}>{saved}</div>}
      <div style={s.section}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <Emblem url={guild.emblemUrl} size={28} resolve={props.resolveMediaUrl} />
          <GuildChip tag={guild.tag} color={guild.color} fallbackColor={ui.primaryColor} />
          <span style={{ fontWeight: 'bold', color: ui.textColor }}>{guild.name}</span>
          <span style={{ marginLeft: 'auto', fontSize: s.small, color: ui.dimText }}>{me?.rank ? GUILD_RANK_LABELS[me.rank] : ''}</span>
        </div>
        {guild.description && <div style={{ fontSize: s.small, color: ui.dimText, marginTop: '4px' }}>{guild.description}</div>}
      </div>
      {perms.canSetMotd && (
        <div style={s.section}>
          <label style={s.label} htmlFor="guild-motd">MESSAGE OF THE DAY</label>
          <textarea id="guild-motd" value={motd} rows={2} maxLength={GUILD_MOTD_MAX} onChange={e => setMotd(e.target.value.slice(0, GUILD_MOTD_MAX))}
            style={{ ...s.input, width: '100%', resize: 'none' }} />
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '4px' }}>
            <span style={{ fontSize: '9px', color: ui.dimText }}>{motd.length}/{GUILD_MOTD_MAX}</span>
            <button type="button" style={{ ...s.btn(), marginLeft: 'auto' }} onClick={() => patch({ motd: motd.trim() }, 'Message of the day saved')}>SAVE MOTD</button>
          </div>
        </div>
      )}
      {perms.canEditSettings && (
        <div style={s.section} data-testid="guild-master-settings">
          <label style={s.label} htmlFor="guild-edit-name">NAME</label>
          <input id="guild-edit-name" value={name} maxLength={GUILD_NAME_MAX} onChange={e => setName(e.target.value)} style={{ ...s.input, width: '100%' }} />
          {nameProblem && <div style={{ fontSize: '9px', color: '#FF6060' }}>{nameProblem}</div>}
          <div style={{ height: '6px' }} />
          <label style={s.label} htmlFor="guild-edit-tag">TAG</label>
          <GuildTagInput id="guild-edit-tag" value={tag} onChange={setTag} ui={ui} disabled={!!tagLockedUntil} />
          {tagLockedUntil
            ? <div style={{ fontSize: '9px', color: ui.dimText }}>Tags change at most 3 times every 30 days. Next change: {tagLockedUntil.toLocaleDateString()}.</div>
            : guild.tagChangesLeft !== null && guild.tagChangesLeft < 3 && <div style={{ fontSize: '9px', color: ui.dimText }}>{guild.tagChangesLeft} of 3 tag changes left in this 30-day window.</div>}
          <div style={{ height: '6px' }} />
          <span style={s.label}>COLOR</span>
          <ColorSwatches value={colorPresetId} onChange={setColorPresetId} ui={ui} />
          <div style={{ height: '6px' }} />
          <label style={s.label} htmlFor="guild-edit-desc">DESCRIPTION</label>
          <textarea id="guild-edit-desc" value={description} rows={3} maxLength={GUILD_DESCRIPTION_MAX}
            onChange={e => setDescription(e.target.value.slice(0, GUILD_DESCRIPTION_MAX))} style={{ ...s.input, width: '100%', resize: 'none' }} />
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', marginTop: '6px' }}>
            <div>
              <label style={s.label} htmlFor="guild-edit-recruitment">RECRUITMENT</label>
              <RecruitmentSelect id="guild-edit-recruitment" value={recruitment} onChange={v => setRecruitment(v as GuildRecruitment)} ui={ui} />
            </div>
            <div>
              <label style={s.label} htmlFor="guild-edit-cap">MEMBER CAP ({GUILD_MEMBER_CAP_MIN}-{GUILD_MEMBER_CAP_MAX})</label>
              <input id="guild-edit-cap" type="number" min={GUILD_MEMBER_CAP_MIN} max={GUILD_MEMBER_CAP_MAX} value={maxMembers}
                onChange={e => setMaxMembers(e.target.value)} style={{ ...s.input, width: '70px', height: '20px' }} />
            </div>
            {props.uploadEmblem && (
              <div>
                <label style={s.label} htmlFor="guild-edit-emblem">EMBLEM</label>
                <input id="guild-edit-emblem" type="file" accept="image/png,image/jpeg,image/gif,image/webp" disabled={uploading}
                  onChange={e => void onEmblem(e.target.files?.[0])} style={{ fontSize: '10px', color: ui.dimText, maxWidth: '160px' }} />
              </div>
            )}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '8px' }}>
            <button type="button" style={{ ...s.btn(), opacity: nameProblem || tagProblem ? 0.5 : 1 }} disabled={!!nameProblem || !!tagProblem} onClick={saveGuild}>SAVE SETTINGS</button>
          </div>
        </div>
      )}
      <div style={{ ...s.section, display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
        {perms.canClaim && <button type="button" style={s.btn('ghost')} onClick={() => setConfirm('claim')}>CLAIM LEADERSHIP</button>}
        {perms.canLeave && <button type="button" style={s.btn('danger')} onClick={() => setConfirm('leave')}>LEAVE GUILD</button>}
        {perms.canDisband && <button type="button" style={s.btn('danger')} onClick={() => setConfirm('disband')}>DISBAND GUILD</button>}
        {me?.rank === 'master' && <span style={{ fontSize: '9px', color: ui.dimText, alignSelf: 'center' }}>The Guild Master transfers leadership (Roster) or disbands instead of leaving.</span>}
      </div>
      {confirm && (
        <Dialog title={confirm === 'leave' ? 'LEAVE GUILD' : confirm === 'claim' ? 'CLAIM LEADERSHIP' : 'DISBAND GUILD'} ui={ui} onClose={() => setConfirm(null)}>
          <div style={{ fontSize: s.body, lineHeight: 1.4 }}>
            {confirm === 'leave'
              ? `Leave ${guild.name}? You can join another guild right away.`
              : confirm === 'claim'
                ? 'Officers can take over when the Guild Master has not connected for 60 days. Claim leadership now?'
                : `Disband ${guild.name} for everyone? Its name and tag stay on hold for 30 days.`}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '14px' }}>
            <button type="button" style={s.btn('ghost')} onClick={() => setConfirm(null)}>CANCEL</button>
            <button type="button" style={s.btn('danger')} onClick={() => { const c = confirm; setConfirm(null); void confirmAction(c); }}>CONFIRM</button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

// ── Entry point ──────────────────────────────────────────────────────────────

export function GuildPanel(props: GuildPanelProps) {
  const guild = props.isPublicMode ? null : props.me?.guild ?? null;
  const openCount = useRef(0);
  const onModalOpenChange = props.onModalOpenChange;
  const onModalOpenChangeRef = useRef(onModalOpenChange);
  onModalOpenChangeRef.current = onModalOpenChange;
  const trackModal = useCallback((delta: 1 | -1) => {
    openCount.current = Math.max(0, openCount.current + delta);
    onModalOpenChangeRef.current?.(openCount.current > 0);
  }, []);
  // Never leave the host holding collapse after the panel unmounts.
  useEffect(() => () => { if (openCount.current > 0) onModalOpenChangeRef.current?.(false); }, []);
  let body: React.ReactNode;
  if (guild && props.view === 'roster') body = <RosterView props={props} guild={guild} />;
  else if (guild && props.view === 'settings') body = <SettingsView props={props} guild={guild} />;
  else body = <DirectoryView props={props} />;
  return <GuildModalContext.Provider value={trackModal}>{body}</GuildModalContext.Provider>;
}

/** Message-of-the-day banner shown above guild chat. */
export function GuildMotdBanner({ guild, ui }: { guild: Pick<GuildDetail, 'motd' | 'color'>; ui: GuildUi }) {
  if (!guild.motd) return null;
  return (
    <div data-testid="guild-motd" style={{
      padding: '4px 8px', flexShrink: 0, fontSize: `${Math.max(10, ui.fontSize - 1)}px`, fontFamily: ui.fontFamily,
      borderBottom: `1px solid ${hexA(guild.color ?? ui.primaryColor, 0.4)}`, color: ui.textColor,
      background: hexA(guild.color ?? ui.primaryColor, 0.08),
    }}>
      <span style={{ color: guild.color ?? ui.primaryColor, fontSize: '9px', letterSpacing: '0.1em', marginRight: '6px' }}>MOTD</span>
      {guild.motd}
    </div>
  );
}
