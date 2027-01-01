import React, { useState } from 'react';
import type { ScheduleDay, ShotRecord } from '../types';
import { dateKey, fixWeekday, pagesShot, round1, scenesOfDay, showDate, sortDays, toNumber, todayKey } from '../services/shooting';

/** Lịch cả ngày: bảng giống file Excel, hoặc ảnh lịch đã tải lên */
export const DaySchedule: React.FC<{ day: ScheduleDay }> = ({ day }) => {
  const [zoom, setZoom] = useState(false);
  if (day.image) {
    return (
      <div className="rounded-xl overflow-auto border border-slate-700 bg-white">
        <img
          src={day.image}
          alt="Lịch cả ngày"
          onClick={() => setZoom(!zoom)}
          className={zoom ? 'max-w-none w-[1400px]' : 'w-full'}
        />
      </div>
    );
  }
  if (!day.table) {
    return (
      <p className="text-xs text-slate-400 rounded-xl border border-dashed border-slate-700 p-3">
        Ngày này chưa có bảng lịch. Bấm "Nạp bảng lịch từ Excel" phía trên (không tốn lượt AI).
      </p>
    );
  }
  return (
    <div className="rounded-xl overflow-x-auto bg-white text-black" style={{ fontFamily: '"Times New Roman", Tinos, serif' }}>
      <p className="font-bold text-sm p-2">{day.table.title}</p>
      <table className="border-collapse text-xs">
        <thead>
          <tr>
            {day.table.header.map((h, i) => (
              <th key={i} className="border border-black px-2 py-1 whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {day.table.rows.map((row, i) => (
            <tr key={i}>
              {row.map((c, j) => (
                <td key={j} className={`border border-black px-2 py-1 align-top whitespace-pre-line ${c.length > 14 ? 'min-w-[140px]' : ''}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

interface ShotControlProps {
  day: ScheduleDay;
  record: ShotRecord | undefined;
  onChange: (record: ShotRecord) => void;
  question?: string;
}

/** Tích ngày đã quay, chọn đoạn còn thiếu */
export const ShotControl: React.FC<ShotControlProps> = ({ day, record, onChange, question }) => {
  const [choosing, setChoosing] = useState(false);
  const date = dateKey(day.dateLabel);
  if (!date || date > todayKey()) return null;
  const scenes = scenesOfDay(day);
  const missed = record?.missed ?? [];

  const save = (status: ShotRecord['status'], nextMissed: string[]) => {
    const next: ShotRecord = { date, status, missed: nextMissed, pages: 0, confirmed: true };
    next.pages = round1(pagesShot(day, next));
    onChange(next);
  };

  const full = record?.status === 'shot' && !missed.length;
  const partial = record?.status === 'shot' && missed.length > 0;
  const off = record?.status === 'off';
  const button = (on: boolean) =>
    `flex-1 rounded-lg py-2 text-xs font-semibold border ${on ? 'bg-emerald-600 border-emerald-500 text-white' : 'border-slate-700 bg-slate-800 text-slate-200'}`;

  return (
    <div className={`rounded-xl border p-3 space-y-2 ${question ? 'border-emerald-500 bg-emerald-950/40' : 'border-slate-700'}`}>
      <p className="text-sm font-semibold text-slate-100">
        {question ?? `Ngày ${showDate(date)}`}
        {record && !record.confirmed && !question ? ' (đang tính mặc định là quay đủ)' : ''}
      </p>
      <div className="flex gap-2">
        <button onClick={() => { save('shot', []); setChoosing(false); }} className={button(full)}>
          Quay đủ
        </button>
        <button onClick={() => setChoosing(!choosing)} className={button(partial || choosing)}>
          Quay thiếu
        </button>
        <button onClick={() => { save('off', []); setChoosing(false); }} className={button(off)}>
          Đoàn nghỉ
        </button>
      </div>
      {choosing && (
        <div className="space-y-1">
          <p className="text-xs text-slate-400">Tích vào đoạn CÒN THIẾU:</p>
          {scenes.map((scene, i) => (
            <label key={`${scene.key}_${i}`} className="flex items-center gap-2 text-sm text-slate-100 py-1">
              <input
                type="checkbox"
                checked={missed.includes(scene.key)}
                onChange={(e) =>
                  save('shot', e.target.checked ? [...missed, scene.key] : missed.filter((k) => k !== scene.key))
                }
              />
              {scene.label} ({scene.pages} trang)
            </label>
          ))}
        </div>
      )}
      {record?.status === 'shot' && <p className="text-xs text-emerald-300">Ngày này quay được {record.pages} trang.</p>}
    </div>
  );
};

/** Tổng số trang theo lịch của 1 ngày; lịch từ ảnh thì sửa được nếu AI đọc sai */
export const DayPages: React.FC<{ day: ScheduleDay; onSave: (day: ScheduleDay) => void }> = ({ day, onSave }) => {
  const scenes = scenesOfDay(day);
  const total = round1(scenes.reduce((sum, s) => sum + s.pages, 0));
  return (
    <div className="rounded-2xl border-2 border-emerald-600 bg-emerald-950/40 p-3.5 space-y-2">
      <p className="text-base font-bold text-emerald-300">
        {total ? `Lịch ngày này: ${total} trang` : 'Chưa có số trang của ngày này. Hãy tải lại ảnh lịch.'}
      </p>
      <details className="text-xs text-slate-200">
        <summary>Số trang từng phân đoạn</summary>
        {scenes.map((scene, i) => (
          <label key={`${scene.key}_${i}_${scene.pages}`} className="flex items-center justify-between gap-2 mt-2">
            {scene.label}
            {day.table ? (
              <span>{scene.pages} trang</span>
            ) : (
              <input
                inputMode="decimal"
                defaultValue={String(scene.pages).replace('.', ',')}
                onBlur={(e) => {
                  const pages = toNumber(e.target.value);
                  if (pages !== scene.pages) {
                    onSave({ ...day, entries: day.entries.map((entry, j) => (j === i ? { ...entry, pages } : entry)) });
                  }
                }}
                className="w-20 rounded-lg bg-slate-950 border border-slate-700 p-1.5 text-slate-100"
              />
            )}
          </label>
        ))}
      </details>
    </div>
  );
};

interface PastDaysProps {
  schedules: ScheduleDay[];
  records: ShotRecord[];
  onChange: (record: ShotRecord) => void;
}

/** Lịch đã quay (xem trong Cài đặt) */
export const PastDays: React.FC<PastDaysProps> = ({ schedules, records, onChange }) => {
  const [open, setOpen] = useState('');
  const byDate = new Map(sortDays(schedules).map((d) => [dateKey(d.dateLabel), d]));
  const dates = [...new Set([...byDate.keys(), ...records.map((r) => r.date)])]
    .filter((key) => key && key < todayKey())
    .sort();

  return (
    <details className="rounded-2xl bg-slate-900 border border-slate-800 p-4">
      <summary className="font-semibold text-slate-100">Lịch đã quay</summary>
      <div className="space-y-2 mt-3">
        {!dates.length && <p className="text-xs text-slate-400">Chưa có ngày nào.</p>}
        {dates.map((key) => {
          const day = byDate.get(key);
          const record = records.find((r) => r.date === key);
          const status =
            record?.status === 'off'
              ? 'đoàn nghỉ'
              : record?.status === 'shot'
                ? record.pages
                  ? `${record.pages} trang`
                  : 'đã quay, chưa có số trang'
                : 'chưa tích';
          return (
            <div key={key} className="space-y-2">
              <button
                onClick={() => setOpen(open === key ? '' : key)}
                className="w-full text-left rounded-lg bg-slate-800 p-2.5 text-sm text-slate-200"
              >
                {fixWeekday('Thứ 2', key)} {showDate(key)}: {status}
              </button>
              {open === key &&
                (day ? (
                  <>
                    <DaySchedule day={day} />
                    <ShotControl day={day} record={record} onChange={onChange} />
                  </>
                ) : (
                  <p className="text-xs text-slate-400">Chưa có lịch của ngày này. Hãy tải ảnh lịch lên.</p>
                ))}
            </div>
          );
        })}
      </div>
    </details>
  );
};
