export type MediaType = 'album' | 'film' | 'game' | 'anime' | 'series' | 'book';

export type MediaStatus = 'completed' | 'in_progress';

export type ThemeId =
  | 'pine'
  | 'alabaster'
  | 'obsidian'
  | 'moss'
  | 'teal'
  | 'vermilion'
  | 'paperpine'
  | 'rosequartz'
  | 'acid'
  | 'gallerygray';

export type TabId = 'shelf' | 'notes' | 'stats';

export type PeriodId = 'all' | 'month' | 'year' | 'custom';

export type SyncState = 'idle' | 'syncing' | 'ok' | 'error';

export interface MediaLog {
  id: string;
  date: string;
  prompt: string;
  note: string;
  rating?: number | null;
}

export interface MediaItem {
  id: string;
  title: string;
  creator: string;
  type: MediaType;
  year: number | '';
  cover_url: string;
  rating: number | null;
  status: MediaStatus;
  is_demo: boolean;
  logs: MediaLog[];
  created_at: string;
  updated_at: string;
}

export interface ApiKeys {
  tmdb: string;
  rawg: string;
}

export interface SupabaseConfig {
  url: string;
  anonKey: string;
  email: string;
  token: string;
  refreshToken: string;
  expiresAt: number;
  userId: string;
}

export interface SupabaseAuthResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  expires_at?: number;
  user?: {
    id?: string;
    email?: string;
  };
  error_description?: string;
  msg?: string;
}

export interface PendingDeletes {
  itemIds: string[];
  logIds: string[];
}

export interface SyncedIds {
  itemIds: string[];
  logIds: string[];
}

export interface SupabaseItemRow {
  id: string;
  user_id?: string;
  title: string;
  creator: string | null;
  type: MediaType;
  year: number | null;
  cover_url: string | null;
  rating: number | null;
  status: MediaStatus;
  created_at: string;
  updated_at: string;
}

export interface SupabaseLogRow {
  id: string;
  user_id?: string;
  item_id: string;
  log_date?: string;
  date?: string;
  prompt: string | null;
  note: string | null;
  rating?: number | null;
}

export interface CoverSearchResult {
  title: string;
  creator: string;
  year: number | string;
  cover_url: string;
}

export interface PromptDraw {
  text: string;
  seen: number;
  total: number;
}

export interface PromptDeckState {
  order: number[];
  pos: number;
}

export interface ThemeDef {
  id: ThemeId;
  name: string;
  sub: string;
  bg: string;
  ac: string;
}

export interface FormatDef {
  label: string;
  plural: string;
  code: string;
  primary: boolean;
}
