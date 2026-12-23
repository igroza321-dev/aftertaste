import type { ApiKeys, CoverSearchResult, MediaItem, MediaType } from '../types';

export function isSafeHttpUrl(url: string | null | undefined): boolean {
  return typeof url === 'string' && /^https?:\/\//i.test(url.trim());
}

interface ItunesResult {
  collectionName?: string;
  artistName?: string;
  releaseDate?: string;
  artworkUrl100?: string;
}

interface JikanResult {
  title?: string;
  studios?: Array<{ name?: string }>;
  year?: number;
  aired?: { from?: string };
  images?: { jpg?: { large_image_url?: string; image_url?: string } };
}

interface TmdbResult {
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string;
}

interface RawgResult {
  name?: string;
  released?: string;
  background_image?: string;
}

export async function searchCovers(
  type: MediaType,
  query: string,
  keys: Partial<ApiKeys> = {},
): Promise<CoverSearchResult[]> {
  const q = query.trim();
  if (q.length < 2) return [];

  if (type === 'album') {
    const res = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=album&limit=8`);
    if (!res.ok) throw new Error('iTunes Search недоступен');
    const data = (await res.json()) as { results?: ItunesResult[] };
    return (data.results ?? []).map((r) => ({
      title: r.collectionName ?? '',
      creator: r.artistName ?? '',
      year: r.releaseDate ? Number(r.releaseDate.slice(0, 4)) : '',
      cover_url: r.artworkUrl100 ? r.artworkUrl100.replace('100x100bb', '600x600bb') : '',
    }));
  }

  if (type === 'anime') {
    const res = await fetch(`https://api.jikan.moe/v4/anime?q=${encodeURIComponent(q)}&limit=8`);
    if (!res.ok) throw new Error('Jikan API недоступен');
    const data = (await res.json()) as { data?: JikanResult[] };
    return (data.data ?? []).map((r) => ({
      title: r.title ?? '',
      creator: r.studios?.[0]?.name ?? '',
      year: r.year ?? (r.aired?.from ? Number(r.aired.from.slice(0, 4)) : ''),
      cover_url: r.images?.jpg?.large_image_url ?? r.images?.jpg?.image_url ?? '',
    }));
  }

  if ((type === 'film' || type === 'series') && keys.tmdb) {
    const endpoint = type === 'series' ? 'tv' : 'movie';
    const res = await fetch(
      `https://api.themoviedb.org/3/search/${endpoint}?api_key=${encodeURIComponent(keys.tmdb)}&language=ru-RU&query=${encodeURIComponent(q)}`,
    );
    if (!res.ok) throw new Error('TMDB API недоступен');
    const data = (await res.json()) as { results?: TmdbResult[] };
    return (data.results ?? []).slice(0, 8).map((r) => ({
      title: r.title ?? r.name ?? '',
      creator: '',
      year: (r.release_date ?? r.first_air_date ?? '').slice(0, 4) || '',
      cover_url: r.poster_path ? `https://image.tmdb.org/t/p/w500${r.poster_path}` : '',
    }));
  }

  if (type === 'game' && keys.rawg) {
    const res = await fetch(
      `https://api.rawg.io/api/games?key=${encodeURIComponent(keys.rawg)}&page_size=8&search=${encodeURIComponent(q)}`,
    );
    if (!res.ok) throw new Error('RAWG API недоступен');
    const data = (await res.json()) as { results?: RawgResult[] };
    return (data.results ?? []).map((r) => ({
      title: r.name ?? '',
      creator: '',
      year: r.released ? Number(r.released.slice(0, 4)) : '',
      cover_url: r.background_image ?? '',
    }));
  }

  return [];
}

export async function fetchFirstCoverUrl(item: Pick<MediaItem, 'type' | 'title' | 'creator'>): Promise<string> {
  try {
    const results = await searchCovers(item.type, `${item.title} ${item.creator ?? ''}`.trim());
    const hit = results.find((r) => isSafeHttpUrl(r.cover_url));
    return hit ? hit.cover_url : '';
  } catch {
    return '';
  }
}
