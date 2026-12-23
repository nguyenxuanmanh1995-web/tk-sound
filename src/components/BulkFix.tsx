import React, { useState } from 'react';
import type { BulkChange, OffTrackItem, Scene, ScriptProject } from '../types';

interface BulkFixProps {
  projects: ScriptProject[];
  offTracks: OffTrackItem[];
  defaultProjectId: string | null;
  labelOf: (projectId: string) => string;
  onRevise: (scenes: Scene[], items: OffTrackItem[], instruction: string) => Promise<{ changes: BulkChange[]; rule: string }>;
  onApply: (projectId: string, changes: BulkChange[], rule: string) => void;
}

const ACTION_LABEL = { update: 'Sửa', delete: 'Xóa', add: 'Thêm mới', keep: 'Giữ nguyên' };

export const BulkFix: React.FC<BulkFixProps> = ({ projects, offTracks, defaultProjectId, labelOf, onRevise, onApply }) => {
  const [open, setOpen] = useState(false);
  const [projectId, setProjectId] = useState(defaultProjectId ?? '');
  const [sceneText, setSceneText] = useState('');
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ projectId: string; changes: BulkChange[] } | null>(null);
  const [picked, setPicked] = useState<boolean[]>([]);
  const [rule, setRule] = useState('');
  const [remember, setRemember] = useState(false);

  const project = projects.find((p) => p.id === projectId) ?? projects[0];
  if (!project) return null;

  const boxClass = 'w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm text-slate-100';
  const plainButton = 'w-full rounded-lg py-2 text-xs font-medium border border-slate-700 bg-slate-800 text-slate-200';
  const mainButton = 'w-full rounded-lg py-2 text-xs font-semibold bg-amber-500 text-slate-950 disabled:opacity-50';

  const send = async () => {
    setError('');
    setResult(null);
    const wanted = sceneText.toLowerCase().split(/[\s,;]+/).filter(Boolean);
    const scenes = project.scenes.filter((s) => wanted.includes(s.sceneNumber.toLowerCase()));
    const missing = wanted.filter((w) => !scenes.some((s) => s.sceneNumber.toLowerCase() === w));
    if (!wanted.length || missing.length) {
      setError(missing.length ? `Tập này không có PĐ: ${missing.join(', ')}` : 'Hãy gõ số phân đoạn, vd: 3, 4');
      return;
    }
    if (scenes.length > 10) {
      setError('Mỗi lần sửa tối đa 10 phân đoạn.');
      return;
    }
    const items = offTracks.filter(
      (o) => o.projectId === project.id && wanted.includes(o.sceneNumber.toLowerCase())
    );
    setBusy(true);
    try {
      const revision = await onRevise(scenes, items, instruction.trim());
      setResult({ projectId: project.id, changes: revision.changes });
      setPicked(revision.changes.map((c) => c.action !== 'keep'));
      setRule(revision.rule);
      setRemember(Boolean(revision.rule));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không sửa được, hãy thử lại.');
    } finally {
      setBusy(false);
    }
  };

  const apply = () => {
    if (!result) return;
    onApply(result.projectId, result.changes.filter((_, i) => picked[i]), remember ? rule.trim() : '');
    setResult(null);
    setSceneText('');
    setInstruction('');
    setOpen(false);
  };

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className={plainButton}>
        Sửa nhiều PĐ bằng AI
      </button>
    );
  }

  return (
    <div className="rounded-xl border border-amber-500/40 p-3 space-y-2">
      <select
        value={project.id}
        onChange={(e) => {
          setProjectId(e.target.value);
          setResult(null);
        }}
        className={boxClass}
      >
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {labelOf(p.id)} - {p.fileName}
          </option>
        ))}
      </select>
      <input
        value={sceneText}
        onChange={(e) => setSceneText(e.target.value)}
        placeholder="Phân đoạn, vd: 3, 4"
        className={boxClass}
      />
      <textarea
        value={instruction}
        onChange={(e) => setInstruction(e.target.value)}
        rows={3}
        placeholder="Sai chỗ nào?"
        className={boxClass}
      />
      <button onClick={send} disabled={busy || !instruction.trim()} className={mainButton}>
        {busy ? 'AI đang đọc...' : 'Gửi AI'}
      </button>
      {error && <p className="text-xs text-rose-300">{error}</p>}

      {result && (
        <div className="space-y-2">
          <p className="text-xs font-semibold text-amber-300">AI đề xuất:</p>
          {result.changes.length === 0 && <p className="text-xs text-slate-300">Không có gì cần sửa.</p>}
          {result.changes.map((change, i) => (
            <label key={i} className="flex gap-2 border-t border-slate-800 pt-2">
              <input
                type="checkbox"
                checked={picked[i] ?? false}
                disabled={change.action === 'keep'}
                onChange={(e) => setPicked(picked.map((v, j) => (j === i ? e.target.checked : v)))}
              />
              <span className="flex-1 text-sm text-slate-100 whitespace-pre-line">
                <strong>
                  PĐ {change.sceneNumber} - {ACTION_LABEL[change.action]}
                </strong>
                {'\n'}
                {change.action === 'update' || change.action === 'add'
                  ? `${change.character}\n${change.lineOrDescription}`
                  : change.action === 'delete'
                    ? offTracks.find((o) => o.id === change.id)?.lineOrDescription
                    : ''}
                {change.reason ? `\n(${change.reason})` : ''}
                {change.action === 'delete' && offTracks.find((o) => o.id === change.id)?.photos?.length
                  ? '\nChú ý: ảnh đính kèm sẽ mất.'
                  : ''}
              </span>
            </label>
          ))}
          <label className="flex items-center gap-2 text-xs text-slate-300">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            Ghi nhớ quy tắc cho các lần phân tích sau
          </label>
          {remember && <textarea value={rule} onChange={(e) => setRule(e.target.value)} rows={2} className={boxClass} />}
          <button onClick={apply} disabled={!picked.some(Boolean)} className={mainButton}>
            Đồng ý các mục đã tích
          </button>
        </div>
      )}
      <button onClick={() => setOpen(false)} className={plainButton}>
        Đóng
      </button>
    </div>
  );
};
