import React, { useEffect, useRef, useState } from 'react';
import {
  Calendar,
  Image as ImageIcon,
  FileSpreadsheet,
  Loader2,
  AlertTriangle,
  Mic,
  Users,
  PlusCircle,
  Radio,
  Trash2,
} from 'lucide-react';
import type { AppSettings, OffTrackItem, ScheduleDay, ScriptProject, Scene, ShotRecord } from '../types';
import { extractExcelScheduleText, fileToBase64 } from '../services/fileParsers';
import {
  analyzeExcelScheduleWithGemini,
  analyzeScheduleImageWithGemini,
} from '../services/geminiService';

import { ScheduleSearch } from './ScheduleSearch';
import { askScheduleWithGemini } from '../services/geminiService';
import { dayRisks, findScene } from '../services/scheduleInfo';
import { ScriptView } from './ScriptView';
import { DayPages, DaySchedule, ShotControl } from './DayBoard';
import { compareDays, showDate, dateKey, dayFromTable, readExcelTables, shootingTotals, sortDays, todayKey } from '../services/shooting';

interface ScheduleTabProps {
  projects: ScriptProject[];
  onUpdateScene: (projectId: string, sceneId: string, patch: Partial<Scene>) => void;
  onLoadFormat: (projectId: string, file: File) => Promise<void>;
  shotDays: ShotRecord[];
  onShotChange: (record: ShotRecord) => void;
  schedules: ScheduleDay[];
  activeProject: ScriptProject | null;
  offTracks: OffTrackItem[];
  settings: AppSettings;
  onAddSchedules: (days: ScheduleDay[]) => void;
  onDeleteSchedule: (id: string) => void;
  onClearSchedules: () => void;
  onQuickNoteTake: (sceneNumber: string) => void;
  onOpenSettings: () => void;
}

/** Thu nhỏ ảnh lịch để lưu trong app */
async function shrinkImage(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.85);
}

export const ScheduleTab: React.FC<ScheduleTabProps> = ({
  projects,
  onUpdateScene,
  onLoadFormat,
  shotDays,
  onShotChange,
  schedules,
  activeProject,
  offTracks,
  settings,
  onAddSchedules,
  onDeleteSchedule,
  onClearSchedules,
  onQuickNoteTake,
  onOpenSettings,
}) => {
  const imageInputRef = useRef<HTMLInputElement>(null);
  const excelInputRef = useRef<HTMLInputElement>(null);

  const [selectedDayId, setSelectedDayId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [focusScene, setFocusScene] = useState('');
  const [openScript, setOpenScript] = useState('');

  const showScene = (dayId: string, sceneKeyText: string) => {
    const found = schedules.find((d) => d.id === dayId);
    if (found) setView(dateKey(found.dateLabel) >= todayKey() ? 'next' : 'done');
    setSelectedDayId(dayId);
    setFocusScene(sceneKeyText);
    setTimeout(() => document.getElementById('pd-dang-tim')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 100);
  };
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Xếp ngày từ trái qua phải; mở sẵn hôm nay hoặc ngày quay gần nhất sắp tới
  const days = sortDays(schedules);
  // Hai tab: sắp quay (từ hôm nay) và đã quay (ngày đã qua)
  const [view, setView] = useState<'next' | 'done'>('next');
  const visibleDays = days.filter((d) => (dateKey(d.dateLabel) >= todayKey()) === (view === 'next'));
  const activeDay =
    visibleDays.find((s) => s.id === selectedDayId) ||
    (view === 'next' ? visibleDays[0] : visibleDays[visibleDays.length - 1]) ||
    null;
  useEffect(() => {
    document.getElementById('ngay-dang-chon')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }, [activeDay?.id]);

  const totals = shootingTotals(shotDays);
  // Ngày đã qua gần nhất mà bạn chưa trả lời
  const waiting = [...shotDays].filter((r) => !r.confirmed && r.date < todayKey()).sort((a, b) => b.date.localeCompare(a.date))[0];
  const waitingDay = waiting && days.find((d) => dateKey(d.dateLabel) === waiting.date);

  /** Gắn bảng lịch nguyên bản vào từng ngày, không dùng AI */
  const handleTableUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErrorMsg(null);
    try {
      const tables = await readExcelTables(file);
      if (!tables.size) throw new Error('Không tìm thấy bảng lịch có cột PĐ và ngày trong file.');
      const next = [...tables].map(([key, table]) => {
        const old = schedules.find((d) => dateKey(d.dateLabel) === key);
        if (old) return old.image ? old : { ...old, table };
        // Ngày từng bị ghi sai trong Excel: xóa bản sai, giữ lại ghi chú
        const wrong = table.wrongDate ? schedules.find((d) => dateKey(d.dateLabel) === table.wrongDate) : undefined;
        if (!wrong) return dayFromTable(key, table);
        onDeleteSchedule(wrong.id);
        return { ...wrong, id: `${wrong.id}_fix`, dateLabel: showDate(key), dayTitle: table.title, table };
      });
      onAddSchedules(next);
      const fixed = [...tables].filter(([, table]) => table.wrongDate);
      if (fixed.length) {
        window.alert(
          `File Excel ghi sai ngày, app đã sửa: ${fixed
            .map(([key, table]) => `${showDate(table.wrongDate!)} → ${showDate(key)}`)
            .join(', ')}`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không đọc được file Excel.');
    }
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    if (!settings.geminiApiKey.trim()) {
      setErrorMsg('Bạn chưa nhập Gemini API Key. Hãy vào Cài đặt để nhập key.');
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    try {
      const { base64, mimeType } = await fileToBase64(file);
      const days = await analyzeScheduleImageWithGemini(
        settings.geminiApiKey,
        settings.modelName,
        base64,
        mimeType,
        activeProject,
        settings.highMicThreshold
      );
      const image = await shrinkImage(file).catch(() => undefined);
      // Đối chiếu với lịch đang có; khác thì hỏi trước khi sửa theo ảnh
      const checked = days.map((d) => {
        const next = { ...d, image };
        const old = schedules.find((s) => dateKey(s.dateLabel) === dateKey(d.dateLabel));
        if (!old) return next;
        const changes = compareDays(old, next);
        if (!changes.length) {
          window.alert(`Ngày ${d.dateLabel}: ảnh khớp với lịch đang có.`);
          return { ...old, image };
        }
        const accept = window.confirm(
          `Ngày ${d.dateLabel}, ảnh khác lịch đang có:\n${changes.join('\n')}\n\nOK = sửa theo ảnh. Hủy = giữ lịch cũ.`
        );
        return accept ? next : { ...old, image };
      });
      onAddSchedules(checked);
      if (days[0]) setSelectedDayId(days[0].id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi đọc ảnh lịch quay.');
    } finally {
      setLoading(false);
    }
  };

  const handleExcelUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    if (!settings.geminiApiKey.trim()) {
      setErrorMsg('Bạn chưa nhập Gemini API Key. Hãy vào Cài đặt để nhập key.');
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    try {
      const excelText = await extractExcelScheduleText(file);
      const days = await analyzeExcelScheduleWithGemini(
        settings.geminiApiKey,
        settings.modelName,
        excelText,
        activeProject,
        settings.highMicThreshold
      );
      const tables = await readExcelTables(file);
      const merged = days.map((d) => {
        const fix = [...tables].find(([, table]) => table.wrongDate === dateKey(d.dateLabel));
        const day = fix ? { ...d, dateLabel: showDate(fix[0]), dayTitle: fix[1].title } : d;
        return { ...day, table: tables.get(dateKey(day.dateLabel)) };
      });
      onAddSchedules(merged);
      if (merged[0]) setSelectedDayId(merged[0].id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi đọc file Excel lịch quay.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-4 pb-24">
      <div className="rounded-xl bg-emerald-950/50 border border-emerald-700 p-3 text-center">
        <p className="text-base font-bold text-emerald-300">
          Đã quay {totals.days} ngày · {totals.pages} trang
        </p>
      </div>
      {waiting && waitingDay && (
        <ShotControl
          day={waitingDay}
          record={waiting}
          onChange={onShotChange}
          question={`Ngày ${waitingDay.dateLabel} bạn đã quay đủ chưa? Còn thiếu PĐ nào không?`}
        />
      )}

      <details className="rounded-xl border border-slate-700 p-2">
        <summary className="text-sm font-semibold text-slate-200 py-1 px-1">Nạp lịch và tìm kiếm</summary>
        <div className="space-y-3 mt-3">
      {/* Upload Action Buttons */}
      <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-semibold text-base text-slate-100 flex items-center gap-2">
              <Calendar className="w-5 h-5 text-amber-400" />
              Đọc Lịch Quay
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {activeProject
                ? `Đang đối chiếu với kịch bản: ${activeProject.title}`
                : 'Mẹo: Tải kịch bản ở tab Kịch bản trước để AI đối chiếu chuẩn hơn.'}
            </p>
          </div>
        </div>

        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          onChange={handleImageUpload}
          className="hidden"
        />
        <input
          ref={excelInputRef}
          type="file"
          accept=".xlsx,.xls"
          onChange={handleExcelUpload}
          className="hidden"
        />

        <div className="grid grid-cols-2 gap-2.5">
          <button
            onClick={() => imageInputRef.current?.click()}
            disabled={loading}
            className="rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold py-3 px-3 text-xs flex items-center justify-center gap-1.5 transition disabled:opacity-60"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImageIcon className="w-4 h-4" />}
            Ảnh lịch hàng ngày
          </button>

          <button
            onClick={() => excelInputRef.current?.click()}
            disabled={loading}
            className="rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold py-3 px-3 text-xs flex items-center justify-center gap-1.5 transition disabled:opacity-60"
          >
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <FileSpreadsheet className="w-4 h-4" />
            )}
            Lịch Excel (.xlsx)
          </button>
        </div>

        {errorMsg && (
          <div className="rounded-xl bg-rose-950/60 border border-rose-800 p-3 text-xs text-rose-300 space-y-1.5">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
            {!settings.geminiApiKey.trim() && (
              <button onClick={onOpenSettings} className="underline font-semibold text-amber-300">
                Đi tới Cài đặt &rarr;
              </button>
            )}
          </div>
        )}
      </div>

      <label className="block text-center rounded-xl border border-emerald-600 text-emerald-300 py-2.5 text-xs font-semibold">
        Nạp bảng lịch từ Excel (không tốn lượt AI)
        <input type="file" accept=".xlsx,.xls" className="hidden" onChange={handleTableUpload} />
      </label>

      {/* Active Schedule Day Details */}
      {schedules.length > 0 && <ScheduleSearch schedules={schedules} onSelectDay={showScene}
          onAsk={(question) => askScheduleWithGemini(settings.geminiApiKey, settings.modelName, days, question)} />}

      {/* Xóa toàn bộ lịch quay */}
      {schedules.length > 0 && (
        <div className="flex justify-end">
          <button
            onClick={() => {
              if (window.confirm(`Xóa toàn bộ ${schedules.length} ngày quay? Không thể hoàn tác.`)) {
                onClearSchedules();
                setSelectedDayId(null);
              }
            }}
            disabled={loading}
            className="rounded-xl border border-rose-800 bg-rose-950/50 text-rose-300 hover:bg-rose-900/60 px-3 py-2 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-60"
          >
            <Trash2 className="w-4 h-4" />
            Xóa toàn bộ lịch quay
          </button>
        </div>
      )}

        </div>
      </details>

      <div className="grid grid-cols-2 gap-2">
        {(['next', 'done'] as const).map((key) => (
          <button
            key={key}
            onClick={() => {
              setView(key);
              setSelectedDayId(null);
            }}
            className={`rounded-xl py-2.5 text-sm font-semibold border ${
              view === key ? 'bg-amber-500 border-amber-500 text-slate-950' : 'border-slate-700 text-slate-300'
            }`}
          >
            {key === 'next' ? 'Sắp quay' : 'Đã quay'}
          </button>
        ))}
      </div>
      {view === 'done' && (
        <div className="rounded-xl border border-slate-700 p-3 space-y-1 text-xs text-slate-300">
          {[...shotDays]
            .filter((r) => r.status === 'shot')
            .sort((a, b) => a.date.localeCompare(b.date))
            .map((r) => (
              <p key={r.date}>
                {showDate(r.date)}: {r.pages ? `${r.pages} trang` : 'chưa có số trang (tải ảnh lịch ngày này)'}
              </p>
            ))}
        </div>
      )}

      {/* Day selector pills */}
      {schedules.length > 0 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {visibleDays.map((day) => {
            const isSelected = day.id === activeDay?.id;
            return (
              <button
                key={day.id}
                id={isSelected ? 'ngay-dang-chon' : undefined}
                onClick={() => setSelectedDayId(day.id)}
                className={`shrink-0 rounded-xl px-3 py-2 text-xs font-medium border transition flex items-center gap-1.5 ${
                  isSelected
                    ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                    : 'bg-slate-900 border-slate-800 text-slate-400'
                }`}
              >
                {day.highMicAlert && <span className="w-2 h-2 rounded-full bg-rose-500" />}
                <span className="text-left">
                  {day.dateLabel || day.dayTitle}
                  <span className="block text-[10px] opacity-80">
                    {[`${day.maxMicsNeeded} mic`, ...dayRisks(day, projects).map((r) => r.label.split(' ')[0])].join(' · ')}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      )}

      {activeDay ? (
        <div className="space-y-3">
          {/* Đọc lướt: số mic và rủi ro ngay đầu ngày */}
          <div className="rounded-2xl border-2 border-amber-500 bg-amber-500/10 p-3.5 space-y-1">
            <p className="text-base font-bold text-amber-300">Tối đa {activeDay.maxMicsNeeded} micro cài áo</p>
            {dayRisks(activeDay, projects).map((risk) => (
              <p key={risk.label} className="text-sm font-semibold text-rose-300">
                {risk.label}: PĐ {risk.scenes.join(', ')}
              </p>
            ))}
          </div>

          <DayPages key={`pages_${activeDay.id}`} day={activeDay} onSave={(day) => onAddSchedules([day])} />
          <DaySchedule day={activeDay} />
          <ShotControl
            key={activeDay.id}
            day={activeDay}
            record={shotDays.find((r) => r.date === dateKey(activeDay.dateLabel))}
            onChange={onShotChange}
          />

          {/* High Mic Alert Banner */}
          {activeDay.highMicAlert && (
            <div className="rounded-2xl bg-rose-950/60 border border-rose-600/80 p-3.5 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
              <div className="text-xs space-y-1">
                <p className="font-bold text-rose-300 uppercase tracking-wide">
                  Cảnh báo ngày quay nhiều Mic ({activeDay.maxMicsNeeded} mic)
                </p>
                <p className="text-rose-200">
                  {activeDay.alertMessage ||
                    `Có phân đoạn cần tới ${activeDay.maxMicsNeeded} mic. Kiểm tra kỹ bộ thu phát, pin và tần số!`}
                </p>
              </div>
            </div>
          )}

          {/* Daily Summary Card */}
          <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4 space-y-3">
            <div className="flex items-start justify-between">
              <div>
                <span className="text-xs text-amber-400 font-semibold">{activeDay.dateLabel}</span>
                <h3 className="text-base font-bold text-slate-100">{activeDay.dayTitle}</h3>
              </div>
              <button
                onClick={() => {
                  if (window.confirm('Xóa lịch quay ngày này?')) {
                    onDeleteSchedule(activeDay.id);
                  }
                }}
                className="p-2 rounded-lg text-slate-500 hover:text-rose-400"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl bg-slate-950 border border-slate-800 p-2">
                <span className="text-[11px] text-slate-400 block">Phân đoạn</span>
                <strong className="text-sm text-slate-100">{activeDay.entries.length}</strong>
              </div>
              <div className="rounded-xl bg-slate-950 border border-slate-800 p-2">
                <span className="text-[11px] text-slate-400 block">Diễn viên</span>
                <strong className="text-sm text-sky-300 flex items-center justify-center gap-1">
                  <Users className="w-3.5 h-3.5" /> {activeDay.totalCastCount}
                </strong>
              </div>
              <div className="rounded-xl bg-slate-950 border border-slate-800 p-2">
                <span className="text-[11px] text-slate-400 block">Mic tối đa</span>
                <strong
                  className={`text-sm flex items-center justify-center gap-1 ${
                    activeDay.highMicAlert ? 'text-rose-400' : 'text-emerald-400'
                  }`}
                >
                  <Mic className="w-3.5 h-3.5" /> {activeDay.maxMicsNeeded}
                </strong>
              </div>
            </div>

            {activeDay.aiDailySummary && (
              <p className="text-xs text-slate-300 bg-slate-950/70 rounded-xl p-3 border border-slate-800 leading-relaxed">
                {activeDay.aiDailySummary}
              </p>
            )}
          </div>

          {/* Scene-by-Scene Schedule Breakdown */}
          <div className="space-y-2.5">
            {activeDay.entries.map((entry, idx) => {
              const found = findScene(entry, projects);
              const matchedScene = found?.scene;
              const scriptKey = `${activeDay.id}_${idx}`;
              const isFocused = focusScene === `${entry.episode ?? ''}|${entry.sceneNumber}`;
              const sceneOffTracks = offTracks.filter(
                (o) =>
                  matchedScene !== undefined &&
                  o.projectId === found?.project.id &&
                  o.sceneNumber.toLowerCase() === matchedScene.sceneNumber.toLowerCase()
              );
              const isHighMic = entry.estimatedMics >= settings.highMicThreshold;

              return (
                <div
                  key={`${entry.sceneNumber}_${idx}`}
                  id={isFocused ? 'pd-dang-tim' : undefined}
                  className={`rounded-2xl border p-3.5 space-y-2.5 ${isFocused ? 'ring-2 ring-amber-400' : ''} ${
                    isHighMic
                      ? 'bg-rose-950/20 border-rose-800/70'
                      : 'bg-slate-900 border-slate-800'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="px-2 py-0.5 rounded-md bg-amber-500/20 text-amber-300 font-bold text-xs">
                          {entry.episode ? `Tập ${entry.episode} · ` : ''}PĐ {entry.sceneNumber}
                        </span>
                        {entry.timeSlot && (
                          <span className="text-[11px] text-slate-400 font-medium">
                            {entry.timeSlot}
                          </span>
                        )}
                      </div>
                      <h4 className="text-sm font-semibold text-slate-100 mt-1">
                        {entry.location || matchedScene?.heading || 'Chưa rõ bối cảnh'}
                      </h4>
                    </div>

                    <span
                      className={`shrink-0 px-2.5 py-1 rounded-xl text-xs font-bold flex items-center gap-1 ${
                        isHighMic
                          ? 'bg-rose-500/20 text-rose-300 border border-rose-500/50'
                          : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                      }`}
                    >
                      <Mic className="w-3.5 h-3.5" />
                      {entry.estimatedMics} mic
                    </span>
                  </div>

                  {matchedScene?.summary && (
                    <p className="text-xs text-slate-300 leading-relaxed">{matchedScene.summary}</p>
                  )}

                  {entry.cast.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {entry.cast.map((actor, i) => (
                        <span
                          key={i}
                          className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 text-[11px] text-slate-300"
                        >
                          {actor}
                        </span>
                      ))}
                    </div>
                  )}

                  {Boolean(entry.notes || matchedScene?.soundWarnings.length) && (
                    <div className="rounded-xl bg-amber-950/35 border border-amber-800/50 p-2.5 text-[11px] text-amber-200 space-y-1">
                      {entry.notes && <p>• {entry.notes}</p>}
                      {matchedScene?.soundWarnings.map((w, i) => (
                        <p key={i}>• {w}</p>
                      ))}
                    </div>
                  )}

                  {sceneOffTracks.length > 0 && (
                    <div className="rounded-xl bg-sky-950/40 border border-sky-800/60 p-2.5 text-[11px] text-sky-200 space-y-1">
                      <div className="font-semibold flex items-center gap-1 text-sky-300">
                        <Radio className="w-3.5 h-3.5" /> Có {sceneOffTracks.length} đoạn cần lưu ý OFF:
                      </div>
                      {sceneOffTracks.map((off) => (
                        <p key={off.id} className="whitespace-pre-line">
                          • <strong>{off.character}:</strong> {off.lineOrDescription} (
                          {off.status === 'recorded_on_set'
                            ? 'Đã thu'
                            : off.status === 'record_later'
                            ? 'Thu sau'
                            : 'Chưa thu'}
                          )
                        </p>
                      ))}
                    </div>
                  )}

                  {found?.scene.scriptText ? (
                    <>
                      <button
                        onClick={() => setOpenScript(openScript === scriptKey ? '' : scriptKey)}
                        className="w-full rounded-xl py-2.5 text-xs font-semibold border border-amber-500/60 text-amber-300"
                      >
                        {openScript === scriptKey ? 'Đóng kịch bản' : 'Xem kịch bản đoạn này'}
                      </button>
                      {openScript === scriptKey && (
                        <ScriptView
                          scene={found.scene}
                          onChange={(patch) => onUpdateScene(found.project.id, found.scene.id, patch)}
                          onLoadFormat={(file) => onLoadFormat(found.project.id, file)}
                        />
                      )}
                    </>
                  ) : (
                    <p className="text-[11px] text-slate-500">
                      Chưa ghép được kịch bản{entry.episode ? ` Tập ${entry.episode}` : ''} cho đoạn này.
                    </p>
                  )}

                  <button
                    onClick={() => onQuickNoteTake(entry.sceneNumber)}
                    className="w-full rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 py-2 text-xs font-medium flex items-center justify-center gap-1.5 border border-slate-700"
                  >
                    <PlusCircle className="w-3.5 h-3.5 text-amber-400" />
                    Ghi chú Take / File cho PĐ {entry.sceneNumber}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="rounded-2xl bg-slate-900/50 border border-dashed border-slate-800 p-8 text-center text-slate-400 text-xs space-y-2">
          <Calendar className="w-8 h-8 mx-auto text-slate-600" />
          <p>
            Tab này chưa có lịch. Mở "Nạp lịch và tìm kiếm" phía trên để gửi file Excel hoặc ảnh lịch ngày.
          </p>
        </div>
      )}
    </div>
  );
};
