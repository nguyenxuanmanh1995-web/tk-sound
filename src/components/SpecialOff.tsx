import React, { useState } from 'react';
import type { OffTrackItem, ScriptProject } from '../types';

interface SpecialOffProps {
  projects: ScriptProject[];
  activeProjectId: string | null;
  items: OffTrackItem[];
  onAdd: (item: OffTrackItem) => void;
  onToggle: (id: string) => void;
  onDelete: (id: string) => void;
}

export const SpecialOff: React.FC<SpecialOffProps> = ({ projects, activeProjectId, items, onAdd, onToggle, onDelete }) => {
  const [projectId, setProjectId] = useState('');
  const [scene, setScene] = useState('');
  const [character, setCharacter] = useState('');
  const [line, setLine] = useState('');
  const selected = projectId || activeProjectId || 'general';

  const labelOf = (id: string) => projects.find((p) => p.id === id)?.episodeName || 'Chung';
  const boxClass = 'w-full rounded-lg bg-slate-950 border border-slate-700 p-2.5 text-sm text-slate-100';

  const add = () => {
    onAdd({
      id: `off_special_${Date.now()}`,
      projectId: selected,
      sceneNumber: scene.trim(),
      character: character.trim() || 'Không rõ',
      type: 'OFF_SCREEN',
      lineOrDescription: line.trim(),
      note: 'OFF đặc biệt - ghi tại set',
      status: 'pending',
      isManual: true,
      special: true,
      createdAt: Date.now(),
    });
    setLine('');
  };

  // Chưa thu lên đầu, mới ghi lên trước
  const sorted = [...items].sort(
    (a, b) =>
      Number(a.status === 'recorded_on_set') - Number(b.status === 'recorded_on_set') || b.createdAt - a.createdAt
  );

  return (
    <div className="rounded-2xl border-2 border-red-600 bg-red-950/40 p-4 space-y-2">
      <h2 className="font-bold text-red-300">Thoại OFF đặc biệt</h2>
      <select value={selected} onChange={(e) => setProjectId(e.target.value)} className={boxClass}>
        <option value="general">Chung (không thuộc tập nào)</option>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.episodeName} - {p.title}
          </option>
        ))}
      </select>
      <div className="flex gap-2">
        <input value={scene} onChange={(e) => setScene(e.target.value)} placeholder="PĐ" className={boxClass} />
        <input value={character} onChange={(e) => setCharacter(e.target.value)} placeholder="Nhân vật" className={boxClass} />
      </div>
      <textarea
        value={line}
        onChange={(e) => setLine(e.target.value)}
        rows={3}
        placeholder="Lời thoại hoặc nội dung cần thu"
        className={boxClass}
      />
      <button
        onClick={add}
        disabled={!scene.trim() || !line.trim()}
        className="w-full rounded-xl bg-red-600 text-white font-semibold py-3 text-sm disabled:opacity-50"
      >
        Thêm OFF đặc biệt
      </button>

      {sorted.map((item) => {
        const done = item.status === 'recorded_on_set';
        return (
          <div
            key={item.id}
            className={`rounded-xl border p-3 space-y-1 ${done ? 'border-slate-700 opacity-60' : 'border-red-500 bg-red-600/20'}`}
          >
            <p className="text-xs font-bold text-red-300">
              {labelOf(item.projectId)} · PĐ {item.sceneNumber} · {item.character}
            </p>
            <p className="text-sm text-slate-100 whitespace-pre-line">{item.lineOrDescription}</p>
            <div className="flex gap-2 pt-1">
              <button
                onClick={() => onToggle(item.id)}
                className="flex-1 rounded-lg py-2 text-xs font-medium border border-slate-600 text-slate-200"
              >
                {done ? 'Đã thu (bấm để bỏ)' : 'Đánh dấu đã thu'}
              </button>
              <button
                onClick={() => {
                  if (window.confirm('Xóa mục OFF này?')) onDelete(item.id);
                }}
                className="rounded-lg px-3 py-2 text-xs border border-slate-600 text-rose-300"
              >
                Xóa
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
};
