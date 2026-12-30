import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/useAuth';
import type {
  Account,
  Attachment,
  AttachmentKind,
  AttachmentOwner,
  Branch,
  ShowroomData,
  ShowroomSettings,
  TableName,
} from '@/types/showroom';
import type { Derived } from '@/lib/showroom/derive';
import { lateFeesDue } from '@/lib/showroom/installments';
import { newId, nowIso, todayStr } from '@/lib/showroom/format';
import { SYNCED_TABLES, TABLE_BY_NAME } from '@/data/schema';
import { applyRows, onDay, openStore, warmPositions, type Store } from '@/data/store';
import { auditChanged } from '@/data/auditLog';
import { blockSnapshot, journalRows, loadData, writeSnapshotIfDue } from '@/data/snapshot';
import { localDb, getMeta, setMeta, type OutboxItem } from '@/data/localDb';
import { CLOUD_ENABLED, checkServer, errorText, fetchRow, fromDbRow, pullAttachments, pullTable, pushOutbox, type ServerState } from '@/data/cloudSync';
import { discardOutboxItem, failedItems, outboxState, queueRows, refetchDone, retryFailed, rowsToRefetch } from '@/data/outbox';
import { dropStoredOnDisk, freshRows, refetchedRows, rowsToRestore } from '@/data/remote';
import { checkAppSwitch } from '@/lib/appControl';
import { pickPcCode, savePcCode, savedPcCode, usedPcCodes } from '@/data/pcCode';
import { BACKUP_APP, backupChunks as makeBackupChunks, backupBlob } from '@/data/backup';
import { createActions, type ActionCtx, type Change, type ShowroomActions } from '@/data/actions';
import { MAIN_BRANCH_ID, defaultAccounts, defaultBranch, emptyData, withDefaults } from '@/data/defaults';
import { loadDemoData as runDemo } from '@/data/demoData';
import { ShowroomContext, ShowroomSyncContext } from './ShowroomContextValue';

export interface SyncState {
  mode: 'local' | 'cloud';
  online: boolean;
  syncing: boolean;
  server: 'checking' | ServerState;
  pending: number;
  failed: number;
  live: boolean;
  lastSyncedAt?: string;
  lastError?: string;
  /** Cloud mode on a new device: nothing downloaded yet. */
  neverSynced: boolean;
}

export interface ShowroomContextValue extends ShowroomActions {
  ready: boolean;
  data: ShowroomData;
  settings: ShowroomSettings;
  derived: Derived;
  syncNow: () => Promise<void>;
  /** The latest data and balances, including changes saved a moment ago (for printing right after saving). */
  fresh: () => { data: ShowroomData; derived: Derived };
  /** Branch new documents are saved under (the user's branch). */
  branchId: string;
  branches: Branch[];
  accounts: Account[];
  /** `localOnly`: just the copy on this device (instant), without asking the cloud first. */
  loadAttachments: (ownerType: AttachmentOwner, ownerId: string, opts?: { localOnly?: boolean }) => Promise<Attachment[]>;
  addAttachment: (input: { ownerType: AttachmentOwner; ownerId: string; kind: AttachmentKind; name: string; mimeType: string; dataUrl: string }) => Promise<Attachment>;
  removeAttachment: (id: string) => Promise<void>;
  /** The backup file, for downloading. */
  exportBackup: () => Promise<Blob>;
  /** The backup text in pieces, for writing to a file as it is made. */
  backupChunks: () => AsyncGenerator<string>;
  /** Adds back what the backup has and this PC does not (or has in an older version). */
  restoreBackup: (json: string) => Promise<{ restored: number; kept: number }>;
  eraseLocalData: () => Promise<void>;
  loadDemoData: () => Promise<void>;
  failedChanges: () => Promise<OutboxItem[]>;
  retryFailedChanges: () => Promise<void>;
  discardFailedChange: (seq: number) => Promise<void>;
}

export interface ShowroomSyncValue {
  sync: SyncState;
  syncNow: () => Promise<void>;
}

type Row = { id: string } & Record<string, unknown>;

const PUSH_EVERY_MS = 15000;
const PULL_EVERY_MS = 60000;
const PULL_EVERY_WHEN_LIVE_MS = 5 * 60000;
const SERVER_CHECK_TTL_MS = 10 * 60000;

export function ShowroomProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const userRef = useRef(user);
  userRef.current = user;
  // Effects follow the signed-in person, not the profile object (which is re-read on token refresh).
  const userId = user?.id;

  // The data and everything worked out from it, always in step with each other.
  const storeRef = useRef<Store | null>(null);
  if (!storeRef.current) storeRef.current = openStore(emptyData(), todayStr());
  const [version, setVersion] = useState(0);
  const [ready, setReady] = useState(false);
  const [today, setToday] = useState(todayStr());
  /** Rows with an unsent change on this device (table:id): downloads do not overwrite them. */
  const pendingKeys = useRef(new Set<string>());
  /** Rows queued while the queue is being counted, so the count does not forget them. */
  const queuedDuringCount = useRef<Set<string> | null>(null);

  const [sync, setSync] = useState<SyncState>({
    mode: CLOUD_ENABLED ? 'cloud' : 'local',
    online: typeof navigator === 'undefined' ? true : navigator.onLine,
    syncing: false,
    server: CLOUD_ENABLED ? 'checking' : 'ready',
    pending: 0,
    failed: 0,
    live: false,
    neverSynced: false,
  });

  // Balances are brought up to date as rows are saved (see applyRows), not worked out here.
  const store = useMemo(() => {
    storeRef.current = onDay(storeRef.current!, todayStr());
    return storeRef.current;
    // `today` ticks over at midnight, which is when due dates have to be judged again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, today]);
  const data = store.data;
  const derived = store.derived;

  const settings = useMemo(() => withDefaults(data.settings.find((s) => s.id === 'store' && !s.isDeleted)), [data.settings]);
  const branches = useMemo(() => data.branches.filter((b) => !b.isDeleted && b.isActive), [data.branches]);
  const accounts = useMemo(() => data.accounts.filter((a) => !a.isDeleted && a.isActive), [data.accounts]);
  const branchId = useMemo(() => {
    if (user?.branchId && branches.some((b) => b.id === user.branchId)) return user.branchId;
    return branches[0]?.id || MAIN_BRANCH_ID;
  }, [user?.branchId, branches]);
  const branchIdRef = useRef(branchId);
  branchIdRef.current = branchId;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // ------------------------------------------------------------------
  // Writing
  // ------------------------------------------------------------------

  const refreshOutboxCounts = useCallback(async () => {
    if (!CLOUD_ENABLED) return;
    const during = new Set<string>();
    queuedDuringCount.current = during;
    let state;
    try {
      state = await outboxState();
    } finally {
      if (queuedDuringCount.current === during) queuedDuringCount.current = null;
    }
    for (const key of during) state.keys.add(key);
    pendingKeys.current = state.keys;
    const { pending, failed, lastError } = state;
    setSync((s) => ({ ...s, pending, failed, lastError: failed ? lastError : s.lastError }));
  }, []);

  /** Marks rows as waiting to upload (after their queue entries were written). Returns how many are new to the queue. */
  const markQueued = useCallback((keys: string[]) => {
    let added = 0;
    for (const key of keys) {
      if (!pendingKeys.current.has(key)) added++;
      pendingKeys.current.add(key);
      queuedDuringCount.current?.add(key);
    }
    return added;
  }, []);

  /**
   * Puts rows into memory and brings the balances up to date for them. Tables kept on disk only
   * (the activity log) are left out. Returns whether anything in memory changed.
   */
  const mergeRows = useCallback((changes: Iterable<[string, Row[]]>) => {
    const inMemory: Array<[string, Row[]]> = [];
    for (const [table, rows] of changes) {
      if (rows.length && !TABLE_BY_NAME[table]?.diskOnly) inMemory.push([table, rows]);
    }
    if (!inMemory.length) return false;
    storeRef.current = applyRows(storeRef.current!, inMemory, todayStr());
    return true;
  }, []);

  const pushTimer = useRef<number | null>(null);
  const runSyncRef = useRef<() => Promise<void>>(async () => {});
  const schedulePush = useCallback((ms = 400) => {
    if (!CLOUD_ENABLED) return;
    if (pushTimer.current) window.clearTimeout(pushTimer.current);
    pushTimer.current = window.setTimeout(() => void runSyncRef.current(), ms);
  }, []);

  const commit = useCallback(
    async (changes: Change[]) => {
      if (!changes.length) return;
      const byTable = new Map<TableName, Row[]>();
      for (const ch of changes) {
        const row = ch.row as unknown as Row;
        if (!byTable.has(ch.table)) byTable.set(ch.table, []);
        byTable.get(ch.table)!.push(row);
      }
      if (mergeRows(byTable)) setVersion((v) => v + 1);

      const tables = [...byTable.keys()].map((t) => localDb.table_(t));
      let queued: string[] = [];
      try {
        await localDb.transaction('rw', [...tables, localDb.outbox, localDb.journal], async () => {
          for (const [table, rows] of byTable) await localDb.table_(table).bulkPut(rows);
          await journalRows(byTable);
          // A row already waiting to upload has its waiting copy replaced, not a second one added.
          if (CLOUD_ENABLED) queued = await queueRows(byTable, (key) => pendingKeys.current.has(key));
        });
      } catch (err) {
        blockSnapshot();
        throw err;
      }
      // Screens reading the activity log from disk read it again now that the entries are there.
      if ([...byTable.keys()].some((t) => TABLE_BY_NAME[t]?.diskOnly)) auditChanged();
      if (CLOUD_ENABLED) {
        const added = markQueued(queued);
        if (added) setSync((s) => ({ ...s, pending: s.pending + added }));
        schedulePush();
      }
    },
    [mergeRows, markQueued, schedulePush]
  );

  const redraw = useCallback(() => setVersion((v) => v + 1), []);
  /**
   * Downloaded rows of one or more tables, applied together: the balances are brought up to date
   * once, and the rows are written in one go. Rows this device already has unchanged, or has its
   * own unsent change to, are skipped. Returns whether anything in memory changed (the caller
   * redraws the screens).
   */
  const applyRemote = useCallback(
    async (incoming: Array<[string, Row[]]>) => {
      const isPending = (key: string) => pendingKeys.current.has(key);
      const fresh: Array<[string, Row[]]> = [];
      for (const [table, rows] of incoming) {
        const diskOnly = !!TABLE_BY_NAME[table]?.diskOnly;
        let list = freshRows(storeRef.current!, table, rows, isPending, diskOnly);
        if (diskOnly) list = await dropStoredOnDisk(table, list);
        if (list.length) fresh.push([table, list]);
      }
      if (!fresh.length) return false;
      const changed = mergeRows(fresh);
      try {
        await localDb.transaction('rw', [...fresh.map(([t]) => localDb.table_(t)), localDb.journal], async () => {
          for (const [table, rows] of fresh) await localDb.table_(table).bulkPut(rows);
          await journalRows(fresh);
        });
      } catch (err) {
        blockSnapshot();
        throw err;
      }
      if (fresh.some(([t]) => TABLE_BY_NAME[t]?.diskOnly)) auditChanged();
      return changed;
    },
    [mergeRows]
  );

  // ------------------------------------------------------------------
  // Loading and defaults
  // ------------------------------------------------------------------

  /** Writes the quick-start copy in the background when one is due (see snapshot.ts). */
  const unmounted = useRef(false);
  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
    };
  }, []);
  const saveQuickStart = useCallback(async () => {
    const idle = () =>
      new Promise<void>((res) => {
        if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(() => res(), { timeout: 5000 });
        else window.setTimeout(res, 50);
      });
    await writeSnapshotIfDue(() => storeRef.current!.data, idle, () => unmounted.current);
  }, []);

  const ensureDefaults = useCallback(async () => {
    const d = storeRef.current!.data;
    const changes: Change[] = [];
    if (!d.branches.length) changes.push({ table: 'branches', row: defaultBranch() });
    if (!d.accounts.length) for (const a of defaultAccounts()) changes.push({ table: 'accounts', row: a });
    if (changes.length) await commit(changes);
  }, [commit]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // Quick-start copy plus the rows saved since; the tables row by row when there is none.
      const loaded = await loadData();
      if (cancelled) return;
      storeRef.current = openStore(loaded, todayStr());
      setVersion((v) => v + 1);
      // Where each row sits is worked out while the app is idle, one table at a time, so the first save does not wait for it.
      const idle = (fn: () => void) =>
        typeof window.requestIdleCallback === 'function' ? window.requestIdleCallback(fn, { timeout: 2000 }) : window.setTimeout(fn, 50);
      const warm = () => {
        if (!cancelled && storeRef.current && warmPositions(storeRef.current)) idle(warm);
        else if (!cancelled) void saveQuickStart();
      };
      idle(warm);
      await refreshOutboxCounts();
      if (!CLOUD_ENABLED) {
        await ensureDefaults();
      } else {
        const synced = await getMeta<boolean>('everSynced');
        setSync((s) => ({ ...s, neverSynced: !synced }));
      }
      setReady(true);
    })().catch((err) => {
      console.error('Could not open the local database', err);
      toast.error('Could not open the data on this device. Close other copies of the app and reload.');
      setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [ensureDefaults, refreshOutboxCounts, saveQuickStart]);

  // Day changes at midnight: installments become due/overdue.
  useEffect(() => {
    const t = window.setInterval(() => setToday(todayStr()), 60000);
    return () => window.clearInterval(t);
  }, []);

  // ------------------------------------------------------------------
  // Cloud sync
  // ------------------------------------------------------------------

  const syncing = useRef(false);
  const serverOkAt = useRef(0);
  const lastPull = useRef(0);
  const liveRef = useRef(false);

  // Live updates from other PCs are gathered for a moment and applied together (one balance update
  // and one disk write per burst, not per row). While a pull runs they wait for it, so an older
  // copy from the pull never replaces a newer live one.
  const pulling = useRef(false);
  const liveRows = useRef(new Map<string, Map<string, Row>>());
  const liveTimer = useRef<number | null>(null);
  const flushLive = useCallback(() => {
    if (liveTimer.current) window.clearTimeout(liveTimer.current);
    liveTimer.current = null;
    if (pulling.current || !liveRows.current.size) return;
    const batch = [...liveRows.current].map(([table, rows]) => [table, [...rows.values()]] as [string, Row[]]);
    liveRows.current = new Map();
    applyRemote(batch)
      .then((changed) => changed && redraw())
      .catch((err) => console.warn('Live update not applied', err));
  }, [applyRemote, redraw]);

  /** Rows whose refused change was discarded go back to the cloud's copy (see outbox.ts). */
  const refetchDiscarded = useCallback(async () => {
    const keys = await rowsToRefetch();
    if (!keys.length) return;
    const got = await refetchedRows(storeRef.current!, keys, (k) => pendingKeys.current.has(k), (t, id) => fetchRow(t, id) as Promise<Row | undefined>, nowIso());
    if (got.rows.length && (await applyRemote(got.rows))) redraw();
    await refetchDone(got.done);
    if (got.error) throw got.error;
  }, [applyRemote, redraw]);

  const runSync = useCallback(async () => {
    if (!CLOUD_ENABLED || !userRef.current || syncing.current) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setSync((s) => ({ ...s, online: false }));
      return;
    }
    syncing.current = true;
    setSync((s) => (s.syncing && s.online ? s : { ...s, syncing: true, online: true }));
    try {
      const cached = serverOkAt.current > 0 && Date.now() - serverOkAt.current < SERVER_CHECK_TTL_MS;
      const server: ServerState = cached ? 'ready' : await checkServer();
      if (server !== 'ready') serverOkAt.current = 0;
      else if (!cached) serverOkAt.current = Date.now();
      setSync((s) => (s.server === server ? s : { ...s, server }));
      if (server !== 'ready') return;
      // While the vendor has the system turned off the database shows nothing: a download would
      // look like an empty cloud, and re-reading a discarded row like a deleted one. Wait until it
      // is on again (the sign-out follows from the same reading, see AuthContext).
      if (!(await checkAppSwitch(20000)).enabled) return;

      const pushed = await pushOutbox();
      if (pushed.offline) {
        setSync((s) => ({ ...s, lastError: pushed.lastError }));
        return;
      }
      await refreshOutboxCounts();
      await refetchDiscarded();

      const pullDue = Date.now() - lastPull.current > (liveRef.current ? PULL_EVERY_WHEN_LIVE_MS : PULL_EVERY_MS);
      if (pullDue) {
        pulling.current = true;
        try {
          const cursors = await Promise.all(SYNCED_TABLES.map((t) => getMeta<string>(`pulled:${t}`)));
          const results = await Promise.allSettled(SYNCED_TABLES.map((t, i) => pullTable(t, cursors[i])));
          // Tables that came down are applied together, even if another one failed.
          const got: Array<[string, Row[]]> = [];
          results.forEach((r, i) => {
            if (r.status === 'fulfilled') got.push([SYNCED_TABLES[i], r.value.rows as Row[]]);
          });
          if (await applyRemote(got)) redraw();
          // Each table's place moves on only once its rows are on disk.
          await Promise.all(
            results.map((r, i) => {
              const max = r.status === 'fulfilled' ? r.value.maxUpdatedAt : undefined;
              return max && max !== cursors[i] ? setMeta(`pulled:${SYNCED_TABLES[i]}`, max) : undefined;
            })
          );
          const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
          if (failed) throw failed.reason;
        } finally {
          pulling.current = false;
          flushLive();
        }
        lastPull.current = Date.now();
        await setMeta('everSynced', true);
        await ensureDefaults();
        // A large download (a new PC) is written into the quick-start copy for the next opening.
        void saveQuickStart();
      }
      setSync((s) => ({ ...s, lastSyncedAt: nowIso(), neverSynced: false, lastError: s.failed ? s.lastError : undefined }));
    } catch (err) {
      setSync((s) => ({ ...s, lastError: errorText(err) }));
    } finally {
      syncing.current = false;
      setSync((s) => ({ ...s, syncing: false }));
    }
  }, [applyRemote, ensureDefaults, refreshOutboxCounts, refetchDiscarded, redraw, flushLive, saveQuickStart]);
  runSyncRef.current = runSync;

  const syncNow = useCallback(async () => {
    lastPull.current = 0;
    await runSync();
  }, [runSync]);

  useEffect(() => {
    if (!CLOUD_ENABLED || !ready || !userId) return;
    void runSync();
    const push = window.setInterval(() => {
      if (pendingKeys.current.size) void runSync();
    }, PUSH_EVERY_MS);
    const pull = window.setInterval(() => void runSync(), PULL_EVERY_MS);
    const onOnline = () => {
      setSync((s) => (s.online ? s : { ...s, online: true }));
      void syncNow();
    };
    const onOffline = () => setSync((s) => ({ ...s, online: false, live: false }));
    const onVisible = () => {
      if (document.visibilityState === 'visible') void runSync();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(push);
      window.clearInterval(pull);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ready, userId, runSync, syncNow]);

  // Live updates from other PCs.
  useEffect(() => {
    if (!CLOUD_ENABLED || !ready || !userId || sync.server !== 'ready') return;
    const synced = new Set(SYNCED_TABLES);
    const channel: RealtimeChannel = supabase
      .channel('showroom-live')
      .on('postgres_changes', { event: '*', schema: 'public' }, (payload) => {
        const table = payload.table;
        const row = payload.new as Record<string, unknown> | undefined;
        if (!synced.has(table) || !row || !row.id) return;
        const r = fromDbRow(table, row) as Row;
        let rows = liveRows.current.get(table);
        if (!rows) liveRows.current.set(table, (rows = new Map()));
        rows.set(r.id, r);
        if (!liveTimer.current) liveTimer.current = window.setTimeout(flushLive, 250);
      })
      .subscribe((status) => {
        const live = status === 'SUBSCRIBED';
        liveRef.current = live;
        setSync((s) => (s.live === live ? s : { ...s, live }));
      });
    return () => {
      liveRef.current = false;
      if (liveTimer.current) window.clearTimeout(liveTimer.current);
      liveTimer.current = null;
      liveRows.current = new Map();
      void supabase.removeChannel(channel);
    };
  }, [ready, userId, sync.server, flushLive]);

  // ------------------------------------------------------------------
  // Actions
  // ------------------------------------------------------------------

  // This PC's letter in document numbers (cloud mode): picked once, from the letters no other PC uses.
  const neverSyncedRef = useRef(false);
  neverSyncedRef.current = sync.neverSynced;
  const pcCode = useCallback(() => {
    if (!CLOUD_ENABLED) return '';
    let code = savedPcCode();
    if (!code) {
      code = pickPcCode(usedPcCodes(storeRef.current!.derived.docMax), neverSyncedRef.current);
      savePcCode(code);
    }
    return code;
  }, []);

  const fresh = useCallback(() => {
    storeRef.current = onDay(storeRef.current!, todayStr());
    return storeRef.current;
  }, []);

  const actions = useMemo(() => {
    const ctx: ActionCtx = {
      data: () => storeRef.current!.data,
      derived: () => fresh().derived,
      settings: () => settingsRef.current,
      actor: () => {
        const u = userRef.current;
        return { userId: u?.id || 'unknown', userName: u?.fullName || u?.email || 'Unknown', role: u?.role || 'salesperson' };
      },
      branchId: () => branchIdRef.current,
      pcCode,
      commit,
    };
    return createActions(ctx);
  }, [commit, fresh, pcCode]);

  // Late fees: charged once per overdue installment (same result on every PC).
  const chargingFees = useRef(false);
  useEffect(() => {
    if (!ready || chargingFees.current) return;
    const due = lateFeesDue(derived, today);
    if (!due.length) return;
    chargingFees.current = true;
    const changes: Change[] = due
      .map((f) => {
        const inst = derived.openInstallments.get(f.id);
        return inst ? { table: 'installments' as const, row: { ...inst, ...f, updatedAt: nowIso() } } : null;
      })
      .filter((c): c is Change<'installments'> => !!c);
    void commit(changes).finally(() => {
      chargingFees.current = false;
    });
  }, [ready, derived, today, commit]);

  // ------------------------------------------------------------------
  // Attachments (photos, CNIC, documents)
  // ------------------------------------------------------------------

  const loadAttachments = useCallback(async (ownerType: AttachmentOwner, ownerId: string, opts?: { localOnly?: boolean }) => {
    const table = localDb.table_('attachments');
    if (CLOUD_ENABLED && navigator.onLine && !opts?.localOnly) {
      try {
        const remote = await pullAttachments(ownerType, ownerId);
        const fresh = remote.filter((r) => !pendingKeys.current.has(`attachments:${r.id}`));
        if (fresh.length) await table.bulkPut(fresh as Row[]);
      } catch {
        /* offline or not set up: the local copy is shown */
      }
    }
    const rows = (await table.where('[ownerType+ownerId]').equals([ownerType, ownerId]).toArray()) as unknown as Attachment[];
    return rows.filter((r) => !r.isDeleted).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }, []);

  const saveAttachmentRow = useCallback(
    async (row: Attachment) => {
      let queued: string[] = [];
      await localDb.transaction('rw', [localDb.table_('attachments'), localDb.outbox], async () => {
        await localDb.table_('attachments').put(row as unknown as Row);
        if (CLOUD_ENABLED) queued = await queueRows([['attachments', [row as unknown as Row]]], (key) => pendingKeys.current.has(key));
      });
      if (CLOUD_ENABLED) {
        const added = markQueued(queued);
        if (added) setSync((s) => ({ ...s, pending: s.pending + added }));
        schedulePush();
      }
    },
    [markQueued, schedulePush]
  );

  const addAttachment = useCallback<ShowroomContextValue['addAttachment']>(
    async (input) => {
      const t = nowIso();
      const row: Attachment = { ...input, id: newId(), createdAt: t, updatedAt: t };
      await saveAttachmentRow(row);
      return row;
    },
    [saveAttachmentRow]
  );

  const removeAttachment = useCallback(
    async (id: string) => {
      const row = (await localDb.table_('attachments').get(id)) as unknown as Attachment | undefined;
      if (!row) return;
      await saveAttachmentRow({ ...row, isDeleted: true, updatedAt: nowIso() });
    },
    [saveAttachmentRow]
  );

  // ------------------------------------------------------------------
  // Backup, restore, demo data
  // ------------------------------------------------------------------

  // The backup is made a piece at a time; between pieces the screen handles key presses and
  // redraws (see data/backup.ts). A message, not an idle callback or timer: those wait up to a
  // second each when the window is minimised, which made a large backup take minutes.
  const backupChunks = useCallback(() => {
    const pause = () =>
      new Promise<void>((res) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
          channel.port1.close();
          res();
        };
        channel.port2.postMessage(null);
      });
    return makeBackupChunks(storeRef.current!.data, pause, nowIso());
  }, []);
  const exportBackup = useCallback(() => backupBlob(backupChunks()), [backupChunks]);

  const restoreBackup = useCallback(
    async (json: string) => {
      if (userRef.current?.role !== 'admin') throw new Error('Only the Admin can restore a backup.');
      let parsed: { app?: string; data?: Record<string, Row[]> };
      try {
        parsed = JSON.parse(json);
      } catch {
        throw new Error('This file is not a showroom backup.');
      }
      if (parsed.app !== BACKUP_APP || !parsed.data) throw new Error('This file is not a showroom backup.');
      // Only rows missing here, or newer in the backup: work done after the backup is never undone.
      const changes: Change[] = [];
      let restored = 0;
      let kept = 0;
      for (const t of SYNCED_TABLES) {
        const picked = await rowsToRestore(storeRef.current!, t, parsed.data[t] || [], !TABLE_BY_NAME[t]?.diskOnly);
        for (const row of picked.rows) changes.push({ table: t as TableName, row: row as never });
        restored += picked.rows.length;
        kept += picked.kept;
      }
      if (changes.length) await commit(changes);
      // Photos and documents: all in one go, not one save each.
      const photos = await rowsToRestore(storeRef.current!, 'attachments', (parsed.data.attachments || []) as Row[], false);
      kept += photos.kept;
      if (photos.rows.length) {
        let queued: string[] = [];
        await localDb.transaction('rw', [localDb.table_('attachments'), localDb.outbox], async () => {
          await localDb.table_('attachments').bulkPut(photos.rows);
          if (CLOUD_ENABLED) queued = await queueRows([['attachments', photos.rows]], (key) => pendingKeys.current.has(key));
        });
        if (CLOUD_ENABLED) {
          const added = markQueued(queued);
          if (added) setSync((s) => ({ ...s, pending: s.pending + added }));
          schedulePush();
        }
      }
      // A large restore goes into the quick-start copy now, not at the next opening (which would be slow).
      if (changes.length) void saveQuickStart();
      return { restored: restored + photos.rows.length, kept };
    },
    [commit, markQueued, schedulePush, saveQuickStart]
  );

  const eraseLocalData = useCallback(async () => {
    if (CLOUD_ENABLED) throw new Error('Data is kept in the cloud database: it cannot be erased from here.');
    await localDb.transaction('rw', localDb.tables, async () => {
      for (const t of localDb.tables) await t.clear();
    });
    storeRef.current = openStore(emptyData(), todayStr());
    auditChanged();
    setVersion((v) => v + 1);
    await ensureDefaults();
  }, [ensureDefaults]);

  const loadDemoData = useCallback(async () => {
    await runDemo(actions, () => storeRef.current!.data, () => fresh().derived);
  }, [actions, fresh]);

  const failedChanges = useCallback(() => failedItems(), []);
  const retryFailedChanges = useCallback(async () => {
    await retryFailed();
    await refreshOutboxCounts();
    await syncNow();
  }, [refreshOutboxCounts, syncNow]);
  const discardFailedChange = useCallback(
    async (seq: number) => {
      await discardOutboxItem(seq);
      await refreshOutboxCounts();
    },
    [refreshOutboxCounts]
  );

  const value = useMemo<ShowroomContextValue>(() => ({
    ...actions,
    ready,
    data,
    settings,
    derived,
    syncNow,
    fresh,
    branchId,
    branches,
    accounts,
    loadAttachments,
    addAttachment,
    removeAttachment,
    exportBackup,
    backupChunks,
    restoreBackup,
    eraseLocalData,
    loadDemoData,
    failedChanges,
    retryFailedChanges,
    discardFailedChange,
  }), [actions, ready, data, settings, derived, syncNow, fresh, branchId, branches, accounts, loadAttachments, addAttachment, removeAttachment, exportBackup, backupChunks, restoreBackup, eraseLocalData, loadDemoData, failedChanges, retryFailedChanges, discardFailedChange]);

  const syncValue = useMemo<ShowroomSyncValue>(() => ({ sync, syncNow }), [sync, syncNow]);

  return (
    <ShowroomContext.Provider value={value}>
      <ShowroomSyncContext.Provider value={syncValue}>{children}</ShowroomSyncContext.Provider>
    </ShowroomContext.Provider>
  );
}
