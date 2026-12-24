import React, { useState } from 'react';
import type { ScheduleDay, ScheduleSceneEntry } from '../types';

interface ScheduleSearchProps {
  schedules: ScheduleDay[];
  onSelectDay: (dayId: string, sceneKeyText: string) => void;
  onAsk: (question: string) => Promise<string>;
}

const plain = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');

/** Hiểu câu hỏi kiểu "tập 1 pd 20 quay ngày nào" */
function parseQuery(query: string): { episode: number | null; scenes: string[] } {
  let text = plain(query);
  const ep = text.match(/(?:tap|ep)\s*(\d+)/);
  if (ep) text = text.replace(ep[0], ' ');
  const code = String.raw`\d+(?:\.\w+|[a-z])?(?![a-z0-9])`;
  const list = String.raw`${code}(?:\s*(?:,|\+|&|va)\s*${code})*`;
  const found =
    text.match(new RegExp(String.raw`(?:pd|phan\s*doan|canh)\s*(${list})`)) ??
    text.match(new RegExp(String.raw`(?:^|\s)(${list})`));
  return {
    episode: ep ? Number(ep[1]) : null,
    scenes: found ? (found[1].match(new RegExp(code, 'g')) ?? []) : [],
  };
}

function episodeOf(entry: ScheduleSceneEntry): number | null {
  const fromCode = plain(entry.sceneNumber).match(/tap\s*(\d+)/);
  const value = parseInt(String(entry.episode ?? '').replace(/^\D+/, ''), 10);
  return Number.isFinite(value) ? value : fromCode ? Number(fromCode[1]) : null;
}

/** "17+18" là hai phân đoạn; "11A", "11.1" thuộc PĐ 11 */
function hasScene(entry: ScheduleSceneEntry, wanted: string): boolean {
  return plain(entry.sceneNumber)
    .replace(/tap\s*\d+\s*/, '')
    .replace(/pd/g, '')
    .split(/[+,&;/]/)
    .map((c) => c.trim().replace(/\.0$/, ''))
    .some((c) => c === wanted || (/^\d+$/.test(wanted) && c.replace(/(\.\w+|[a-z])$/, '') === wanted));
}

const dateValue = (label: string) => {
  const m = label.match(/(\d{1,2})[./-](\d{1,2})(?:[./-](\d{4}))?/);
  return m ? Number(m[3] ?? 0) * 10000 + Number(m[2]) * 100 + Number(m[1]) : 0;
};

export const ScheduleSearch: React.FC<ScheduleSearchProps> = ({ schedules, onSelectDay, onAsk }) => {
  const [query, setQuery] = useState('');
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);

  const ask = async () => {
    setBusy(true);
    setAnswer('');
    try {
      setAnswer(await onAsk(query.trim()));
    } catch (e) {
      setAnswer(e instanceof Error ? e.message : 'Không hỏi được AI, hãy thử lại.');
    } finally {
      setBusy(false);
    }
  };
  const { episode, scenes } = parseQuery(query);
  const days = [...schedules].sort((a, b) => dateValue(a.dateLabel) - dateValue(b.dateLabel));

  const results = scenes.map((scene) => ({
    scene,
    hits: days.flatMap((day) =>
      day.entries
        .filter((e) => hasScene(e, scene) && (episode === null || episodeOf(e) === null || episodeOf(e) === episode))
        .map((entry) => ({ day, entry }))
    ),
  }));

  return (
    <div className="rounded-xl border border-slate-700 p-3 space-y-2">
      <input
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setAnswer('');
        }}
        placeholder="Hỏi về lịch quay..."
        className="w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm text-slate-100"
      />
      <button
        onClick={ask}
        disabled={busy || !query.trim()}
        className="w-full rounded-lg py-2 text-xs font-semibold bg-amber-500 text-slate-950 disabled:opacity-50"
      >
        {busy ? 'AI đang đọc lịch...' : 'Hỏi AI'}
      </button>
      {answer && <p className="text-sm text-slate-100 whitespace-pre-line">{answer}</p>}
      {results.map(({ scene, hits }) => (
        <div key={scene} className="space-y-1">
          <p className="text-xs font-semibold text-amber-300">
            {episode !== null ? `Tập ${episode} - ` : ''}PĐ {scene}:{' '}
            {hits.length ? `${new Set(hits.map((h) => h.day.id)).size} ngày quay` : 'không thấy trong lịch'}
          </p>
          {hits.map(({ day, entry }, i) => (
            <button
              key={`${day.id}_${i}`}
              onClick={() => onSelectDay(day.id, `${entry.episode ?? ''}|${entry.sceneNumber}`)}
              className="block w-full text-left rounded-lg bg-slate-800 p-2 text-xs text-slate-200"
            >
              <strong>{day.dateLabel}</strong> · PĐ {entry.sceneNumber}
              {episodeOf(entry) !== null ? ` · Tập ${episodeOf(entry)}` : ' · chưa rõ tập'}
              {entry.timeSlot ? ` · ${entry.timeSlot}` : ''}
              {entry.location ? ` · ${entry.location}` : ''}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
};
