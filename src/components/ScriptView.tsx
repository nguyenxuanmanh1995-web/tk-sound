import React, { useState } from 'react';
import type { Scene, ScriptLine } from '../types';
import { lineKey } from '../services/scriptFormat';

interface ScriptViewProps {
  scene: Scene;
  onChange: (patch: Partial<Scene>) => void;
  onLoadFormat: (file: File) => Promise<void>;
}

const PAGE_WIDTH = 9360; // bề rộng vùng chữ của trang Word (đơn vị twip)
const percent = (v?: number) => (v && v > 0 ? `${Math.min(45, (v / PAGE_WIDTH) * 100)}%` : undefined);
const lower = (s: string) => lineKey(s).toLocaleLowerCase('vi-VN');

/** Khi không có định dạng Word: đoán bố cục kịch bản */
function guessLayout(lines: string[]) {
  let afterName = false;
  return lines.map((line, i) => {
    const isName =
      i > 0 &&
      line.length <= 30 &&
      line.split(/\s+/).length <= 5 &&
      !/[.,!?…:;"“”]/.test(line) &&
      !line.startsWith('(') &&
      !/^cut\s*to/i.test(line);
    if (i === 0) return 'heading';
    if (isName) {
      afterName = true;
      return 'name';
    }
    if (afterName && line.startsWith('(')) return 'paren';
    if (afterName) {
      afterName = false;
      return 'dialogue';
    }
    return 'action';
  });
}

const GUESS_CLASS: Record<string, string> = {
  heading: 'font-bold underline uppercase mb-3',
  name: 'text-center uppercase mt-3',
  paren: 'italic pl-[18%] pr-[10%]',
  dialogue: 'pl-[12%] pr-[10%] mb-2',
  action: 'mb-2',
};

export const ScriptView: React.FC<ScriptViewProps> = ({ scene, onChange, onLoadFormat }) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [message, setMessage] = useState('');

  const text = scene.scriptText ?? '';
  const original = scene.originalScriptText ?? text;
  const originalKeys = new Set(original.split('\n').map(lower));
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const tag = lines[0]?.match(/^\[\s*p[dđ]\s*([^\]]+?)\s*\]/i);
  const shown = lines.map((l, i) => (i === 0 && tag ? l.slice(tag[0].length).trim() : l));
  const formats = new Map<string, ScriptLine>((scene.scriptLines ?? []).map((l) => [l.key, l]));
  const guessed = guessLayout(shown);

  const startEdit = () => {
    setDraft(shown.join('\n'));
    setEditing(true);
  };

  const save = () => {
    const [first = '', ...rest] = draft.split('\n');
    const next = [tag ? `${tag[0]} ${first}` : first, ...rest].join('\n');
    onChange({ scriptText: next, originalScriptText: original });
    setEditing(false);
  };

  const loadFormat = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      await onLoadFormat(file);
      setMessage('Đã lấy định dạng từ file Word.');
    } catch {
      setMessage('Không đọc được file này. Hãy chọn đúng file .docx của tập.');
    }
  };

  const buttonClass = 'flex-1 rounded-lg py-2 text-xs font-medium border border-slate-700 bg-slate-800 text-slate-200';

  return (
    <div className="space-y-2">
      {editing ? (
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={16}
          className="w-full rounded-xl bg-black border border-amber-500 p-3 text-base text-white"
          style={{ fontFamily: '"Times New Roman", Tinos, serif' }}
        />
      ) : (
        <div
          className="rounded-xl bg-black border border-slate-800 p-3 text-base text-white leading-snug break-words"
          style={{ fontFamily: '"Times New Roman", Tinos, serif' }}
        >
          {shown.map((line, i) => {
            const format = formats.get(lower(line));
            const changed = !originalKeys.has(lower(lines[i]));
            const number = i === 0 && tag ? `${tag[1]}. ` : '';
            if (!format) {
              return (
                <p key={i} className={`${GUESS_CLASS[guessed[i]]} ${changed ? 'text-yellow-300' : ''}`}>
                  {number}
                  {line}
                </p>
              );
            }
            return (
              <p
                key={i}
                className="mb-1.5"
                style={{ textAlign: format.align, paddingLeft: percent(format.left), paddingRight: percent(format.right) }}
              >
                {number && <strong>{number}</strong>}
                {format.runs.map((run, j) => (
                  <span
                    key={j}
                    style={{
                      fontWeight: run.b ? 700 : undefined,
                      fontStyle: run.i ? 'italic' : undefined,
                      textDecoration: run.u ? 'underline' : undefined,
                    }}
                  >
                    {run.t}
                  </span>
                ))}
              </p>
            );
          })}
        </div>
      )}

      <div className="flex gap-2">
        {editing ? (
          <>
            <button onClick={save} className="flex-1 rounded-lg py-2 text-xs font-semibold bg-amber-500 text-slate-950">
              Lưu sửa đổi
            </button>
            <button onClick={() => setEditing(false)} className={buttonClass}>
              Hủy
            </button>
          </>
        ) : (
          <>
            <button onClick={startEdit} className={buttonClass}>
              Sửa kịch bản
            </button>
            {scene.originalScriptText && scene.originalScriptText !== text && (
              <button
                onClick={() => {
                  if (window.confirm('Bỏ mọi sửa đổi, quay về bản gốc?')) onChange({ scriptText: original });
                }}
                className={buttonClass}
              >
                Về bản gốc
              </button>
            )}
          </>
        )}
      </div>

      {!editing && !scene.scriptLines?.length && (
        <label className="block text-center rounded-lg py-2 text-xs border border-dashed border-slate-600 text-slate-300">
          Lấy định dạng từ file Word của tập này (không tốn lượt AI)
          <input type="file" accept=".docx" className="hidden" onChange={loadFormat} />
        </label>
      )}
      {message && <p className="text-[11px] text-amber-300">{message}</p>}
    </div>
  );
};
