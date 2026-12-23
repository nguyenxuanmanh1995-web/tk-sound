import React, { useState } from 'react';
import type { OffRevision } from '../types';

interface AiFixProps {
  onRevise: (instruction: string) => Promise<OffRevision>;
  onApply: (revision: OffRevision, rule: string) => void;
}

export const AiFix: React.FC<AiFixProps> = ({ onRevise, onApply }) => {
  const [open, setOpen] = useState(false);
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<OffRevision | null>(null);
  const [rule, setRule] = useState('');
  const [remember, setRemember] = useState(true);

  const close = () => {
    setOpen(false);
    setResult(null);
    setInstruction('');
    setError('');
  };

  const send = async () => {
    if (!instruction.trim()) return;
    setBusy(true);
    setError('');
    try {
      const revision = await onRevise(instruction.trim());
      setResult(revision);
      setRule(revision.rule);
      setRemember(Boolean(revision.rule));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không sửa được, hãy thử lại.');
    } finally {
      setBusy(false);
    }
  };

  const boxClass = 'w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm text-slate-100';
  const plainButton = 'flex-1 rounded-lg py-2 text-xs font-medium border border-slate-700 bg-slate-800 text-slate-200';
  const mainButton = 'flex-1 rounded-lg py-2 text-xs font-semibold bg-amber-500 text-slate-950 disabled:opacity-50';

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className={`w-full ${plainButton}`}>
        Sửa bằng AI
      </button>
    );
  }

  return (
    <div className="rounded-xl border border-amber-500/40 p-3 space-y-2">
      <textarea
        value={instruction}
        onChange={(e) => setInstruction(e.target.value)}
        rows={3}
        placeholder="Nói cho AI biết sai chỗ nào. VD: Câu của Khánh Vy đã thu tại set, chỉ giữ giọng bình luận."
        className={boxClass}
      />
      {error && <p className="text-xs text-rose-300">{error}</p>}
      {result && (
        <div className="space-y-2">
          <p className="text-xs font-semibold text-amber-300">AI đề xuất:</p>
          {result.remove ? (
            <p className="text-sm text-rose-300">Xóa hẳn ghi chú này (ảnh đính kèm cũng mất).</p>
          ) : (
            <p className="text-sm text-slate-100 whitespace-pre-line">
              <strong>{result.character}</strong>
              {'\n'}
              {result.lineOrDescription}
              {'\n'}
              <em>{result.note}</em>
            </p>
          )}
          <label className="flex items-center gap-2 text-xs text-slate-300">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            Ghi nhớ quy tắc này cho các lần phân tích sau
          </label>
          {remember && <textarea value={rule} onChange={(e) => setRule(e.target.value)} rows={2} className={boxClass} />}
        </div>
      )}
      <div className="flex gap-2">
        {result && (
          <button
            onClick={() => {
              onApply(result, remember ? rule.trim() : '');
              close();
            }}
            className={mainButton}
          >
            Đồng ý sửa
          </button>
        )}
        <button onClick={send} disabled={busy || !instruction.trim()} className={result ? plainButton : mainButton}>
          {busy ? 'AI đang sửa...' : result ? 'Sửa lại lần nữa' : 'Gửi AI'}
        </button>
        <button onClick={close} className={plainButton}>
          Hủy
        </button>
      </div>
    </div>
  );
};
