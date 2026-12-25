import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DETAIL_PROMPTS } from './data/prompts';
import { buildDemoItems } from './data/demoData';
import { fetchFirstCoverUrl, isSafeHttpUrl, searchCovers } from './lib/coverSearch';
import {
  deleteRowsFromSupabase,
  ensureValidSession,
  mergePulledItems,
  pullFromSupabase,
  pushToSupabase,
  signInSupabase,
  signUpSupabase,
} from './lib/supabaseSync';
import type {
  ApiKeys,
  CoverSearchResult,
  FormatDef,
  MediaItem,
  MediaLog,
  MediaStatus,
  MediaType,
  PeriodId,
  PromptDeckState,
  PromptDraw,
  PendingDeletes,
  SupabaseConfig,
  SyncedIds,
  SyncState,
  TabId,
  ThemeDef,
  ThemeId,
} from './types';

declare global {
  interface Window {
    __atToast?: number;
  }
}

const STORAGE_ITEMS = 'aftertaste_items_v1';
const STORAGE_SEEDED = 'aftertaste_demo_seeded_v1';
const STORAGE_THEME = 'aftertaste_theme_v5';
const STORAGE_DECK = 'aftertaste_prompt_deck_v1';
const STORAGE_KEYS = 'aftertaste_api_keys_v1';
const STORAGE_SB = 'aftertaste_supabase_v1';
const STORAGE_PENDING_DELETES = 'aftertaste_pending_deletes_v1';
const STORAGE_SYNCED_IDS = 'aftertaste_synced_ids_v1';

const THEMES: readonly ThemeDef[] = [
  { id: 'pine', name: 'Pine Catalog', sub: 'Тёмная · хвоя и мята', bg: '#101413', ac: '#74d8ae' },
  { id: 'alabaster', name: 'Alabaster Zine', sub: 'Светлая · бумага и коралл', bg: '#f6f6f4', ac: '#d94b5e' },
  { id: 'obsidian', name: 'Obsidian Coral', sub: 'Тёмная · уголь и коралл', bg: '#0f1012', ac: '#f06e8a' },
  { id: 'moss', name: 'Moss & Chalk', sub: 'Тёмная · мох и шалфей', bg: '#111613', ac: '#97c9a6' },
  { id: 'teal', name: 'Teal Night', sub: 'Тёмная · бирюзовый сланец', bg: '#0c1415', ac: '#5cc5c9' },
  { id: 'vermilion', name: 'Ink & Vermilion', sub: 'Тёмная · кармин', bg: '#0d0d0d', ac: '#e05252' },
  { id: 'paperpine', name: 'Paper & Pine', sub: 'Светлая · бумага и хвоя', bg: '#f2f4f2', ac: '#2d6a4f' },
  { id: 'rosequartz', name: 'Rose Quartz Night', sub: 'Тёмная · пыльная роза', bg: '#131012', ac: '#e58ca5' },
  { id: 'acid', name: 'Acid Mono', sub: 'Тёмная · графит и лайм', bg: '#111211', ac: '#b8df6e' },
  { id: 'gallerygray', name: 'Gallery Gray', sub: 'Светлая · серый и графит', bg: '#ecece9', ac: '#171717' },
];

const FORMATS: Record<MediaType, FormatDef> = {
  album: { label: 'Альбом', plural: 'Альбомы', code: 'АЛЬБОМ', primary: true },
  film: { label: 'Фильм', plural: 'Фильмы', code: 'КИНО', primary: true },
  game: { label: 'Игра', plural: 'Игры', code: 'ИГРЫ', primary: true },
  anime: { label: 'Аниме', plural: 'Аниме', code: 'АНИМЕ', primary: true },
  series: { label: 'Сериал', plural: 'Сериалы', code: 'СЕРИАЛ', primary: false },
  book: { label: 'Книга', plural: 'Книги', code: 'КНИГИ', primary: false },
};

const FORMAT_KEYS = Object.keys(FORMATS) as MediaType[];
const SECONDARY_FORMATS: MediaType[] = ['series', 'book'];

function safeGet<T>(k: string, fb: T): T {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : fb;
  } catch {
    return fb;
  }
}

function safeSet(k: string, v: unknown): void {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    // ignore storage errors
  }
}

const uid = (p = 'id'): string => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const todayISO = (): string => new Date().toISOString().slice(0, 10);
const resolveLogRatings = (
  logs: MediaLog[],
  legacyItemRating: number | null,
): { byLogId: Record<string, number | null>; latest: number | null } => {
  const ordered = [...(logs || [])]
    .map((lg, idx) => ({ lg, idx }))
    .sort((a, b) => {
      const dc = (a.lg.date || '').localeCompare(b.lg.date || '');
      if (dc !== 0) return dc;
      const ic = (a.lg.id || '').localeCompare(b.lg.id || '');
      return ic !== 0 ? ic : a.idx - b.idx;
    })
    .map((x) => x.lg);
  const byLogId: Record<string, number | null> = {};
  const anyExplicit = ordered.some((lg) => lg.rating != null);
  if (!anyExplicit) {
    ordered.forEach((lg) => {
      byLogId[lg.id] = legacyItemRating ?? null;
    });
    return { byLogId, latest: legacyItemRating ?? null };
  }
  let prevRating: number | null = null;
  for (const lg of ordered) {
    if (lg.rating != null) {
      prevRating = Number(lg.rating);
    }
    byLogId[lg.id] = prevRating;
  }
  return { byLogId, latest: prevRating };
};

const computeEffectiveRating = (logs: MediaLog[], fallbackRating: number | null): number | null =>
  resolveLogRatings(logs, fallbackRating).latest;

const countWords = (s: string | undefined): number => (s && s.trim() ? s.trim().split(/\s+/).length : 0);
const fmtDate = (iso: string): string => {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return d && m && y ? `${d}.${m}.${y}` : iso;
};

function shuffle<T>(arr: T[]): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function drawNextPrompt(): PromptDraw {
  const total = DETAIL_PROMPTS.length;
  let deck = safeGet<PromptDeckState | null>(STORAGE_DECK, null);
  if (!deck || !Array.isArray(deck.order) || deck.order.length !== total || deck.pos >= total) {
    deck = { order: shuffle(Array.from({ length: total }, (_, i) => i)), pos: 0 };
  }
  const idx = deck.order[deck.pos];
  const posAfter = deck.pos + 1;
  safeSet(STORAGE_DECK, { order: deck.order, pos: posAfter });
  return { text: DETAIL_PROMPTS[idx], seen: posAfter, total };
}

interface CoverProps {
  item: MediaItem;
}

function Cover({ item }: CoverProps) {
  const [broken, setBroken] = useState(false);
  const valid = isSafeHttpUrl(item.cover_url) && !broken;
  return (
    <div className="cover-frame">
      {valid ? (
        <img
          className="cover-img"
          src={item.cover_url}
          alt={item.title}
          loading="lazy"
          onError={() => setBroken(true)}
        />
      ) : (
        <div className="cover-fallback">
          <div className="cover-fallback-title">{item.title}</div>
          {item.creator ? <div className="cover-fallback-creator">{item.creator}</div> : null}
        </div>
      )}
    </div>
  );
}

interface ModalProps {
  title: string;
  onClose: () => void;
  lg?: boolean;
  children: React.ReactNode;
}

function Modal({ title, onClose, lg = false, children }: ModalProps) {
  const downOnBackdrop = useRef(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="backdrop"
      onPointerDown={(e) => {
        downOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (downOnBackdrop.current && e.target === e.currentTarget) onClose();
        downOnBackdrop.current = false;
      }}
    >
      <div className={`modal ${lg ? 'modal-lg' : ''}`} role="dialog" aria-modal="true">
        <div className="modal-head">
          <div className="modal-title">{title}</div>
          <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Закрыть">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

interface NoteWithItem extends MediaLog {
  item: MediaItem;
}

export default function App() {
  const [items, setItems] = useState<MediaItem[]>(() => {
    const saved = safeGet<MediaItem[] | null>(STORAGE_ITEMS, null);
    if (Array.isArray(saved)) return saved;
    if (!safeGet<boolean>(STORAGE_SEEDED, false)) {
      const demo = buildDemoItems();
      safeSet(STORAGE_SEEDED, true);
      safeSet(STORAGE_ITEMS, demo);
      return demo;
    }
    return [];
  });
  const [theme, setTheme] = useState<ThemeId>(() => {
    const saved = safeGet<string>(STORAGE_THEME, 'pine');
    return THEMES.some((t) => t.id === saved) ? (saved as ThemeId) : 'pine';
  });
  const [tab, setTab] = useState<TabId>('shelf');
  const [formatFilter, setFormatFilter] = useState<MediaType | 'all'>('all');
  const [noteFormatFilter, setNoteFormatFilter] = useState<MediaType | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<MediaStatus | 'all'>('all');
  const [period, setPeriod] = useState<PeriodId>('all');
  const [dateFrom, setDateFrom] = useState('2026-10-01');
  const [dateTo, setDateTo] = useState(todayISO());
  const [query, setQuery] = useState('');
  const [noteQuery, setNoteQuery] = useState('');
  const [moreOpen, setMoreOpen] = useState(false);
  const [noteMoreOpen, setNoteMoreOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [addOpen, setAddOpen] = useState(false);
  const [quickNoteOpen, setQuickNoteOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [confirmClearDemo, setConfirmClearDemo] = useState(false);
  const [toast, setToast] = useState('');
  const [expandedNotes, setExpandedNotes] = useState<Record<string, boolean>>({});

  const [apiKeys, setApiKeys] = useState<ApiKeys>(() => safeGet<ApiKeys>(STORAGE_KEYS, { tmdb: '', rawg: '' }));
  const [sb, setSb] = useState<SupabaseConfig>(() => {
    const raw = safeGet<Partial<SupabaseConfig>>(STORAGE_SB, {});
    return {
      url: typeof raw.url === 'string' ? raw.url : '',
      anonKey: typeof raw.anonKey === 'string' ? raw.anonKey : '',
      email: typeof raw.email === 'string' ? raw.email : '',
      token: typeof raw.token === 'string' ? raw.token : '',
      refreshToken: typeof raw.refreshToken === 'string' ? raw.refreshToken : '',
      expiresAt: typeof raw.expiresAt === 'number' ? raw.expiresAt : 0,
      userId: typeof raw.userId === 'string' ? raw.userId : '',
    };
  });
  const [sbPass, setSbPass] = useState('');
  const [showSbPass, setShowSbPass] = useState(false);
  const [sbBusy, setSbBusy] = useState(false);
  const [sbStatus, setSbStatus] = useState<{ msg: string; err: boolean }>({ msg: '', err: false });
  const [syncState, setSyncState] = useState<SyncState>('idle');
  const [lastSyncedAt, setLastSyncedAt] = useState('');
  const [pendingDeletes, setPendingDeletes] = useState<PendingDeletes>(() => {
    const raw = safeGet<Partial<PendingDeletes>>(STORAGE_PENDING_DELETES, {});
    return {
      itemIds: Array.isArray(raw.itemIds) ? raw.itemIds : [],
      logIds: Array.isArray(raw.logIds) ? raw.logIds : [],
    };
  });
  const [syncedIds, setSyncedIds] = useState<SyncedIds>(() => {
    const raw = safeGet<Partial<SyncedIds>>(STORAGE_SYNCED_IDS, {});
    return {
      itemIds: Array.isArray(raw.itemIds) ? raw.itemIds : [],
      logIds: Array.isArray(raw.logIds) ? raw.logIds : [],
    };
  });

  const suppressPushRef = useRef(false);
  const didMountSyncRef = useRef(false);
  const syncInFlightRef = useRef(false);
  const itemsRef = useRef<MediaItem[]>(items);
  const pendingRef = useRef<PendingDeletes>(pendingDeletes);
  const syncedIdsRef = useRef<SyncedIds>(syncedIds);
  const sbRef = useRef<SupabaseConfig>(sb);

  itemsRef.current = items;
  pendingRef.current = pendingDeletes;
  syncedIdsRef.current = syncedIds;
  sbRef.current = sb;

  const formatClock = (): string => {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  };

  const queueDeleteItem = (item: MediaItem) => {
    if (item.is_demo) return;
    setPendingDeletes((prev) => ({
      itemIds: prev.itemIds.includes(item.id) ? prev.itemIds : [...prev.itemIds, item.id],
      logIds: prev.logIds.filter((lid) => !(item.logs || []).some((l) => l.id === lid)),
    }));
  };

  const queueDeleteLogs = (removedLogIds: string[], isDemo: boolean) => {
    if (isDemo || !removedLogIds.length) return;
    setPendingDeletes((prev) => {
      const next = new Set(prev.logIds);
      removedLogIds.forEach((id) => next.add(id));
      return { ...prev, logIds: Array.from(next) };
    });
  };

  const runSyncPull = async (cfgOverride?: SupabaseConfig): Promise<void> => {
    const current = cfgOverride ?? sbRef.current;
    if (!current.url || !current.anonKey || !current.token) return;
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    setSyncState('syncing');
    try {
      const validCfg = await ensureValidSession(current);
      if (validCfg.token !== current.token || validCfg.expiresAt !== current.expiresAt) {
        setSb(validCfg);
        sbRef.current = validCfg;
      }
      // 1. Flush pending deletes first so deleted records never resurrect
      let currentPending = pendingRef.current;
      if (currentPending.itemIds.length || currentPending.logIds.length) {
        const delRes = await deleteRowsFromSupabase(validCfg, currentPending);
        currentPending = delRes.remaining;
        setPendingDeletes(currentPending);
        pendingRef.current = currentPending;
      }
      // 2. Pull remote items & merge with local + cross-device deletes
      const remoteItems = await pullFromSupabase(validCfg);
      const { mergedItems, newSyncedIds } = mergePulledItems(
        itemsRef.current,
        remoteItems,
        currentPending,
        syncedIdsRef.current,
      );
      suppressPushRef.current = true;
      setItems(mergedItems);
      setSyncedIds(newSyncedIds);
      syncedIdsRef.current = newSyncedIds;
      setSyncState('ok');
      setLastSyncedAt(formatClock());
      setSbStatus({ msg: '', err: false });
      window.setTimeout(() => {
        suppressPushRef.current = false;
      }, 80);
    } catch (err) {
      setSyncState('error');
      const msg = err instanceof Error ? err.message : 'Ошибка синхронизации';
      setSbStatus({ msg, err: true });
    } finally {
      syncInFlightRef.current = false;
    }
  };

  const runSyncPush = async (): Promise<void> => {
    const current = sbRef.current;
    if (!current.url || !current.anonKey || !current.token || !current.userId) return;
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    setSyncState('syncing');
    try {
      const validCfg = await ensureValidSession(current);
      if (validCfg.token !== current.token || validCfg.expiresAt !== current.expiresAt) {
        setSb(validCfg);
        sbRef.current = validCfg;
      }
      // Flush pending deletes first
      const curPending = pendingRef.current;
      if (curPending.itemIds.length || curPending.logIds.length) {
        const delRes = await deleteRowsFromSupabase(validCfg, curPending);
        setPendingDeletes(delRes.remaining);
        pendingRef.current = delRes.remaining;
      }
      // Push non-demo items
      const pushRes = await pushToSupabase(validCfg, itemsRef.current);
      setSyncedIds((prev) => {
        const nextItems = new Set([...prev.itemIds, ...pushRes.itemIds]);
        const nextLogs = new Set([...prev.logIds, ...pushRes.logIds]);
        const updated = { itemIds: Array.from(nextItems), logIds: Array.from(nextLogs) };
        syncedIdsRef.current = updated;
        return updated;
      });
      setSyncState('ok');
      setLastSyncedAt(formatClock());
      setSbStatus({ msg: '', err: false });
    } catch (err) {
      setSyncState('error');
      const msg = err instanceof Error ? err.message : 'Ошибка синхронизации';
      setSbStatus({ msg, err: true });
    } finally {
      syncInFlightRef.current = false;
    }
  };

  const runFullSync = async (): Promise<void> => {
    await runSyncPull();
    await runSyncPush();
  };

  const showToast = (msg: string) => {
    setToast(msg);
    window.clearTimeout(window.__atToast);
    window.__atToast = window.setTimeout(() => setToast(''), 2300);
  };

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    const t = THEMES.find((x) => x.id === theme);
    if (meta && t) meta.setAttribute('content', t.bg);
    safeSet(STORAGE_THEME, theme);
  }, [theme]);

  useEffect(() => {
    safeSet(STORAGE_ITEMS, items);
  }, [items]);
  useEffect(() => {
    safeSet(STORAGE_KEYS, apiKeys);
  }, [apiKeys]);
  useEffect(() => {
    safeSet(STORAGE_SB, sb);
  }, [sb]);
  useEffect(() => {
    safeSet(STORAGE_PENDING_DELETES, pendingDeletes);
  }, [pendingDeletes]);
  useEffect(() => {
    safeSet(STORAGE_SYNCED_IDS, syncedIds);
  }, [syncedIds]);

  // Auto-pull on mount & on tab focus
  useEffect(() => {
    if (sbRef.current.token) {
      void runSyncPull();
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible' && sbRef.current.token) {
        void runSyncPull();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Debounced auto-push on local changes (~1.2s)
  useEffect(() => {
    if (!didMountSyncRef.current) {
      didMountSyncRef.current = true;
      return;
    }
    if (!sbRef.current.token || suppressPushRef.current) return;
    const timer = window.setTimeout(() => {
      void runSyncPush();
    }, 1200);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, pendingDeletes]);

  useEffect(() => {
    const targets = items.filter(
      (it) => it.is_demo && !isSafeHttpUrl(it.cover_url) && (it.type === 'album' || it.type === 'anime'),
    );
    if (!targets.length) return;
    let cancelled = false;
    void (async () => {
      for (const it of targets) {
        if (cancelled) break;
        const url = await fetchFirstCoverUrl(it);
        if (!cancelled && url) {
          setItems((prev) =>
            prev.map((x) => (x.id === it.id && !isSafeHttpUrl(x.cover_url) ? { ...x, cover_url: url } : x)),
          );
        }
        await new Promise<void>((r) => setTimeout(r, it.type === 'anime' ? 420 : 120));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const inPeriod = (iso: string): boolean => {
    if (period === 'all' || !iso) return true;
    const now = new Date();
    const d = new Date(`${iso}T12:00:00`);
    if (period === 'month') return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
    if (period === 'year') return d.getFullYear() === now.getFullYear();
    if (period === 'custom') return (!dateFrom || iso >= dateFrom) && (!dateTo || iso <= dateTo);
    return true;
  };

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items
      .filter((it) => {
        if (formatFilter !== 'all' && it.type !== formatFilter) return false;
        if (statusFilter !== 'all' && (it.status || 'completed') !== statusFilter) return false;
        if (q && !`${it.title} ${it.creator || ''}`.toLowerCase().includes(q)) return false;
        if (period !== 'all' && !(it.logs || []).some((lg) => inPeriod(lg.date))) return false;
        return true;
      })
      .sort((a, b) => {
        const da = (a.logs || []).map((l) => l.date).sort().pop() ?? a.created_at ?? '';
        const db = (b.logs || []).map((l) => l.date).sort().pop() ?? b.created_at ?? '';
        return db.localeCompare(da);
      });
  }, [items, formatFilter, statusFilter, query, period, dateFrom, dateTo]);

  const allNotes = useMemo<NoteWithItem[]>(() => {
    const out: NoteWithItem[] = [];
    items.forEach((it) => {
      (it.logs || []).forEach((lg) => {
        if (lg.note && lg.note.trim()) out.push({ ...lg, item: it });
      });
    });
    return out.sort((a, b) => b.date.localeCompare(a.date));
  }, [items]);

  const filteredNotes = useMemo(() => {
    const q = noteQuery.trim().toLowerCase();
    return allNotes.filter((n) => {
      if (noteFormatFilter !== 'all' && n.item.type !== noteFormatFilter) return false;
      if (q && !`${n.note} ${n.prompt || ''} ${n.item.title} ${n.item.creator || ''}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [allNotes, noteFormatFilter, noteQuery]);

  const timelineLogs = useMemo<NoteWithItem[]>(() => {
    const out: NoteWithItem[] = [];
    items.forEach((it) => {
      (it.logs || []).forEach((lg) => {
        if (inPeriod(lg.date)) out.push({ ...lg, item: it });
      });
    });
    return out.sort((a, b) => b.date.localeCompare(a.date));
  }, [items, period, dateFrom, dateTo]);

  const stats = useMemo(() => {
    const scoped = items.filter((it) => period === 'all' || (it.logs || []).some((l) => inPeriod(l.date)));
    const repeats = scoped.reduce((s, it) => s + Math.max(0, (it.logs || []).length - 1), 0);
    const inProg = scoped.filter((it) => it.status === 'in_progress').length;
    const ratedVals = scoped
      .map((it) => computeEffectiveRating(it.logs || [], it.rating))
      .filter((r): r is number => r != null);
    const avgRating = ratedVals.length
      ? (ratedVals.reduce((s, r) => s + r, 0) / ratedVals.length).toFixed(1)
      : '—';
    const byType = FORMAT_KEYS.map((t) => {
      const list = scoped.filter((it) => it.type === t);
      const rVals = list
        .map((it) => computeEffectiveRating(it.logs || [], it.rating))
        .filter((r): r is number => r != null);
      return {
        type: t,
        label: FORMATS[t].plural,
        count: list.length,
        avg: rVals.length ? (rVals.reduce((s, r) => s + r, 0) / rVals.length).toFixed(1) : null,
      };
    });
    const scopedNotes = timelineLogs.filter((lg) => lg.note && lg.note.trim());
    const itemsWithNotes = scoped.filter((it) =>
      (it.logs || []).some((l) => l.note && l.note.trim() && (period === 'all' || inPeriod(l.date))),
    ).length;
    const coveragePct = scoped.length ? Math.round((itemsWithNotes / scoped.length) * 100) : 0;
    const totalWords = scopedNotes.reduce((s, lg) => s + countWords(lg.note), 0);
    const shortNotes = scopedNotes.filter((lg) => countWords(lg.note) < 30).length;
    const longNotes = scopedNotes.filter((lg) => countWords(lg.note) >= 30).length;
    return {
      total: scoped.length,
      totalLogs: timelineLogs.length,
      repeats,
      inProg,
      avgRating,
      byType,
      itemsWithNotes,
      coveragePct,
      totalNotes: scopedNotes.length,
      totalWords,
      shortNotes,
      longNotes,
    };
  }, [items, timelineLogs, period, dateFrom, dateTo]);

  const addRepeat = (itemId: string, e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const today = todayISO();
    setItems((prev) =>
      prev.map((it) =>
        it.id === itemId
          ? {
              ...it,
              updated_at: new Date().toISOString(),
              logs: [...(it.logs || []), { id: uid('log'), date: today, prompt: '', note: '' }],
            }
          : it,
      ),
    );
    showToast('+1 раз добавлено');
  };

  const detailItem = items.find((it) => it.id === detailId) ?? null;
  const demoCount = items.filter((it) => it.is_demo).length;

  return (
    <div className="app-shell">
      <div className="utility-bar">
        <div className="utility-brand">
          <span className="utility-dot" />
          <span>aftertaste</span>
        </div>
        <div className="utility-actions">
          <button
            className="text-action"
            onClick={() => {
              setConfirmClearDemo(false);
              setSettingsOpen(true);
            }}
          >
            Настройки
          </button>
          <button className="text-action text-action-accent" onClick={() => setAddOpen(true)}>
            + Добавить
          </button>
        </div>
      </div>

      <header className="masthead">
        <h1 className="masthead-title">Aftertaste</h1>
        <nav className="slash-nav" aria-label="Разделы">
          <button className={`nav-link ${tab === 'shelf' ? 'active' : ''}`} onClick={() => setTab('shelf')}>
            Полка
          </button>
          <span className="nav-slash">/</span>
          <button className={`nav-link ${tab === 'notes' ? 'active' : ''}`} onClick={() => setTab('notes')}>
            Заметки
          </button>
          <span className="nav-slash">/</span>
          <button className={`nav-link ${tab === 'stats' ? 'active' : ''}`} onClick={() => setTab('stats')}>
            Итоги
          </button>
        </nav>
      </header>

      {tab === 'shelf' && (
        <>
          <div className="filter-row">
            <button
              className={`filter-link ${formatFilter === 'all' ? 'active' : ''}`}
              onClick={() => {
                setFormatFilter('all');
                setMoreOpen(false);
              }}
            >
              Все
            </button>
            {FORMAT_KEYS.filter((k) => FORMATS[k].primary).map((k) => (
              <button
                key={k}
                className={`filter-link ${formatFilter === k ? 'active' : ''}`}
                onClick={() => {
                  setFormatFilter(k);
                  setMoreOpen(false);
                }}
              >
                {FORMATS[k].plural}
              </button>
            ))}
            <button
              className={`filter-link ${moreOpen || (formatFilter !== 'all' && SECONDARY_FORMATS.includes(formatFilter)) ? 'active' : ''}`}
              onClick={() => setMoreOpen((o) => !o)}
            >
              {formatFilter !== 'all' && SECONDARY_FORMATS.includes(formatFilter)
                ? FORMATS[formatFilter].plural
                : 'Ещё'}
            </button>
          </div>
          {moreOpen && (
            <div className="more-inline-strip">
              {SECONDARY_FORMATS.map((k) => (
                <button
                  key={k}
                  className={`more-inline-item ${formatFilter === k ? 'active' : ''}`}
                  onClick={() => {
                    setFormatFilter(k);
                    setMoreOpen(false);
                  }}
                >
                  {FORMATS[k].plural} · {items.filter((i) => i.type === k).length}
                </button>
              ))}
            </div>
          )}

          {(() => {
            const activeSubCount = (statusFilter !== 'all' ? 1 : 0) + (period !== 'all' ? 1 : 0);
            return (
              <div className="subfilter-bar">
                <div className="subfilter-top-mobile">
                  <input
                    className="inline-search"
                    placeholder="поиск..."
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                  <button
                    className={`filters-toggle-btn ${filtersOpen || activeSubCount > 0 ? 'active' : ''}`}
                    onClick={() => setFiltersOpen((o) => !o)}
                  >
                    Фильтры{activeSubCount > 0 ? ` · ${activeSubCount}` : ''}
                  </button>
                </div>
                <div className={`subfilter-drawer ${filtersOpen ? 'open' : ''}`}>
                  {(
                    [
                      { id: 'all', label: 'Все' },
                      { id: 'in_progress', label: 'В процессе' },
                      { id: 'completed', label: 'Завершено' },
                    ] as const
                  ).map((s) => (
                    <button
                      key={s.id}
                      className={`sub-link ${statusFilter === s.id ? 'active' : ''}`}
                      onClick={() => setStatusFilter(s.id)}
                    >
                      {s.label}
                    </button>
                  ))}
                  <span style={{ opacity: 0.4 }}>·</span>
                  {(
                    [
                      { id: 'all', label: 'Всё время' },
                      { id: 'month', label: 'Месяц' },
                      { id: 'year', label: 'Год' },
                      { id: 'custom', label: 'Период' },
                    ] as const
                  ).map((p) => (
                    <button
                      key={p.id}
                      className={`sub-link ${period === p.id ? 'active' : ''}`}
                      onClick={() => setPeriod(p.id)}
                    >
                      {p.label}
                    </button>
                  ))}
                  {period === 'custom' && (
                    <div className="date-range">
                      <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
                      <span>—</span>
                      <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {filteredItems.length === 0 ? (
            <div className="empty-state">
              <div className="empty-title">Пусто</div>
              <div className="muted">Добавьте запись или измените фильтры.</div>
            </div>
          ) : (
            <div className="shelf-grid">
              {filteredItems.map((it, idx) => {
                const count = (it.logs || []).length;
                const hasNote = (it.logs || []).some((l) => l.note && l.note.trim());
                const indexCode = `${String(idx + 1).padStart(2, '0')} · ${FORMATS[it.type]?.code ?? it.type}${it.year ? ` · ${it.year}` : ''}`;
                return (
                  <article key={it.id} className="card" onClick={() => setDetailId(it.id)}>
                    <div style={{ position: 'relative' }}>
                      <Cover item={it} />
                      {it.status === 'in_progress' && (
                        <div className="cover-corner">
                          <span className="mono-tag mono-tag-accent">В процессе</span>
                        </div>
                      )}
                    </div>
                    <div className="card-caption">
                      <div className="card-index-row">
                        <span className="card-index-left">
                          <span className="hairline-tick" />
                          <span>{indexCode}</span>
                        </span>
                        {hasNote && <span className="note-dot" title="Есть заметка" />}
                      </div>
                      <div className="card-title-row">
                        <div className="card-title">{it.title}</div>
                        {(() => { const eff = computeEffectiveRating(it.logs || [], it.rating); return eff != null ? <span className="card-rating">{eff}/10</span> : null; })()}
                      </div>
                      <div className="card-sub-row">
                        <span className="card-sub-creator">{it.creator || FORMATS[it.type]?.label}</span>
                        <span className="card-sub-actions">
                          {count > 1 && (
                            <>
                              <span className="card-repeat-count">×{count}</span>
                              <span className="card-repeat-sep">·</span>
                            </>
                          )}
                          <button className="plus-link" onClick={(e) => addRepeat(it.id, e)}>
                            +1 раз
                          </button>
                        </span>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}

      {tab === 'notes' && (
        <>
          <div className="filter-row">
            <button
              className={`filter-link ${noteFormatFilter === 'all' ? 'active' : ''}`}
              onClick={() => setNoteFormatFilter('all')}
            >
              Все
            </button>
            {FORMAT_KEYS.filter((k) => FORMATS[k].primary).map((k) => (
              <button
                key={k}
                className={`filter-link ${noteFormatFilter === k ? 'active' : ''}`}
                onClick={() => setNoteFormatFilter(k)}
              >
                {FORMATS[k].plural}
              </button>
            ))}
            <button
              className={`filter-link ${noteMoreOpen || (noteFormatFilter !== 'all' && SECONDARY_FORMATS.includes(noteFormatFilter)) ? 'active' : ''}`}
              onClick={() => setNoteMoreOpen((o) => !o)}
            >
              {noteFormatFilter !== 'all' && SECONDARY_FORMATS.includes(noteFormatFilter)
                ? FORMATS[noteFormatFilter].plural
                : 'Ещё'}
            </button>
          </div>
          {noteMoreOpen && (
            <div className="more-inline-strip">
              {SECONDARY_FORMATS.map((k) => (
                <button
                  key={k}
                  className={`more-inline-item ${noteFormatFilter === k ? 'active' : ''}`}
                  onClick={() => {
                    setNoteFormatFilter(k);
                    setNoteMoreOpen(false);
                  }}
                >
                  {FORMATS[k].plural} · {allNotes.filter((n) => n.item.type === k).length}
                </button>
              ))}
            </div>
          )}

          <div className="subfilter-bar">
            <input
              className="inline-search"
              placeholder="поиск по заметкам..."
              value={noteQuery}
              onChange={(e) => setNoteQuery(e.target.value)}
            />
            <button
              className="btn btn-primary btn-sm"
              disabled={!items.length}
              onClick={() => setQuickNoteOpen(true)}
            >
              + Поймать деталь
            </button>
          </div>
          {(() => {
            const withN = items.filter((it) => (it.logs || []).some((l) => l.note && l.note.trim())).length;
            const pct = items.length ? Math.round((withN / items.length) * 100) : 0;
            const words = allNotes.reduce((s, n) => s + countWords(n.note), 0);
            return (
              <div className="notes-summary">
                <div className="notes-summary-row">
                  <span>
                    {withN} из {items.length} произведений с заметкой · {pct}%
                  </span>
                  <span>
                    всего {allNotes.length} · {words} слов
                  </span>
                </div>
                <div className="coverage-bar">
                  <div className="coverage-fill" style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })()}

          {filteredNotes.length === 0 ? (
            <div className="empty-state">
              <div className="empty-title">Заметок пока нет</div>
              <div className="muted">Нажмите «+ Поймать деталь», чтобы записать короткое наблюдение.</div>
            </div>
          ) : (
            <div className="notes-list">
              {filteredNotes.map((n, idx) => (
                <article key={n.id} className="note-card" onClick={() => setDetailId(n.item.id)}>
                  <div className="note-thumb">
                    {isSafeHttpUrl(n.item.cover_url) ? (
                      <img src={n.item.cover_url} alt={n.item.title} loading="lazy" />
                    ) : (
                      <div className="note-thumb-fb">{FORMATS[n.item.type]?.code}</div>
                    )}
                  </div>
                  <div className="note-main">
                    <div className="note-index-row">
                      <span>
                        {String(idx + 1).padStart(2, '0')} · {FORMATS[n.item.type]?.code}
                        {n.item.creator ? ` · ${n.item.creator}` : ''}
                      </span>
                      <span>
                        {fmtDate(n.date)}
                        {(() => { const r = resolveLogRatings(n.item.logs || [], n.item.rating).byLogId[n.id]; return r != null ? ` · ${r}/10` : ''; })()}
                      </span>
                    </div>
                    <div className="note-title">{n.item.title}</div>
                    {n.prompt ? <div className="note-prompt">— {n.prompt}</div> : null}
                    {n.note.length > 350 ? (
                      <>
                        <div className="note-body">
                          {expandedNotes[n.id] ? n.note : `${n.note.slice(0, 350).trimEnd()}…`}
                        </div>
                        <button
                          className="expand-link"
                          onClick={(e) => {
                            e.stopPropagation();
                            setExpandedNotes((prev) => ({ ...prev, [n.id]: !prev[n.id] }));
                          }}
                        >
                          {expandedNotes[n.id] ? 'Свернуть' : 'Читать полностью'}
                        </button>
                      </>
                    ) : (
                      <div className="note-body">{n.note}</div>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </>
      )}

      {tab === 'stats' && (
        <>
          <div className="subfilter-bar" style={{ marginTop: 18 }}>
            <div className="subfilter-group">
              {(
                [
                  { id: 'all', label: 'Всё время' },
                  { id: 'month', label: 'Месяц' },
                  { id: 'year', label: 'Год' },
                  { id: 'custom', label: 'Период' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  className={`sub-link ${period === p.id ? 'active' : ''}`}
                  onClick={() => setPeriod(p.id)}
                >
                  {p.label}
                </button>
              ))}
              {period === 'custom' && (
                <div className="date-range">
                  <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
                  <span>—</span>
                  <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
                </div>
              )}
            </div>
          </div>

          <div className="stats-grid">
            <div className="stat-cell">
              <div className="stat-val">{stats.total}</div>
              <div className="stat-lbl">Записей</div>
            </div>
            <div className="stat-cell">
              <div className="stat-val">{stats.totalLogs}</div>
              <div className="stat-lbl">Вхождений</div>
            </div>
            <div className="stat-cell">
              <div className="stat-val">{stats.repeats}</div>
              <div className="stat-lbl">Повторов</div>
            </div>
            <div className="stat-cell">
              <div className="stat-val">{stats.inProg}</div>
              <div className="stat-lbl">В процессе</div>
            </div>
            <div className="stat-cell">
              <div className="stat-val">{stats.avgRating}</div>
              <div className="stat-lbl">Средний балл</div>
            </div>
          </div>

          <div className="note-stats-block">
            <h2 className="section-heading">Заметки</h2>
            <div className="notes-summary" style={{ borderBottom: 'none', paddingBottom: 12, marginBottom: 4 }}>
              <div className="notes-summary-row">
                <span>
                  Покрытие: {stats.itemsWithNotes} из {stats.total} произведений
                </span>
                <span>{stats.coveragePct}%</span>
              </div>
              <div className="coverage-bar">
                <div className="coverage-fill" style={{ width: `${stats.coveragePct}%` }} />
              </div>
            </div>
            <div className="note-stat-line">
              <span>Всего записей</span>
              <span>{stats.totalNotes}</span>
            </div>
            <div className="note-stat-line">
              <span>Объём (всего слов)</span>
              <span>{stats.totalWords}</span>
            </div>
            <div className="note-stat-line">
              <span>Короткие (&lt; 30 слов) / Развёрнутые (30+)</span>
              <span>
                {stats.shortNotes} / {stats.longNotes}
              </span>
            </div>
          </div>

          <h2 className="section-heading">По форматам</h2>
          <div style={{ marginBottom: 36 }}>
            {stats.byType.map((row) => {
              const pct = stats.total ? Math.round((row.count / stats.total) * 100) : 0;
              return (
                <div key={row.type} className="bar-row">
                  <span>{row.label}</span>
                  <div className="bar-track">
                    <div className="bar-fill" style={{ width: `${pct}%` }} />
                  </div>
                  <span style={{ textAlign: 'right', color: 'var(--text-muted)' }}>
                    {row.count}
                    {row.avg ? ` · ${row.avg}` : ''}
                  </span>
                </div>
              );
            })}
          </div>

          <h2 className="section-heading">Хронология</h2>
          {timelineLogs.length === 0 ? (
            <div className="empty-state">За этот период вхождений нет.</div>
          ) : (
            <div>
              {timelineLogs.map((lg) => (
                <div key={lg.id} className="timeline-item" onClick={() => setDetailId(lg.item.id)}>
                  <span className="timeline-date">{fmtDate(lg.date)}</span>
                  <div>
                    <div className="timeline-title">{lg.item.title}</div>
                    {lg.note ? <div className="timeline-note">{lg.note}</div> : null}
                  </div>
                  <span className="timeline-meta">
                    {FORMATS[lg.item.type]?.code}
                    {lg.item.rating != null ? ` · ${lg.item.rating}/10` : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      <footer className="colophon">
        {items.length} записей · {allNotes.length} заметок · Aftertaste
      </footer>

      {addOpen && (
        <AddModal
          apiKeys={apiKeys}
          onClose={() => setAddOpen(false)}
          onAdd={(item) => {
            setItems((prev) => [item, ...prev]);
            setAddOpen(false);
            showToast('Добавлено');
          }}
        />
      )}

      {quickNoteOpen && (
        <QuickNoteModal
          items={items}
          onClose={() => setQuickNoteOpen(false)}
          onSave={(itemId, log) => {
            setItems((prev) =>
              prev.map((it) =>
                it.id === itemId
                  ? { ...it, updated_at: new Date().toISOString(), logs: [...(it.logs || []), log] }
                  : it,
              ),
            );
            setQuickNoteOpen(false);
            showToast('Заметка сохранена');
          }}
        />
      )}

      {detailItem && (
        <DetailModal
          item={detailItem}
          onClose={() => setDetailId(null)}
          onUpdate={(updated) => {
            const oldItem = itemsRef.current.find((it) => it.id === updated.id);
            if (oldItem) {
              const nextLogIds = new Set((updated.logs || []).map((l) => l.id));
              const removedLogs = (oldItem.logs || []).filter((l) => !nextLogIds.has(l.id)).map((l) => l.id);
              if (removedLogs.length) queueDeleteLogs(removedLogs, oldItem.is_demo);
            }
            setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
          }}
          onDelete={(id) => {
            const target = itemsRef.current.find((it) => it.id === id);
            if (target) queueDeleteItem(target);
            setItems((prev) => prev.filter((it) => it.id !== id));
            setDetailId(null);
            showToast('Удалено');
          }}
        />
      )}

      {settingsOpen && (
        <Modal title="Настройки" onClose={() => setSettingsOpen(false)} lg>
          <div className="field">
            <label>Палитра ({THEMES.length})</label>
            <div className="theme-grid">
              {THEMES.map((t) => (
                <button
                  key={t.id}
                  className={`theme-swatch ${theme === t.id ? 'active' : ''}`}
                  onClick={() => setTheme(t.id)}
                >
                  <span className="swatch-pair">
                    <span className="swatch-bg" style={{ background: t.bg }} />
                    <span className="swatch-ac" style={{ background: t.ac }} />
                  </span>
                  <div>
                    <div className="swatch-name">{t.name}</div>
                    <div className="swatch-sub">{t.sub}</div>
                  </div>
                  {theme === t.id && <span className="swatch-check">✓</span>}
                </button>
              ))}
            </div>
          </div>

          <div className="divider" />
          <div className="row-2">
            <div className="field">
              <label>TMDB API Key (фильмы/сериалы)</label>
              <input
                value={apiKeys.tmdb}
                onChange={(e) => setApiKeys({ ...apiKeys, tmdb: e.target.value })}
                placeholder="Необязательно"
              />
            </div>
            <div className="field">
              <label>RAWG API Key (игры)</label>
              <input
                value={apiKeys.rawg}
                onChange={(e) => setApiKeys({ ...apiKeys, rawg: e.target.value })}
                placeholder="Необязательно"
              />
            </div>
          </div>

          <div className="divider" />
          <h3 className="section-heading">Облако Supabase (таблицы media_*)</h3>
          {sb.token ? (
            <div className="auth-status-card">
              <div className="auth-status-top">
                <span className="auth-status-email">
                  <span
                    className={`auth-status-dot ${syncState === 'syncing' ? 'syncing' : syncState === 'error' ? 'error' : ''}`}
                  />
                  Выполнен вход: {sb.email || 'аккаунт'}
                </span>
              </div>
              <div className="auth-status-meta">
                {syncState === 'syncing'
                  ? 'Синхронизация...'
                  : syncState === 'error'
                    ? 'Офлайн / ошибка синхронизации'
                    : lastSyncedAt
                      ? `Синхронизировано · ${lastSyncedAt}`
                      : 'Автосинхронизация включена'}
              </div>
              <div className="auth-status-actions">
                <button
                  className="btn btn-sm btn-primary"
                  disabled={syncState === 'syncing'}
                  onClick={() => void runFullSync()}
                >
                  Синхронизировать
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    setSb({ ...sb, token: '', refreshToken: '', expiresAt: 0, userId: '' });
                    setSyncState('idle');
                    setLastSyncedAt('');
                    setSbPass('');
                    setSbStatus({ msg: 'Вы вышли из аккаунта', err: false });
                  }}
                >
                  Выйти
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="row-2">
                <div className="field">
                  <label>Supabase URL</label>
                  <input
                    value={sb.url}
                    onChange={(e) => setSb({ ...sb, url: e.target.value })}
                    placeholder="https://xxx.supabase.co"
                  />
                </div>
                <div className="field">
                  <label>Anon Key</label>
                  <input
                    value={sb.anonKey}
                    onChange={(e) => setSb({ ...sb, anonKey: e.target.value })}
                    placeholder="eyJ..."
                  />
                </div>
              </div>
              <div className="row-2">
                <div className="field">
                  <label>Email</label>
                  <input
                    type="email"
                    autoComplete="email"
                    value={sb.email}
                    onChange={(e) => setSb({ ...sb, email: e.target.value })}
                    placeholder="you@example.com"
                  />
                </div>
                <div className="field">
                  <label>Пароль</label>
                  <div className="pw-wrap">
                    <input
                      type={showSbPass ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={sbPass}
                      onChange={(e) => setSbPass(e.target.value)}
                      placeholder="••••••••"
                    />
                    <button
                      type="button"
                      className="pw-toggle"
                      onClick={() => setShowSbPass((v) => !v)}
                    >
                      {showSbPass ? 'Скрыть' : 'Показать'}
                    </button>
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                <button
                  className="btn btn-sm btn-primary"
                  disabled={sbBusy || !sb.url.trim() || !sb.anonKey.trim() || !sb.email.trim() || !sbPass}
                  onClick={async () => {
                    setSbBusy(true);
                    try {
                      const res = await signInSupabase(sb.url, sb.anonKey, sb.email, sbPass);
                      const nextCfg: SupabaseConfig = {
                        ...sb,
                        token: res.token,
                        refreshToken: res.refreshToken,
                        expiresAt: res.expiresAt,
                        userId: res.userId,
                        email: res.email || sb.email,
                      };
                      setSb(nextCfg);
                      sbRef.current = nextCfg;
                      setSbPass('');
                      setShowSbPass(false);
                      setSbStatus({ msg: '', err: false });
                      await runSyncPull(nextCfg);
                    } catch (err) {
                      setSbStatus({ msg: err instanceof Error ? err.message : 'Ошибка входа', err: true });
                    } finally {
                      setSbBusy(false);
                    }
                  }}
                >
                  Войти
                </button>
                <button
                  className="btn btn-sm"
                  disabled={sbBusy || !sb.url.trim() || !sb.anonKey.trim() || !sb.email.trim() || !sbPass}
                  onClick={async () => {
                    setSbBusy(true);
                    try {
                      const res = await signUpSupabase(sb.url, sb.anonKey, sb.email, sbPass);
                      if (res.session) {
                        const nextCfg: SupabaseConfig = {
                          ...sb,
                          token: res.session.token,
                          refreshToken: res.session.refreshToken,
                          expiresAt: res.session.expiresAt,
                          userId: res.session.userId,
                          email: res.session.email || sb.email,
                        };
                        setSb(nextCfg);
                        sbRef.current = nextCfg;
                        setSbPass('');
                        setShowSbPass(false);
                        setSbStatus({ msg: '', err: false });
                        await runSyncPull(nextCfg);
                      } else {
                        setSbStatus({
                          msg: 'Аккаунт создан — проверьте почту и подтвердите email перед входом.',
                          err: false,
                        });
                      }
                    } catch (err) {
                      setSbStatus({ msg: err instanceof Error ? err.message : 'Ошибка регистрации', err: true });
                    } finally {
                      setSbBusy(false);
                    }
                  }}
                >
                  Регистрация
                </button>
              </div>
            </>
          )}
          {sbStatus.msg && (
            <div className={`notice ${sbStatus.err ? 'notice-err' : 'notice-ok'}`}>{sbStatus.msg}</div>
          )}

          {demoCount > 0 && (
            <>
              <div className="divider" />
              {!confirmClearDemo ? (
                <button className="btn btn-danger btn-sm" onClick={() => setConfirmClearDemo(true)}>
                  Очистить тестовые данные ({demoCount})
                </button>
              ) : (
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <button
                    className="btn btn-danger btn-sm"
                    onClick={() => {
                      setItems((prev) => prev.filter((it) => !it.is_demo));
                      setConfirmClearDemo(false);
                      showToast('Тестовые данные очищены');
                    }}
                  >
                    Точно очистить ({demoCount})
                  </button>
                  <button className="btn btn-ghost btn-sm" onClick={() => setConfirmClearDemo(false)}>
                    Отмена
                  </button>
                </div>
              )}
            </>
          )}
        </Modal>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

interface QuickNoteModalProps {
  items: MediaItem[];
  onClose: () => void;
  onSave: (itemId: string, log: MediaLog) => void;
}

function QuickNoteModal({ items, onClose, onSave }: QuickNoteModalProps) {
  const [itemId, setItemId] = useState<string>(items[0]?.id ?? '');
  const [date, setDate] = useState<string>(todayISO());
  const [promptObj, setPromptObj] = useState<PromptDraw>(() => drawNextPrompt());
  const [note, setNote] = useState<string>('');

  return (
    <Modal title="Поймать деталь" onClose={onClose}>
      <div className="field">
        <label>Произведение</label>
        <select value={itemId} onChange={(e) => setItemId(e.target.value)}>
          {items.map((it) => (
            <option key={it.id} value={it.id}>
              {it.title}
              {it.creator ? ` — ${it.creator}` : ''}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <label>Вопрос из колоды</label>
          <button className="btn btn-sm" onClick={() => setPromptObj(drawNextPrompt())}>
            Другой вопрос
          </button>
        </div>
        <div className="prompt-box">
          <div className="prompt-head">
            <span>Деталь</span>
            <span className="deck-counter">
              {promptObj.seen} / {promptObj.total}
            </span>
          </div>
          <div className="prompt-text">{promptObj.text}</div>
        </div>
      </div>
      <div className="field">
        <label>Дата</label>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </div>
      <div className="field">
        <label>Заметка</label>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Одно честное наблюдение..."
        />
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button className="btn btn-ghost" onClick={onClose}>
          Отмена
        </button>
        <button
          className="btn btn-primary"
          disabled={!itemId || !note.trim()}
          onClick={() =>
            onSave(itemId, {
              id: uid('log'),
              date: date || todayISO(),
              prompt: promptObj.text,
              note: note.trim(),
            })
          }
        >
          Сохранить
        </button>
      </div>
    </Modal>
  );
}

interface AddModalProps {
  apiKeys: ApiKeys;
  onClose: () => void;
  onAdd: (item: MediaItem) => void;
}

function AddModal({ apiKeys, onClose, onAdd }: AddModalProps) {
  const [type, setType] = useState<MediaType>('album');
  const [searchQ, setSearchQ] = useState('');
  const [results, setResults] = useState<CoverSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchErr, setSearchErr] = useState('');

  const [title, setTitle] = useState('');
  const [creator, setCreator] = useState('');
  const [year, setYear] = useState('');
  const [coverUrl, setCoverUrl] = useState('');
  const [status, setStatus] = useState<MediaStatus>('completed');
  const [rating, setRating] = useState<number | null>(null);
  const [date, setDate] = useState(todayISO());
  const [promptObj, setPromptObj] = useState<PromptDraw | null>(null);
  const [note, setNote] = useState('');

  const canSearch =
    type === 'album' ||
    type === 'anime' ||
    ((type === 'film' || type === 'series') && Boolean(apiKeys.tmdb)) ||
    (type === 'game' && Boolean(apiKeys.rawg));

  const runSearch = async () => {
    if (!searchQ.trim()) return;
    setSearching(true);
    setSearchErr('');
    try {
      const list = await searchCovers(type, searchQ, apiKeys);
      setResults(list);
      if (!list.length) setSearchErr('Ничего не найдено — можно заполнить вручную.');
    } catch (e) {
      setSearchErr(`${e instanceof Error ? e.message : 'Ошибка поиска'}. Можно заполнить вручную.`);
    } finally {
      setSearching(false);
    }
  };

  const submit = () => {
    if (!title.trim()) return;
    const now = new Date().toISOString();
    onAdd({
      id: uid('m'),
      title: title.trim(),
      creator: creator.trim(),
      type,
      year: year ? Number(year) : '',
      cover_url: isSafeHttpUrl(coverUrl) ? coverUrl.trim() : '',
      rating,
      status,
      is_demo: false,
      logs: [{ id: uid('log'), date: date || todayISO(), prompt: promptObj?.text ?? '', note: note.trim(), rating }],
      created_at: now,
      updated_at: now,
    });
  };

  return (
    <Modal title="Новая запись" onClose={onClose} lg>
      <div className="field">
        <label>Формат</label>
        <div className="subfilter-group">
          {FORMAT_KEYS.map((k) => (
            <button
              key={k}
              className={`sub-link ${type === k ? 'active' : ''}`}
              onClick={() => {
                setType(k);
                setResults([]);
                setSearchErr('');
              }}
            >
              {FORMATS[k].label}
            </button>
          ))}
        </div>
      </div>

      {canSearch && (
        <div className="field">
          <label>
            Автопоиск обложки (
            {type === 'album' ? 'iTunes' : type === 'anime' ? 'Jikan' : type === 'game' ? 'RAWG' : 'TMDB'})
          </label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              style={{ flex: 1 }}
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void runSearch();
              }}
              placeholder="Введите название..."
            />
            <button className="btn btn-sm" onClick={() => void runSearch()} disabled={searching}>
              {searching ? '...' : 'Найти'}
            </button>
          </div>
          {searchErr && (
            <div className="url-hint" style={{ color: 'var(--danger)' }}>
              {searchErr}
            </div>
          )}
          {results.length > 0 && (
            <div className="search-results">
              {results.map((r, i) => (
                <button
                  key={`${r.title}-${i}`}
                  className="sr-card"
                  onClick={() => {
                    setTitle(r.title || title);
                    setCreator(r.creator || creator);
                    setYear(r.year ? String(r.year) : year);
                    setCoverUrl(r.cover_url || '');
                    setResults([]);
                  }}
                >
                  {r.cover_url && <img src={r.cover_url} alt={r.title} loading="lazy" />}
                  <div className="sr-info">
                    <div className="sr-title">{r.title}</div>
                    <div className="sr-sub">{[r.creator, r.year].filter(Boolean).join(' · ')}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="field">
        <label>Название *</label>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Название" />
      </div>
      <div className="row-2">
        <div className="field">
          <label>Автор / режиссёр / студия</label>
          <input value={creator} onChange={(e) => setCreator(e.target.value)} placeholder="Необязательно" />
        </div>
        <div className="field">
          <label>Год</label>
          <input type="number" value={year} onChange={(e) => setYear(e.target.value)} placeholder="2026" />
        </div>
      </div>
      <div className="field">
        <label>URL обложки (https://...)</label>
        <input value={coverUrl} onChange={(e) => setCoverUrl(e.target.value)} placeholder="https://..." />
        <div className="url-hint">Хранится только ссылка, сама картинка не занимает место в базе</div>
      </div>
      <div className="row-2">
        <div className="field">
          <label>Статус</label>
          <div className="status-toggle">
            <button
              className={`status-opt ${status === 'completed' ? 'active' : ''}`}
              onClick={() => setStatus('completed')}
            >
              Завершено
            </button>
            <button
              className={`status-opt ${status === 'in_progress' ? 'active' : ''}`}
              onClick={() => setStatus('in_progress')}
            >
              В процессе
            </button>
          </div>
        </div>
        <div className="field">
          <label>Дата</label>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label>Оценка 1–10</label>
        <div className="rating-strip">
          {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
            <button
              key={n}
              className={`rate-btn ${rating === n ? 'active' : ''}`}
              onClick={() => setRating(rating === n ? null : n)}
            >
              {n}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <label>Заметка (необязательно)</label>
          <button className="btn btn-sm" onClick={() => setPromptObj(drawNextPrompt())}>
            Поймать деталь
          </button>
        </div>
        {promptObj && (
          <div className="prompt-box">
            <div className="prompt-head">
              <span>Деталь</span>
              <span className="deck-counter">
                {promptObj.seen} / {promptObj.total}
              </span>
            </div>
            <div className="prompt-text">{promptObj.text}</div>
          </div>
        )}
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Одно наблюдение или оставьте пустым..."
        />
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button className="btn btn-ghost" onClick={onClose}>
          Отмена
        </button>
        <button className="btn btn-primary" onClick={submit} disabled={!title.trim()}>
          Сохранить
        </button>
      </div>
    </Modal>
  );
}

interface DetailModalProps {
  item: MediaItem;
  onClose: () => void;
  onUpdate: (updated: MediaItem) => void;
  onDelete: (id: string) => void;
}

function DetailModal({ item, onClose, onUpdate, onDelete }: DetailModalProps) {
  const [promptObj, setPromptObj] = useState<PromptDraw | null>(null);
  const [note, setNote] = useState('');
  const [date, setDate] = useState(todayISO());
  const [coverDraft, setCoverDraft] = useState(item.cover_url || '');
  const [newLogRating, setNewLogRating] = useState<number | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const [confirmDelLogId, setConfirmDelLogId] = useState<string | null>(null);
  const [editingLogId, setEditingLogId] = useState<string | null>(null);
  const [editLogDate, setEditLogDate] = useState('');
  const [editLogRating, setEditLogRating] = useState<number | null>(null);
  const [editLogNote, setEditLogNote] = useState('');

  const addLog = () => {
    const nextLogs: MediaLog[] = [
      ...(item.logs || []),
      {
        id: uid('log'),
        date: date || todayISO(),
        prompt: promptObj?.text ?? '',
        note: note.trim(),
        rating: newLogRating,
      },
    ];
    onUpdate({
      ...item,
      rating: computeEffectiveRating(nextLogs, item.rating),
      updated_at: new Date().toISOString(),
      logs: nextLogs,
    });
    setNote('');
    setNewLogRating(null);
    setPromptObj(null);
  };

  const startEditLog = (lg: MediaLog) => {
    setConfirmDelLogId(null);
    setEditingLogId(lg.id);
    setEditLogDate(lg.date || todayISO());
    setEditLogRating(lg.rating ?? null);
    setEditLogNote(lg.note || '');
  };

  const saveEditLog = (lgId: string) => {
    const nextLogs = (item.logs || []).map((x) =>
      x.id === lgId
        ? {
            ...x,
            date: editLogDate || x.date,
            rating: editLogRating,
            note: editLogNote.trim(),
          }
        : x,
    );
    const hasExplicitLogRatings = nextLogs.some((x) => x.rating !== undefined);
    onUpdate({
      ...item,
      rating: computeEffectiveRating(nextLogs, hasExplicitLogRatings ? null : item.rating),
      updated_at: new Date().toISOString(),
      logs: nextLogs,
    });
    setEditingLogId(null);
  };

  return (
    <Modal title={item.title} onClose={onClose} lg>
      <div className="detail-hero">
        <div className="detail-cover">
          <Cover item={item} />
        </div>
        <div style={{ flex: 1 }}>
          <div className="small" style={{ marginBottom: 14 }}>
            {FORMATS[item.type]?.code}
            {item.creator ? ` · ${item.creator}` : ''}
            {item.year ? ` · ${item.year}` : ''}
          </div>
          <div className="field">
            <label>Статус</label>
            <div className="status-toggle">
              <button
                className={`status-opt ${(item.status || 'completed') === 'completed' ? 'active' : ''}`}
                onClick={() => onUpdate({ ...item, status: 'completed', updated_at: new Date().toISOString() })}
              >
                Завершено
              </button>
              <button
                className={`status-opt ${item.status === 'in_progress' ? 'active' : ''}`}
                onClick={() => onUpdate({ ...item, status: 'in_progress', updated_at: new Date().toISOString() })}
              >
                В процессе
              </button>
            </div>
          </div>
          {(() => {
            const eff = computeEffectiveRating(item.logs || [], item.rating);
            return eff != null ? (
              <div className="small" style={{ marginTop: 4 }}>
                Текущая оценка: <span style={{ color: 'var(--text)' }}>{eff}/10</span>
              </div>
            ) : null;
          })()}
        </div>
      </div>

      <div className="field">
        <label>URL обложки</label>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            style={{ flex: 1 }}
            value={coverDraft}
            onChange={(e) => setCoverDraft(e.target.value)}
            placeholder="https://..."
          />
          <button
            className="btn btn-sm"
            onClick={() =>
              onUpdate({
                ...item,
                cover_url: isSafeHttpUrl(coverDraft) ? coverDraft.trim() : '',
                updated_at: new Date().toISOString(),
              })
            }
          >
            Обновить
          </button>
        </div>
        <div className="url-hint">Хранится только ссылка, сама картинка не занимает место в базе</div>
      </div>

      <div className="divider" />
      <div className="field">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <label>Новое вхождение / повтор (+1 раз)</label>
          <button className="btn btn-sm" onClick={() => setPromptObj(drawNextPrompt())}>
            Поймать деталь
          </button>
        </div>
        {promptObj && (
          <div className="prompt-box">
            <div className="prompt-head">
              <span>Деталь</span>
              <span className="deck-counter">
                {promptObj.seen} / {promptObj.total}
              </span>
            </div>
            <div className="prompt-text">{promptObj.text}</div>
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          <button className="btn btn-primary btn-sm" onClick={addLog}>
            +1 раз
          </button>
        </div>
        <div className="rating-strip" style={{ marginBottom: 6 }}>
          {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
            <button
              key={n}
              type="button"
              className={`rate-btn ${newLogRating === n ? 'active' : ''}`}
              onClick={() => setNewLogRating(newLogRating === n ? null : n)}
            >
              {n}
            </button>
          ))}
        </div>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Необязательная заметка к этому разу..."
        />
      </div>

      <div className="field">
        <label>История ({(item.logs || []).length})</label>
        {(() => {
          const resolvedRatings = resolveLogRatings(item.logs || [], item.rating);
          return [...(item.logs || [])].reverse().map((lg) => {
            const shownRating = resolvedRatings.byLogId[lg.id];
          const isEditing = editingLogId === lg.id;
          return (
            <div key={lg.id} className="log-item">
              <div className="log-head">
                <span>
                  {fmtDate(lg.date)}
                  {shownRating != null ? ` · ${shownRating}/10` : ''}
                </span>
                <span style={{ display: 'inline-flex', gap: 10 }}>
                  {!isEditing && (
                    <button className="small" onClick={() => startEditLog(lg)}>
                      Изм.
                    </button>
                  )}
                  {(item.logs || []).length > 1 &&
                    (confirmDelLogId === lg.id ? (
                      <>
                        <button
                          className="small"
                          style={{ color: 'var(--danger)' }}
                          onClick={() => {
                            const nextLogs = item.logs.filter((x) => x.id !== lg.id);
                            onUpdate({
                              ...item,
                              rating: computeEffectiveRating(nextLogs, nextLogs.length ? item.rating : null),
                              logs: nextLogs,
                              updated_at: new Date().toISOString(),
                            });
                            setConfirmDelLogId(null);
                          }}
                        >
                          Точно удалить
                        </button>
                        <button className="small" onClick={() => setConfirmDelLogId(null)}>
                          Отмена
                        </button>
                      </>
                    ) : (
                      <button
                        className="small"
                        style={{ color: 'var(--danger)' }}
                        onClick={() => {
                          setEditingLogId(null);
                          setConfirmDelLogId(lg.id);
                        }}
                      >
                        Удалить
                      </button>
                    ))}
                </span>
              </div>
              {isEditing ? (
                <div className="log-edit-box">
                  <input
                    type="date"
                    value={editLogDate}
                    onChange={(e) => setEditLogDate(e.target.value)}
                  />
                  <div className="rating-strip">
                    {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                      <button
                        key={n}
                        type="button"
                        className={`rate-btn ${editLogRating === n ? 'active' : ''}`}
                        onClick={() => setEditLogRating(editLogRating === n ? null : n)}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                  <textarea
                    value={editLogNote}
                    onChange={(e) => setEditLogNote(e.target.value)}
                    placeholder="Текст заметки..."
                  />
                  <div className="log-edit-actions">
                    <button className="btn btn-ghost btn-sm" onClick={() => setEditingLogId(null)}>
                      Отмена
                    </button>
                    <button className="btn btn-primary btn-sm" onClick={() => saveEditLog(lg.id)}>
                      Сохранить
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {lg.prompt && (
                    <div className="small" style={{ marginBottom: 4 }}>
                      — {lg.prompt}
                    </div>
                  )}
                  {lg.note ? (
                    <div style={{ fontSize: 14, lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>{lg.note}</div>
                  ) : (
                    <div className="small">без заметки</div>
                  )}
                </>
              )}
            </div>
          );
          });
        })()}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 18 }}>
        {!confirmDel ? (
          <button className="btn btn-danger btn-sm" onClick={() => setConfirmDel(true)}>
            Удалить
          </button>
        ) : (
          <div style={{ display: 'flex', gap: 6 }}>
            <button className="btn btn-danger btn-sm" onClick={() => onDelete(item.id)}>
              Точно удалить
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => setConfirmDel(false)}>
              Отмена
            </button>
          </div>
        )}
        <button className="btn btn-ghost" onClick={onClose}>
          Закрыть
        </button>
      </div>
    </Modal>
  );
}
