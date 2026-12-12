import { afterEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import bridge from '../local-bridge-files.js';

const { parseSnapshot, bridgeEnvironment, ExportCursor, readBoundedFile, watchExports } = bridge;
const snapshot = (patch = {}) => ({ schemaVersion: 1, environment: 'dev', provider: 'zfe', build: '0.2',
  sessionId: 'session-a', worldGeneration: 'world-a', sequence: 1, observationSequence: 1,
  observationAgeMs: 0, state: 'active', ownName: 'Player', names: ['Peer'], ...patch });
const parse = value => parseSnapshot(JSON.stringify(value), 'dev', 'zfe');
const dirs = [];
afterEach(async () => { vi.useRealTimers(); await Promise.all(dirs.splice(0).map(d => fs.rm(d, { recursive: true, force: true }))); });

describe('strict provider export boundary', () => {
  it('accepts the exact contract and derives environment only from effective relay', () => {
    expect(parse(snapshot())).toEqual(snapshot());
    expect(bridgeEnvironment('http://localhost:7177')).toBe('dev');
    expect(bridgeEnvironment('https://dev.falloutchatmod.com')).toBe('dev');
    expect(bridgeEnvironment('https://falloutchatmod.com')).toBe('prod');
    expect(bridgeEnvironment('http://falloutchatmod.com')).toBeNull();
    expect(bridgeEnvironment('https://other.example')).toBeNull();
  });
  it.each([
    { ownAliases: Array(5).fill('Alias') }, { ownAliases: [1] }, { ownAliases: ['bad\nname'] },
    { ownAliases: [''] }, { rosterSource: 'arbitrary private diagnostic text' },
    { schemaVersion: 2 }, { environment: 'prod' }, { provider: 'xscal' }, { credentials: 'forbidden' },
    { sequence: 0 }, { sequence: 1.5 }, { sequence: Number.MAX_SAFE_INTEGER + 1 }, { observationSequence: -1 },
    { observationAgeMs: -1 }, { observationAgeMs: 60001 }, { sessionId: '../file' }, { worldGeneration: '' },
    { build: '' }, { ownName: 'x'.repeat(65) }, { names: Array(25).fill('x') }, { names: [1] }, { state: 'ready' },
  ])('rejects invalid fields %j', patch => expect(parse(snapshot(patch))).toBeNull());
  it('rejects malformed, oversized, missing-field and non-object input', () => {
    expect(parseSnapshot('{', 'dev', 'zfe')).toBeNull();
    expect(parseSnapshot(' '.repeat(8193), 'dev', 'zfe')).toBeNull();
    expect(parseSnapshot('null', 'dev', 'zfe')).toBeNull();
    const missing = snapshot(); delete missing.names; expect(parse(missing)).toBeNull();
  });
  it('reads a bounded regular UTF-8 file, rejects traversal, invalid UTF-8 and oversized content', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fcm-export-')); dirs.push(root);
    await fs.writeFile(path.join(root, 'state.json'), JSON.stringify(snapshot()));
    expect(await readBoundedFile(root, 'state.json')).toBe(JSON.stringify(snapshot()));
    expect(await readBoundedFile(root, '../state.json')).toBeNull();
    await fs.writeFile(path.join(root, 'state.json'), Buffer.from([0xc3, 0x28]));
    expect(await readBoundedFile(root, 'state.json')).toBeNull();
    await fs.writeFile(path.join(root, 'state.json'), 'x'.repeat(8193));
    expect(await readBoundedFile(root, 'state.json')).toBeNull();
  });
  it('rejects symlink files and provider directories', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fcm-export-')); dirs.push(root);
    await fs.mkdir(path.join(root, 'real'));
    await fs.writeFile(path.join(root, 'real', 'state.json'), '{}');
    await fs.symlink(path.join(root, 'real', 'state.json'), path.join(root, 'link.json'));
    await fs.symlink(path.join(root, 'real'), path.join(root, 'linked'));
    expect(await readBoundedFile(root, 'link.json')).toBeNull();
    expect(await readBoundedFile(root, 'linked/state.json')).toBeNull();
    expect(await readBoundedFile(root, 'real')).toBeNull();
  });
  it('rejects a file changed during reading and always closes its descriptor', async () => {
    const stat = { isDirectory: () => true, isFile: () => true, isSymbolicLink: () => false,
      size: 2, dev: 1, ino: 1, mtimeMs: 1, ctimeMs: 1 };
    const handle = { stat: vi.fn().mockResolvedValueOnce(stat).mockResolvedValue({ ...stat, mtimeMs: 2 }),
      read: vi.fn().mockImplementationOnce(async b => { b.write('{}'); return { bytesRead: 2 }; }).mockResolvedValue({ bytesRead: 0 }), close: vi.fn().mockResolvedValue() };
    const io = { lstat: vi.fn().mockResolvedValue(stat), realpath: vi.fn(async p => p), open: vi.fn().mockResolvedValue(handle) };
    expect(await readBoundedFile('/trusted', 'file.json', 8192, io)).toBeNull();
    expect(handle.read.mock.calls[0][0].length).toBe(8193);
    expect(handle.close).toHaveBeenCalledOnce();
  });
});

describe('monotonic evidence and writer liveness', () => {
  it('carries bounded aliases/source while fencing alias mutation under an unchanged observation', () => {
    const value = snapshot({ ownAliases: ['AccountLabel'], rosterSource: 'PlayerListData' });
    expect(parse(value)).toEqual(value);
    const c = new ExportCursor(); c.accept(value, 0);
    expect(c.accept({ ...value, sequence: 2 }, 1000)).not.toBeNull();
    expect(c.accept({ ...value, sequence: 3, ownAliases: ['OtherLabel'] }, 2000)).toBeNull();
    // A genuine updated observation retains the original roster's age bound.
    expect(c.accept({ ...value, sequence: 4, observationSequence: 2, observationAgeMs: 3000 }, 3000)).not.toBeNull();
    expect(c.current(30000)).toBeNull();
  });
  it('requires advancement after attach and retains an established writer until observation expiry', () => {
    const cursor = new ExportCursor();
    expect(cursor.accept(snapshot(), 0)).toBeNull();
    expect(cursor.accept(snapshot(), 5000)).toBeNull();
    expect(cursor.accept(snapshot({ sequence: 2, observationAgeMs: 5000 }), 5000)).not.toBeNull();
    expect(cursor.current(29999)).not.toBeNull();
    expect(cursor.current(30000)).toBeNull();
  });
  it('revokes an explicit inactive export immediately despite an unexpired observation', () => {
    const cursor = new ExportCursor();
    cursor.accept(snapshot(), 0);
    expect(cursor.accept(snapshot({ sequence: 2 }), 1000)).not.toBeNull();
    expect(cursor.accept(snapshot({ sequence: 3, state: 'inactive', ownName: '', names: [] }), 2000)).toBeNull();
    expect(cursor.current(2000)).toBeNull();
  });
  it('heartbeats reporting age zero never extend the original observation deadline or revive it', () => {
    const c = new ExportCursor(); c.accept(snapshot(), 0);
    for (let n = 1; n <= 5; n++) expect(c.accept(snapshot({ sequence: n + 1 }), n * 5000)).not.toBeNull();
    expect(c.accept(snapshot({ sequence: 7 }), 30000)).toBeNull();
    expect(c.accept(snapshot({ sequence: 8 }), 31000)).toBeNull();
    expect(c.accept(snapshot({ sequence: 9, observationSequence: 2 }), 32000)).not.toBeNull();
  });
  it('holds the last validated observation across a transient malformed or partial read', () => {
    const c = new ExportCursor(); c.accept(snapshot(), 0); c.accept(snapshot({ sequence: 2 }), 1000);
    expect(c.accept(null, 1500)).not.toBeNull();
    expect(c.accept(snapshot({ sequence: 2 }), 2000)).not.toBeNull();
    expect(c.accept(snapshot({ sequence: 3 }), 2500)).not.toBeNull();
    expect(c.current(29999)).not.toBeNull();
    expect(c.current(30000)).toBeNull();
  });
  it('rejects backward sequences, observation mutation and holding without established evidence', () => {
    const c = new ExportCursor(); c.accept(snapshot(), 0);
    expect(c.accept(snapshot({ sequence: 2, names: ['Different'] }), 1000)).toBeNull();
    expect(c.accept(snapshot({ sequence: 3, observationSequence: 2 }), 2000)).not.toBeNull();
    expect(c.accept(snapshot({ sequence: 4, observationSequence: 1 }), 3000)).toBeNull();
    const holding = new ExportCursor(); holding.accept(snapshot({ state: 'holding' }), 0);
    expect(holding.accept(snapshot({ sequence: 2, state: 'holding' }), 1000)).toBeNull();
  });
  it('keeps holding live only for an observation it already read as active', () => {
    // Bridge 0.2.20 and older could begin holding with an observation that write
    // coalescing had not yet published. That stays not live, as invalid_export,
    // even for later writes of the same observation.
    const unread = new ExportCursor(); unread.accept(snapshot(), 0); unread.accept(snapshot({ sequence: 2 }), 1000);
    expect(unread.accept(snapshot({ sequence: 3, observationSequence: 2, state: 'holding' }), 2000)).toBeNull();
    expect(unread.inactiveReason(2000)).toBe('invalid_export');
    expect(unread.accept(snapshot({ sequence: 4, observationSequence: 2 }), 3000)).toBeNull();
    // Bridge 0.2.21 publishes the observation as active first, then holds it.
    const published = new ExportCursor(); published.accept(snapshot(), 0); published.accept(snapshot({ sequence: 2 }), 1000);
    expect(published.accept(snapshot({ sequence: 3, observationSequence: 2, observationAgeMs: 2000 }), 2000)).not.toBeNull();
    expect(published.accept(snapshot({ sequence: 4, observationSequence: 2, observationAgeMs: 3000, state: 'holding' }), 3000)).not.toBeNull();
    expect(published.accept(snapshot({ sequence: 5, observationSequence: 2, observationAgeMs: 9000 }), 9000)).not.toBeNull();
    expect(published.current(29999)).not.toBeNull();
    expect(published.current(30000)).toBeNull();
  });
  it('accepts a fresh world, quarantines old worlds, and baselines new writer sessions', () => {
    const c = new ExportCursor(); c.accept(snapshot(), 0); c.accept(snapshot({ sequence: 2 }), 1000);
    expect(c.accept(snapshot({ sequence: 3, observationSequence: 2, worldGeneration: 'world-b' }), 2000)).not.toBeNull();
    expect(c.accept(snapshot({ sequence: 4, observationSequence: 3 }), 3000)).toBeNull();
    expect(c.accept(snapshot({ sessionId: 'session-b' }), 4000)).toBeNull();
    expect(c.accept(snapshot({ sessionId: 'session-b', sequence: 2 }), 5000)).not.toBeNull();
    expect(c.accept(snapshot({ sequence: 9, observationSequence: 9 }), 6000)).toBeNull();
  });
  it('keeps the previous session through a rebuilt-HUD handoff until the new session advances', () => {
    const c = new ExportCursor(); c.accept(snapshot(), 0);
    expect(c.accept(snapshot({ sequence: 2 }), 1000)).toMatchObject({ sessionId: 'session-a', sequence: 2 });
    // The first document of a new session is only a baseline; the old evidence stays in force.
    expect(c.accept(snapshot({ sessionId: 'session-b' }), 2000)).toMatchObject({ sessionId: 'session-a', sequence: 2 });
    expect(c.accept(null, 2500)).toMatchObject({ sessionId: 'session-a' });
    expect(c.accept(snapshot({ sessionId: 'session-b' }), 3000)).toMatchObject({ sessionId: 'session-a' });
    expect(c.accept(snapshot({ sessionId: 'session-b', sequence: 2 }), 4000)).toMatchObject({ sessionId: 'session-b', sequence: 2 });
    // The replaced session is retired for good.
    expect(c.accept(snapshot({ sequence: 3 }), 5000)).toBeNull();
    expect(c.inactiveReason(5000)).toBe('invalid_export');
  });
  it('bounds the handoff by five seconds and by the evidence deadline of the previous session', () => {
    const slow = new ExportCursor(); slow.accept(snapshot(), 0); slow.accept(snapshot({ sequence: 2 }), 1000);
    expect(slow.accept(snapshot({ sessionId: 'session-b' }), 2000)).not.toBeNull();
    expect(slow.current(6999)).toMatchObject({ sessionId: 'session-a' });
    expect(slow.current(7000)).toBeNull();
    expect(slow.inactiveReason(7000)).toBe('invalid_export');
    // A new session that advances only after the handoff ended still attaches on its own.
    expect(slow.accept(snapshot({ sessionId: 'session-b', sequence: 2 }), 8000)).toMatchObject({ sessionId: 'session-b' });

    const aged = new ExportCursor(); aged.accept(snapshot(), 0);
    aged.accept(snapshot({ sequence: 2, observationSequence: 2, observationAgeMs: 28000 }), 1000);
    expect(aged.accept(snapshot({ sessionId: 'session-b' }), 2000)).not.toBeNull();
    expect(aged.current(2999)).not.toBeNull();
    expect(aged.current(3000)).toBeNull();

    const stalled = new ExportCursor(); stalled.accept(snapshot(), 0); stalled.accept(snapshot({ sequence: 2 }), 1000);
    expect(stalled.accept(snapshot({ sessionId: 'session-b' }), 29000)).not.toBeNull();
    expect(stalled.current(29999)).not.toBeNull();
    expect(stalled.current(30000)).toBeNull();
  });
  it('gives no handoff to a new session that is inactive, holding, nameless, invalid or was not preceded by a live one', () => {
    const live = () => { const c = new ExportCursor(); c.accept(snapshot(), 0); c.accept(snapshot({ sequence: 2 }), 1000); return c; };
    let c = live();
    expect(c.accept(snapshot({ sessionId: 'session-b', state: 'inactive', ownName: '', names: [] }), 2000)).toBeNull();
    expect(c.inactiveReason(2000)).toBe('explicit_inactive');
    c = live();
    expect(c.accept(snapshot({ sessionId: 'session-b', state: 'holding' }), 2000)).toBeNull();
    c = live();
    expect(c.accept(snapshot({ sessionId: 'session-b', ownName: ' ' }), 2000)).toBeNull();
    // The old session's own inactive document is still an immediate leave.
    c = live();
    expect(c.accept(snapshot({ sequence: 3, state: 'inactive' }), 2000)).toBeNull();
    expect(c.accept(snapshot({ sessionId: 'session-b' }), 3000)).toBeNull();
    // A handoff ends at once when the new session goes inactive, holds, or the old writer returns.
    c = live(); c.accept(snapshot({ sessionId: 'session-b' }), 2000);
    expect(c.accept(snapshot({ sessionId: 'session-b', sequence: 2, state: 'inactive' }), 3000)).toBeNull();
    expect(c.inactiveReason(3000)).toBe('explicit_inactive');
    c = live(); c.accept(snapshot({ sessionId: 'session-b' }), 2000);
    expect(c.accept(snapshot({ sessionId: 'session-b', sequence: 2, state: 'holding' }), 3000)).toBeNull();
    c = live(); c.accept(snapshot({ sessionId: 'session-b' }), 2000);
    expect(c.accept(snapshot({ sequence: 3 }), 3000)).toBeNull();
    expect(c.current(3000)).toBeNull();
    c = live(); c.accept(snapshot({ sessionId: 'session-b' }), 2000);
    expect(c.accept(snapshot({ sessionId: 'session-b', names: ['Other'] }), 3000)).toBeNull();
    c = live(); c.accept(snapshot({ sessionId: 'session-b', sequence: 5 }), 2000);
    expect(c.accept(snapshot({ sessionId: 'session-b', sequence: 4 }), 3000)).toBeNull();
    expect(c.current(3000)).toBeNull();
    c = live(); c.accept(snapshot({ sessionId: 'session-b' }), 2000);
    expect(c.accept(snapshot({ sessionId: 'session-b', sequence: 2, names: ['Other'] }), 3000)).toBeNull();
    expect(c.current(3000)).toBeNull();
    // A third session during a handoff does not chain it.
    c = live(); c.accept(snapshot({ sessionId: 'session-b' }), 2000);
    expect(c.accept(snapshot({ sessionId: 'session-c' }), 3000)).toBeNull();
    // An expired previous session has nothing to hand off.
    c = live();
    expect(c.accept(snapshot({ sessionId: 'session-b' }), 31000)).toBeNull();
  });
  it('accounts for time spent awaiting a read before accepting newer evidence', () => {
    const c = new ExportCursor(); c.accept(snapshot(), 0);
    expect(c.accept(snapshot({ sequence: 2, observationSequence: 2 }), 32000, 1000)).toBeNull();
  });
});

describe('bounded asynchronous watcher lifecycle', () => {
  it('does not leave the room for a transient export replacement gap', async () => {
    vi.useFakeTimers(); vi.setSystemTime(0);
    let value = snapshot();
    const onSnapshot = vi.fn(), onInactive = vi.fn();
    const watcher = watchExports({ environment: 'dev',
      discover: async () => [{ root: '/game', relative: 'x.json', provider: 'zfe' }],
      read: async () => value ? JSON.stringify(value) : null, onSnapshot, onInactive });
    await vi.advanceTimersByTimeAsync(1000);
    value = snapshot({ sequence: 2 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(onSnapshot).toHaveBeenCalledOnce();
    value = null;
    await vi.advanceTimersByTimeAsync(3000);
    expect(onInactive).not.toHaveBeenCalled();
    value = snapshot({ sequence: 3 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(onSnapshot).toHaveBeenCalledTimes(2);
    expect(onInactive).not.toHaveBeenCalled();
    watcher.stop();
  });
  it('keeps an established room through a 20-second raid HUD reconstruction and resumes in place', async () => {
    vi.useFakeTimers(); vi.setSystemTime(0);
    let value = snapshot();
    const onSnapshot = vi.fn(), onInactive = vi.fn();
    const watcher = watchExports({ environment: 'dev',
      discover: async () => [{ root: '/game', relative: 'x.json', provider: 'zfe' }],
      read: async () => value ? JSON.stringify(value) : null, onSnapshot, onInactive });
    await vi.advanceTimersByTimeAsync(1000);
    value = snapshot({ sequence: 2, observationAgeMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(onSnapshot).toHaveBeenCalledOnce();
    value = null;
    await vi.advanceTimersByTimeAsync(20000);
    expect(onInactive).not.toHaveBeenCalled();
    value = snapshot({ sequence: 3, observationAgeMs: 22000 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(onSnapshot).toHaveBeenCalledTimes(2);
    expect(onInactive).not.toHaveBeenCalled();
    watcher.stop();
  });
  it('publishes a rebuilt-HUD session without leaving, and leaves when the new session never advances', async () => {
    vi.useFakeTimers(); vi.setSystemTime(0);
    let value = snapshot();
    const onSnapshot = vi.fn(), onInactive = vi.fn();
    const watcher = watchExports({ environment: 'dev',
      discover: async () => [{ root: '/game', relative: 'x.json', provider: 'zfe' }],
      read: async () => value ? JSON.stringify(value) : null, onSnapshot, onInactive });
    await vi.advanceTimersByTimeAsync(1000);
    value = snapshot({ sequence: 2 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(onSnapshot).toHaveBeenCalledOnce();
    value = snapshot({ sessionId: 'session-b' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(onSnapshot).toHaveBeenCalledOnce();
    expect(onInactive).not.toHaveBeenCalled();
    value = snapshot({ sessionId: 'session-b', sequence: 2 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(onInactive).not.toHaveBeenCalled();
    expect(onSnapshot).toHaveBeenCalledTimes(2);
    expect(onSnapshot.mock.calls[1][0]).toMatchObject({ sessionId: 'session-b', sequence: 2 });
    value = snapshot({ sessionId: 'session-c' });
    await vi.advanceTimersByTimeAsync(4000);
    expect(onInactive).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(onInactive).toHaveBeenCalledOnce();
    expect(onInactive).toHaveBeenCalledWith('invalid_export');
    watcher.stop();
  });
  it('pins non-empty provider paths for the game session instead of relaunching discovery', async () => {
    vi.useFakeTimers(); vi.setSystemTime(0);
    const rows = [{ root: '/game', relative: 'x.json', provider: 'xscal' }];
    const discover = vi.fn().mockResolvedValue(rows);
    const read = vi.fn().mockResolvedValue(null);
    const watcher = watchExports({ environment: 'dev', discover, read,
      onSnapshot: vi.fn(), onInactive: vi.fn() });
    await vi.advanceTimersByTimeAsync(30000);
    expect(discover).toHaveBeenCalledOnce();
    expect(read.mock.calls.length).toBeGreaterThan(20);
    watcher.stop();
  });
  it('handles missing files, prefers an advancing provider, fails closed on two writers, and stops', async () => {
    vi.useFakeTimers(); vi.setSystemTime(0);
    const rows = [{ root: '/game', relative: 'z.json', provider: 'zfe' }, { root: '/game', relative: 'x.json', provider: 'xscal' }];
    let z = null, x = snapshot({ provider: 'xscal' });
    const onSnapshot = vi.fn(), onInactive = vi.fn();
    const watcher = watchExports({ environment: 'dev', discover: async () => rows,
      read: async (_root, rel) => JSON.stringify(rel === 'z.json' ? z : x), onSnapshot, onInactive });
    await vi.advanceTimersByTimeAsync(1000);
    expect(onSnapshot).not.toHaveBeenCalled();
    z = snapshot(); await vi.advanceTimersByTimeAsync(1000);
    z = snapshot({ sequence: 2 }); await vi.advanceTimersByTimeAsync(1000);
    expect(onSnapshot).toHaveBeenCalledTimes(1); // The old xScal file never advanced.
    x = snapshot({ provider: 'xscal', sequence: 2 }); await vi.advanceTimersByTimeAsync(1000);
    expect(onInactive).toHaveBeenCalledOnce();
    watcher.stop(); z = snapshot({ sequence: 3 }); await vi.advanceTimersByTimeAsync(30000);
    expect(onSnapshot).toHaveBeenCalledTimes(1);
  });
  it('retries discovery for game-before-overlay startup and ignores pending reads after stop', async () => {
    vi.useFakeTimers(); vi.setSystemTime(0);
    const discover = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([{ root: '/game', relative: 'z.json', provider: 'zfe' }]);
    let finish;
    const onSnapshot = vi.fn(), read = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    const watcher = watchExports({ environment: 'dev', discover, read, onSnapshot, onInactive: vi.fn() });
    await vi.advanceTimersByTimeAsync(10000);
    expect(discover).toHaveBeenCalledTimes(2); expect(read).toHaveBeenCalledOnce();
    watcher.stop(); finish(JSON.stringify(snapshot())); await vi.advanceTimersByTimeAsync(20000);
    expect(onSnapshot).not.toHaveBeenCalled(); expect(read).toHaveBeenCalledOnce();
  });
  it('expires liveness independently of a stalled read and never overlaps reads', async () => {
    vi.useFakeTimers(); vi.setSystemTime(0);
    let count = 0, finish;
    const onSnapshot = vi.fn(), onInactive = vi.fn();
    const read = vi.fn(async () => {
      count++;
      if (count <= 2) return JSON.stringify(snapshot({ sequence: count }));
      return new Promise(resolve => { finish = resolve; });
    });
    const watcher = watchExports({ environment: 'dev',
      discover: async () => [{ root: '/game', relative: 'z.json', provider: 'zfe' }], read, onSnapshot, onInactive });
    await vi.advanceTimersByTimeAsync(2000);
    expect(onSnapshot).toHaveBeenCalledOnce(); expect(read).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(26000);
    expect(onInactive).not.toHaveBeenCalled(); expect(read).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(2000);
    expect(onInactive).toHaveBeenCalledOnce(); expect(read).toHaveBeenCalledTimes(3);
    watcher.stop(); finish(JSON.stringify(snapshot({ sequence: 3 })));
    await vi.advanceTimersByTimeAsync(1000);
    expect(onSnapshot).toHaveBeenCalledOnce();
  });
});
