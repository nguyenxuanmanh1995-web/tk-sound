import React, { useState } from 'react';
import type { ScriptProject, ShotRecord } from '../types';
import { round1, shootingTotals } from '../services/shooting';
import { readDocxPageCount } from '../services/scriptFormat';

interface PagesProgressProps {
  projects: ScriptProject[];
  records: ShotRecord[];
  onSetPages: (projectId: string, pages: number) => void;
}

const FILM_EPISODES = 29; // phim dài 28-30 tập

const episodeOf = (text: string) => Number(text.normalize('NFC').match(/tập\s*(\d+)/i)?.[1] ?? 0);

export const PagesProgress: React.FC<PagesProgressProps> = ({ projects, records, onSetPages }) => {
  const [message, setMessage] = useState('');
  const { days, pages, unknown } = shootingTotals(records);
  const counted = projects.filter((p) => p.pageCount);
  const total = counted.reduce((sum, p) => sum + (p.pageCount ?? 0), 0);
  const estimate = counted.length ? Math.round((total / counted.length) * FILM_EPISODES) : 0;
  const percent = total ? Math.min(100, (pages / total) * 100) : 0;

  const readFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []) as File[];
    e.target.value = '';
    const failed: string[] = [];
    let done = 0;
    for (const file of files) {
      const episode = episodeOf(file.name);
      const project = projects.find((p) => episodeOf(`${p.fileName} ${p.episodeName}`) === episode);
      const count = await readDocxPageCount(file).catch(() => 0);
      if (episode && project && count) {
        onSetPages(project.id, count);
        done++;
      } else failed.push(file.name);
    }
    setMessage(`Đã đếm ${done} tập.${failed.length ? ` Chưa đếm được: ${failed.join(', ')}` : ''}`);
  };

  const sorted = [...projects].sort(
    (a, b) => episodeOf(`${a.fileName} ${a.episodeName}`) - episodeOf(`${b.fileName} ${b.episodeName}`)
  );

  return (
    <div className="rounded-2xl bg-slate-900 border border-emerald-700 p-4 space-y-2">
      <h2 className="font-semibold text-emerald-400">Tiến độ quay</h2>
      <p className="text-lg font-bold text-slate-100">
        {pages} / {total} trang
      </p>
      <div className="h-3 rounded-full bg-slate-800 overflow-hidden">
        <div className="h-full bg-emerald-500" style={{ width: `${percent}%` }} />
      </div>
      <p className="text-xs text-slate-300">
        Đã quay {days} ngày. Tổng trên tính {counted.length}/{projects.length} tập đã nạp
        {estimate ? `; cả phim ${FILM_EPISODES} tập ước khoảng ${estimate} trang (còn ${round1(Math.max(0, estimate - pages))}).` : '.'}
      </p>
      {unknown > 0 && (
        <p className="text-xs text-amber-300">
          {unknown} ngày đã quay chưa có số trang. Hãy nạp bảng lịch Excel của các ngày đó.
        </p>
      )}
      <label className="block text-center rounded-xl border border-emerald-600 text-emerald-300 py-2.5 text-xs font-semibold">
        Đếm trang từ file Word (chọn nhiều file, không tốn lượt)
        <input type="file" accept=".docx" multiple className="hidden" onChange={readFiles} />
      </label>
      {message && <p className="text-xs text-amber-300">{message}</p>}
      <details className="text-xs text-slate-300">
        <summary>Sửa số trang từng tập</summary>
        {sorted.map((p) => (
          <label key={p.id} className="flex items-center justify-between gap-2 mt-2">
            {p.episodeName}
            <input
              type="number"
              value={p.pageCount ?? ''}
              onChange={(e) => onSetPages(p.id, Number(e.target.value) || 0)}
              className="w-20 rounded-lg bg-slate-950 border border-slate-700 p-1.5 text-slate-100"
            />
          </label>
        ))}
      </details>
    </div>
  );
};
