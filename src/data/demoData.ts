import type { MediaItem, MediaLog, MediaStatus, MediaType } from '../types';

export function buildDemoItems(): MediaItem[] {
  const mk = (
    id: string,
    title: string,
    creator: string,
    type: MediaType,
    year: number,
    rating: number | null,
    status: MediaStatus,
    logs: MediaLog[],
    createdAt: string,
  ): MediaItem => ({
    id,
    title,
    creator,
    type,
    year,
    cover_url: '',
    rating,
    status,
    is_demo: true,
    logs,
    created_at: createdAt,
    updated_at: createdAt,
  });

  return [
    mk('demo-silksong', 'Hollow Knight: Silksong', 'Team Cherry', 'game', 2025, 10, 'in_progress', [
      { id: 'dlog-1', date: '2026-12-18', prompt: 'Какая деталь в мире ощущается особенно живой?', note: 'Шум колоколов и шёлковые нити на ветру в первом городе.' },
    ], '2026-12-18T19:00:00Z'),
    mk('demo-inscryption', 'Inscryption', 'Daniel Mullins Games', 'game', 2021, 9, 'completed', [
      { id: 'dlog-2', date: '2026-11-12', prompt: 'В какой момент произведение тебя по-настоящему удивило?', note: 'Когда стало понятно, что игра ломает собственные правила.' },
      { id: 'dlog-3', date: '2026-12-04', prompt: '', note: '' },
    ], '2026-11-12T20:00:00Z'),
    mk('demo-ln2', 'Little Nightmares II', 'Tarsier Studios', 'game', 2021, 8, 'completed', [
      { id: 'dlog-4', date: '2026-10-28', prompt: 'Какое освещение запомнилось сильнее всего?', note: 'Синеватый свет телевизора посреди серого дождя.' },
    ], '2026-10-28T21:00:00Z'),
    mk('demo-in-rainbows', 'In Rainbows', 'Radiohead', 'album', 2007, 10, 'completed', [
      { id: 'dlog-5', date: '2026-10-14', prompt: 'Если выбрать один трек, чтобы описать весь альбом — какой?', note: 'Weird Fishes / Arpeggi — идеально для ночной дороги.' },
      { id: 'dlog-6', date: '2026-11-29', prompt: '', note: '' },
      { id: 'dlog-7', date: '2026-12-20', prompt: '', note: '' },
    ], '2026-10-14T18:00:00Z'),
    mk('demo-ram', 'Random Access Memories', 'Daft Punk', 'album', 2013, 9, 'completed', [
      { id: 'dlog-8', date: '2026-11-03', prompt: 'Какой звук или инструмент хочется слушать отдельно?', note: 'Живая перкуссия в Georgio by Moroder.' },
    ], '2026-11-03T16:00:00Z'),
    mk('demo-blonde', 'Blonde', 'Frank Ocean', 'album', 2016, 9, 'completed', [
      { id: 'dlog-9', date: '2026-12-09', prompt: 'Какая погода или время суток подходят идеально?', note: 'Поздний вечер, когда уже всё стихло.' },
    ], '2026-12-09T22:00:00Z'),
    mk('demo-currents', 'Currents', 'Tame Impala', 'album', 2015, 8, 'completed', [
      { id: 'dlog-10', date: '2026-10-22', prompt: '', note: '' },
    ], '2026-10-22T15:00:00Z'),
    mk('demo-arrival', 'Arrival', 'Denis Villeneuve', 'film', 2016, 9, 'completed', [
      { id: 'dlog-11', date: '2026-10-19', prompt: 'Какой кадр застрял в памяти?', note: 'Силуэты в тумане у вертикальной стены.' },
      { id: 'dlog-12', date: '2026-12-15', prompt: '', note: '' },
    ], '2026-10-19T21:00:00Z'),
    mk('demo-past-lives', 'Past Lives', 'Celine Song', 'film', 2023, 8, 'completed', [
      { id: 'dlog-13', date: '2026-11-21', prompt: 'Что здесь не сказано вслух, но чувствуется?', note: 'Вся пауза на пирсе перед прощанием.' },
    ], '2026-11-21T20:30:00Z'),
    mk('demo-br2049', 'Blade Runner 2049', 'Denis Villeneuve', 'film', 2017, 10, 'completed', [
      { id: 'dlog-14', date: '2026-11-30', prompt: 'Какой цвет или свет тянется через всю историю?', note: 'Густой оранжевый воздух в пустыне.' },
    ], '2026-11-30T21:30:00Z'),
    mk('demo-look-back', 'Look Back', 'Kiyotaka Oshiyama', 'anime', 2024, 9, 'completed', [
      { id: 'dlog-15', date: '2026-12-06', prompt: 'Какой момент хочется перемотать ещё раз?', note: 'Бег под дождём по пустой дороге.' },
    ], '2026-12-06T18:30:00Z'),
    mk('demo-frieren', "Frieren: Beyond Journey's End", 'Madhouse', 'anime', 2023, 10, 'in_progress', [
      { id: 'dlog-16', date: '2026-12-19', prompt: 'Какая маленькая деталь выдаёт время?', note: 'Памятник героям, который постепенно зарастает цветами.' },
    ], '2026-12-19T17:00:00Z'),
  ];
}
