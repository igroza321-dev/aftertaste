import type {
  MediaItem,
  MediaLog,
  PendingDeletes,
  SupabaseAuthResponse,
  SupabaseConfig,
  SupabaseItemRow,
  SupabaseLogRow,
  SyncedIds,
} from '../types';

export interface AuthSessionResult {
  token: string;
  refreshToken: string;
  expiresAt: number;
  userId: string;
  email: string;
}

export interface SignUpResult {
  needsConfirmation: boolean;
  session: AuthSessionResult | null;
}

export function normalizeBatchKeys<T extends Record<string, unknown>>(rows: T[]): Record<string, unknown>[] {
  const keys = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
  return rows.map((r) => {
    const out: Record<string, unknown> = {};
    keys.forEach((k) => {
      out[k] = r[k] === undefined ? null : r[k];
    });
    return out;
  });
}

function getHeaders(cfg: SupabaseConfig, includePrefer = true): HeadersInit {
  const base: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: cfg.anonKey,
    Authorization: `Bearer ${cfg.token || cfg.anonKey}`,
  };
  if (includePrefer) {
    base.Prefer = 'resolution=merge-duplicates,return=minimal';
  }
  return base;
}

function parseSession(data: SupabaseAuthResponse, fallbackEmail: string): AuthSessionResult | null {
  if (!data.access_token) return null;
  const expiresAt =
    typeof data.expires_at === 'number'
      ? data.expires_at * 1000
      : Date.now() + (typeof data.expires_in === 'number' ? data.expires_in : 3600) * 1000;
  return {
    token: data.access_token,
    refreshToken: data.refresh_token ?? '',
    expiresAt,
    userId: data.user?.id ?? '',
    email: data.user?.email ?? fallbackEmail,
  };
}

export async function signInSupabase(
  url: string,
  anonKey: string,
  email: string,
  password: string,
): Promise<AuthSessionResult> {
  const cleanUrl = url.replace(/\/+$/, '');
  const res = await fetch(`${cleanUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: anonKey },
    body: JSON.stringify({ email: email.trim(), password }),
  });
  const data = (await res.json()) as SupabaseAuthResponse;
  if (!res.ok) throw new Error(data.error_description ?? data.msg ?? 'Ошибка входа Supabase');
  const session = parseSession(data, email.trim());
  if (!session) throw new Error('Supabase не вернул access_token');
  return session;
}

export async function signUpSupabase(
  url: string,
  anonKey: string,
  email: string,
  password: string,
): Promise<SignUpResult> {
  const cleanUrl = url.replace(/\/+$/, '');
  const res = await fetch(`${cleanUrl}/auth/v1/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: anonKey },
    body: JSON.stringify({ email: email.trim(), password }),
  });
  const data = (await res.json()) as SupabaseAuthResponse;
  if (!res.ok) throw new Error(data.error_description ?? data.msg ?? 'Ошибка регистрации Supabase');
  const session = parseSession(data, email.trim());
  return {
    needsConfirmation: !session,
    session,
  };
}

export async function refreshSessionSupabase(cfg: SupabaseConfig): Promise<SupabaseConfig> {
  if (!cfg.url || !cfg.anonKey || !cfg.refreshToken) {
    throw new Error('Нет refresh_token для обновления сессии.');
  }
  const cleanUrl = cfg.url.replace(/\/+$/, '');
  const res = await fetch(`${cleanUrl}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: cfg.anonKey },
    body: JSON.stringify({ refresh_token: cfg.refreshToken }),
  });
  const data = (await res.json()) as SupabaseAuthResponse;
  if (!res.ok) {
    throw new Error(data.error_description ?? data.msg ?? 'Сессия истекла, войдите снова');
  }
  const session = parseSession(data, cfg.email);
  if (!session) throw new Error('Сессия истекла, войдите снова');
  return {
    ...cfg,
    token: session.token,
    refreshToken: session.refreshToken || cfg.refreshToken,
    expiresAt: session.expiresAt,
    userId: session.userId || cfg.userId,
    email: session.email || cfg.email,
  };
}

export async function ensureValidSession(cfg: SupabaseConfig): Promise<SupabaseConfig> {
  if (!cfg.url || !cfg.anonKey || !cfg.token) {
    throw new Error('Сначала выполните вход в Supabase.');
  }
  const stillValid = cfg.expiresAt > 0 && cfg.expiresAt > Date.now() + 60_000;
  if (stillValid || !cfg.refreshToken) {
    return cfg;
  }
  return refreshSessionSupabase(cfg);
}

export async function deleteRowsFromSupabase(
  cfg: SupabaseConfig,
  pending: PendingDeletes,
): Promise<{ remaining: PendingDeletes; deletedItems: number; deletedLogs: number }> {
  const cleanUrl = cfg.url.replace(/\/+$/, '');
  const headers = getHeaders(cfg, false);
  const remainingLogs: string[] = [];
  const remainingItems: string[] = [];
  let deletedLogs = 0;
  let deletedItems = 0;

  for (const logId of pending.logIds) {
    try {
      const res = await fetch(`${cleanUrl}/rest/v1/media_logs?id=eq.${encodeURIComponent(logId)}`, {
        method: 'DELETE',
        headers,
      });
      if (res.ok) deletedLogs += 1;
      else remainingLogs.push(logId);
    } catch {
      remainingLogs.push(logId);
    }
  }

  for (const itemId of pending.itemIds) {
    try {
      const res = await fetch(`${cleanUrl}/rest/v1/media_items?id=eq.${encodeURIComponent(itemId)}`, {
        method: 'DELETE',
        headers,
      });
      if (res.ok) deletedItems += 1;
      else remainingItems.push(itemId);
    } catch {
      remainingItems.push(itemId);
    }
  }

  return {
    remaining: { itemIds: remainingItems, logIds: remainingLogs },
    deletedItems,
    deletedLogs,
  };
}

export async function pushToSupabase(
  cfg: SupabaseConfig,
  items: MediaItem[],
): Promise<{ items: number; logs: number; itemIds: string[]; logIds: string[] }> {
  if (!cfg.url || !cfg.anonKey || !cfg.token || !cfg.userId) {
    throw new Error('Сначала выполните вход в Supabase.');
  }
  const cleanUrl = cfg.url.replace(/\/+$/, '');
  const userItems = items.filter((it) => !it.is_demo);
  if (!userItems.length) return { items: 0, logs: 0, itemIds: [], logIds: [] };

  const itemRows: SupabaseItemRow[] = userItems.map((it) => ({
    id: it.id,
    user_id: cfg.userId,
    title: it.title,
    creator: it.creator || '',
    type: it.type,
    year: it.year ? Number(it.year) : null,
    cover_url: /^https?:\/\//i.test(it.cover_url || '') ? it.cover_url : '',
    rating: it.rating != null ? Number(it.rating) : null,
    status: it.status || 'completed',
    created_at: it.created_at,
    updated_at: it.updated_at,
  }));

  const r1 = await fetch(`${cleanUrl}/rest/v1/media_items?on_conflict=id`, {
    method: 'POST',
    headers: getHeaders(cfg),
    body: JSON.stringify(normalizeBatchKeys(itemRows as unknown as Record<string, unknown>[])),
  });
  if (!r1.ok) throw new Error(await r1.text());

  const allLogs: SupabaseLogRow[] = userItems.flatMap((it) =>
    (it.logs || []).map((lg) => ({
      id: lg.id,
      user_id: cfg.userId,
      item_id: it.id,
      log_date: lg.date,
      prompt: lg.prompt || '',
      note: lg.note || '',
      rating: lg.rating != null ? Number(lg.rating) : null,
    })),
  );
  if (allLogs.length) {
    const r2 = await fetch(`${cleanUrl}/rest/v1/media_logs?on_conflict=id`, {
      method: 'POST',
      headers: getHeaders(cfg),
      body: JSON.stringify(normalizeBatchKeys(allLogs as unknown as Record<string, unknown>[])),
    });
    if (!r2.ok) {
      const errText = await r2.text();
      if (/rating|column|schema cache/i.test(errText)) {
        const legacyLogs: Omit<SupabaseLogRow, 'rating'>[] = allLogs.map((lg) => ({
          id: lg.id,
          user_id: lg.user_id,
          item_id: lg.item_id,
          log_date: lg.log_date,
          prompt: lg.prompt,
          note: lg.note,
        }));
        const r2Fallback = await fetch(`${cleanUrl}/rest/v1/media_logs?on_conflict=id`, {
          method: 'POST',
          headers: getHeaders(cfg),
          body: JSON.stringify(normalizeBatchKeys(legacyLogs as unknown as Record<string, unknown>[])),
        });
        if (!r2Fallback.ok) throw new Error(await r2Fallback.text());
      } else {
        throw new Error(errText);
      }
    }
  }
  return {
    items: itemRows.length,
    logs: allLogs.length,
    itemIds: itemRows.map((x) => x.id),
    logIds: allLogs.map((x) => x.id),
  };
}

export async function pullFromSupabase(cfg: SupabaseConfig): Promise<MediaItem[]> {
  if (!cfg.url || !cfg.anonKey || !cfg.token) {
    throw new Error('Сначала выполните вход в Supabase.');
  }
  const cleanUrl = cfg.url.replace(/\/+$/, '');
  const h: HeadersInit = { apikey: cfg.anonKey, Authorization: `Bearer ${cfg.token}` };
  const [r1, r2] = await Promise.all([
    fetch(`${cleanUrl}/rest/v1/media_items?select=*&order=updated_at.desc`, { headers: h }),
    fetch(`${cleanUrl}/rest/v1/media_logs?select=*&order=log_date.asc`, { headers: h }),
  ]);
  if (!r1.ok) throw new Error(await r1.text());
  if (!r2.ok) throw new Error(await r2.text());
  const rows = (await r1.json()) as SupabaseItemRow[];
  const logs = (await r2.json()) as SupabaseLogRow[];
  const logMap: Record<string, MediaLog[]> = {};
  logs.forEach((lg) => {
    const list = (logMap[lg.item_id] ??= []);
    list.push({
      id: lg.id,
      date: lg.log_date ?? lg.date ?? '',
      prompt: lg.prompt ?? '',
      note: lg.note ?? '',
      rating: lg.rating != null ? Number(lg.rating) : null,
    });
  });
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    creator: row.creator ?? '',
    type: row.type,
    year: row.year ?? '',
    cover_url: row.cover_url ?? '',
    rating: row.rating != null ? Number(row.rating) : null,
    status: row.status ?? 'completed',
    is_demo: false,
    logs: logMap[row.id] ?? [],
    created_at: row.created_at,
    updated_at: row.updated_at,
  }));
}

export function mergePulledItems(
  localItems: MediaItem[],
  remoteItems: MediaItem[],
  pending: PendingDeletes,
  syncedIds: SyncedIds,
): { mergedItems: MediaItem[]; newSyncedIds: SyncedIds } {
  const pendingItemSet = new Set(pending.itemIds);
  const pendingLogSet = new Set(pending.logIds);
  const prevSyncedItems = new Set(syncedIds.itemIds);
  const prevSyncedLogs = new Set(syncedIds.logIds);

  const remoteItemIds = new Set<string>();
  const remoteLogIds = new Set<string>();
  const cleanRemote: MediaItem[] = [];

  for (const r of remoteItems) {
    if (pendingItemSet.has(r.id)) continue;
    remoteItemIds.add(r.id);
    const logs = (r.logs || []).filter((l) => !pendingLogSet.has(l.id));
    logs.forEach((l) => remoteLogIds.add(l.id));
    cleanRemote.push({ ...r, logs });
  }

  const localUserMap = new Map<string, MediaItem>();
  const demoItems: MediaItem[] = [];
  const unsyncedLocalItems: MediaItem[] = [];

  for (const it of localItems) {
    if (it.is_demo) {
      demoItems.push(it);
      continue;
    }
    if (pendingItemSet.has(it.id)) continue;
    localUserMap.set(it.id, it);
    if (!remoteItemIds.has(it.id) && !prevSyncedItems.has(it.id)) {
      const cleanLogs = (it.logs || []).filter((l) => !pendingLogSet.has(l.id));
      unsyncedLocalItems.push({ ...it, logs: cleanLogs });
    }
  }

  const mergedRemote = cleanRemote.map((r) => {
    const loc = localUserMap.get(r.id);
    if (loc && loc.updated_at && r.updated_at && loc.updated_at > r.updated_at) {
      const keptLogs = (loc.logs || []).filter(
        (l) => !pendingLogSet.has(l.id) && (remoteLogIds.has(l.id) || !prevSyncedLogs.has(l.id)),
      );
      return { ...loc, logs: keptLogs };
    }
    return r;
  });

  return {
    mergedItems: [...mergedRemote, ...unsyncedLocalItems, ...demoItems],
    newSyncedIds: {
      itemIds: Array.from(remoteItemIds),
      logIds: Array.from(remoteLogIds),
    },
  };
}
