import { useEffect, useState } from 'react';
import { Calendar, FileText, Radio, Clapperboard, Settings, Headphones, WifiOff, Loader2 } from 'lucide-react';
import type { BulkChange, OffRevision, Scene, AppDataState, AppSettings, OffTrackItem, OffTrackStatus, ScheduleDay, ScriptProject, TakeNote } from './types';
import { INITIAL_STATE, loadAppState, saveAppState } from './services/storage';
import { extractScriptText } from './services/fileParsers';
import { enableNotifications, syncNotifications } from './services/notifications';
import { attachFormat, compareScripts, lineKey, readDocxFormat } from './services/scriptFormat';
import { analyzeScriptWithGemini, reviseOffTrackWithGemini, reviseScenesWithGemini } from './services/geminiService';
import { ScheduleTab } from './components/ScheduleTab';
import { ScriptTab } from './components/ScriptTab';
import { OffTrackTab } from './components/OffTrackTab';
import { TakeNotesTab } from './components/TakeNotesTab';
import { SettingsTab } from './components/SettingsTab';

type TabKey = 'schedule' | 'script' | 'off' | 'takes' | 'settings';

export interface ScriptQueueState {
  loading: boolean;
  progress: { current: number; total: number } | null;
  statusMsg: string | null;
  errorMsg: string | null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function App() {
  const [state, setState] = useState<AppDataState>(INITIAL_STATE);
  const [loaded, setLoaded] = useState(false);
  const [activeTab, setActiveTab] = useState<TabKey>('schedule');
  const [prefillScene, setPrefillScene] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  // State hàng chờ đặt ở App.tsx để chuyển tab vẫn chạy ngầm xuyên suốt
  const [scriptQueue, setScriptQueue] = useState<ScriptQueueState>({
    loading: false,
    progress: null,
    statusMsg: null,
    errorMsg: null,
  });

  useEffect(() => {
    loadAppState().then((saved) => {
      setState(saved);
      setLoaded(true);
    });

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    if (loaded) {
      saveAppState(state);
    }
  }, [state, loaded]);

  // Lịch hoặc danh sách OFF thay đổi thì đặt lại thông báo 7 giờ sáng
  useEffect(() => {
    if (loaded) syncNotifications(state);
  }, [loaded, state.schedules, state.offTracks, state.projects, state.settings.highMicThreshold, state.activeProjectId]);

  const activeProject =
    state.projects.find((p) => p.id === state.activeProjectId) || state.projects[0] || null;

  const pendingOffCount = state.offTracks.filter((o) => o.status === 'pending').length;

  const handleAddProject = (project: ScriptProject, newOffTracks: OffTrackItem[]) => {
    setState((prev) => ({
      ...prev,
      projects: [project, ...prev.projects],
      activeProjectId: project.id,
      offTracks: [...newOffTracks, ...prev.offTracks],
    }));
  };

  /** Thay kịch bản cũ bằng bản sửa, giữ ảnh, trạng thái thu và mục tự thêm */
  const handleReplaceProject = (oldId: string, project: ScriptProject, newOffTracks: OffTrackItem[]) => {
    setState((prev) => {
      const old = prev.projects.find((p) => p.id === oldId);
      if (!old) return prev;
      const { sceneMap } = compareScripts(old.scenes, project.scenes);
      const fresh = newOffTracks.map((o) => ({ ...o, projectId: oldId }));
      const carried: OffTrackItem[] = [];
      const used = new Set<string>();
      for (const item of prev.offTracks.filter((o) => o.projectId === oldId)) {
        const sceneNumber = sceneMap.get(item.sceneNumber) ?? item.sceneNumber;
        if (item.isManual || item.id.includes('_off_ai_')) {
          carried.push({ ...item, sceneNumber });
          continue;
        }
        const next = fresh.find((o) => o.sceneNumber === sceneNumber && !used.has(o.id));
        if (next) {
          used.add(next.id);
          next.photos = item.photos;
          // Lời thay đổi thì phải thu lại, nên để "Chưa thu"
          if (lineKey(next.lineOrDescription) === lineKey(item.lineOrDescription)) next.status = item.status;
        } else if (item.photos?.length || item.status !== 'pending') {
          const tag = '[Bản kịch bản cũ] ';
          carried.push({ ...item, sceneNumber, note: item.note.startsWith(tag) ? item.note : tag + item.note });
        }
      }
      return {
        ...prev,
        projects: prev.projects.map((p) =>
          p.id === oldId ? { ...project, id: oldId, title: old.title, episodeName: old.episodeName } : p
        ),
        activeProjectId: oldId,
        offTracks: [...fresh, ...carried, ...prev.offTracks.filter((o) => o.projectId !== oldId)],
      };
    });
  };

  const handleQueueScripts = async (files: File[], replaceId?: string) => {
    if (!files.length) return;

    if (!state.settings.geminiApiKey.trim()) {
      setScriptQueue({
        loading: false,
        progress: null,
        statusMsg: null,
        errorMsg: 'Bạn chưa nhập Gemini API Key. Hãy vào mục Cài đặt để nhập key trước nhé.',
      });
      return;
    }

    const apiKey = state.settings.geminiApiKey;
    const modelName = state.settings.modelName;
    const highMicThreshold = state.settings.highMicThreshold;

    setScriptQueue({
      loading: true,
      progress: { current: 0, total: files.length },
      statusMsg: `Bắt đầu xử lý ${files.length} kịch bản...`,
      errorMsg: null,
    });

    let successCount = 0;
    const failedFiles: string[] = [];

    // Cố giữ màn hình sáng khi đang phân tích (máy không hỗ trợ thì bỏ qua)
    let wakeLock: { release: () => Promise<void> } | null = null;
    const keepAwake = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        wakeLock = await (navigator as any).wakeLock?.request('screen');
      } catch {
        wakeLock = null;
      }
    };
    void keepAwake();
    document.addEventListener('visibilitychange', keepAwake);

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        setScriptQueue((prev) => ({
          ...prev,
          loading: true,
          progress: { current: i + 1, total: files.length },
          statusMsg: `[${i + 1}/${files.length}] Đang đọc file "${file.name}"...`,
        }));

        try {
          const { text, warning } = await extractScriptText(file);
          setScriptQueue((prev) => ({
            ...prev,
            statusMsg: `[${i + 1}/${files.length}] ${warning ? warning + ' ' : ''}Đang gửi AI phân tích kỹ "${file.name}", đếm mic & lọc đoạn Off...`,
          }));

          const { project, offTracks } = await analyzeScriptWithGemini(
            apiKey,
            modelName,
            text,
            file.name,
            highMicThreshold,
            state.learnedRules ?? [],
            (message) =>
              setScriptQueue((prev) => ({ ...prev, statusMsg: `[${i + 1}/${files.length}] ${message}` }))
          );
          if (/\.docx$/i.test(file.name)) {
            try {
              project.scenes = attachFormat(project.scenes, await readDocxFormat(file));
            } catch {
              // Không lấy được định dạng thì vẫn hiển thị theo bố cục đoán
            }
          }

          const replaced = state.projects.find((p) => p.id === replaceId);
          if (replaced) {
            const { changed } = compareScripts(replaced.scenes, project.scenes);
            handleReplaceProject(replaced.id, project, offTracks);
            window.alert(
              changed.length
                ? `Đã cập nhật kịch bản. PĐ mới hoặc có sửa: ${changed.join(', ')}`
                : 'Đã cập nhật kịch bản. Không thấy phân đoạn nào thay đổi.'
            );
          } else {
            handleAddProject(project, offTracks);
          }
          successCount++;

          if (i < files.length - 1) {
            setScriptQueue((prev) => ({
              ...prev,
              statusMsg: `[${i + 1}/${files.length}] Xong "${file.name}" (${project.scenes.length} PĐ, ${offTracks.length} Off). Nghỉ 6 giây trước khi chạy tập tiếp theo...`,
            }));
            await sleep(6000);
          } else {
            setScriptQueue((prev) => ({
              ...prev,
              statusMsg:
                files.length === 1
                  ? `Hoàn tất! Đã tách ${project.scenes.length} phân đoạn và ${offTracks.length} đoạn cần lưu ý Off.`
                  : `Hoàn tất hàng chờ! Đã phân tích thành công ${successCount}/${files.length} kịch bản.`,
            }));
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Lỗi không xác định';
          failedFiles.push(`${file.name} (${msg})`);
        }
      }

      if (failedFiles.length > 0) {
        setScriptQueue((prev) => ({
          ...prev,
          errorMsg: `Có ${failedFiles.length}/${files.length} file gặp lỗi: ${failedFiles.join(' | ')}`,
        }));
      }
    } finally {
      document.removeEventListener('visibilitychange', keepAwake);
      void (wakeLock as { release: () => Promise<void> } | null)?.release();
      setScriptQueue((prev) => ({
        ...prev,
        loading: false,
        progress: null,
      }));
    }
  };

  const handleUpdateProject = (
    id: string,
    updates: Partial<Pick<ScriptProject, 'title' | 'episodeName'>>
  ) => {
    setState((prev) => ({
      ...prev,
      projects: prev.projects.map((p) => (p.id === id ? { ...p, ...updates } : p)),
    }));
  };

  const handleDeleteProject = (id: string) => {
    setState((prev) => {
      const nextProjects = prev.projects.filter((p) => p.id !== id);
      return {
        ...prev,
        projects: nextProjects,
        activeProjectId:
          prev.activeProjectId === id ? nextProjects[0]?.id || null : prev.activeProjectId,
        offTracks: prev.offTracks.filter((o) => o.projectId !== id),
      };
    });
  };

  const handleAddSchedules = (days: ScheduleDay[]) => {
    setState((prev) => ({
      ...prev,
      schedules: [...days, ...prev.schedules],
    }));
  };

  const handleClearSchedules = () => {
    setState((prev) => ({ ...prev, schedules: [] }));
  };

  const handleDeleteSchedule = (id: string) => {
    setState((prev) => ({
      ...prev,
      schedules: prev.schedules.filter((s) => s.id !== id),
    }));
  };

  const handleAddOffTrack = (item: OffTrackItem) => {
    setState((prev) => ({
      ...prev,
      offTracks: [item, ...prev.offTracks],
    }));
  };

  const handleUpdateScene = (projectId: string, sceneId: string, patch: Partial<Scene>) => {
    setState((prev) => ({
      ...prev,
      projects: prev.projects.map((p) =>
        p.id === projectId
          ? { ...p, scenes: p.scenes.map((s) => (s.id === sceneId ? { ...s, ...patch } : s)) }
          : p
      ),
    }));
  };

  const handleLoadFormat = async (projectId: string, file: File) => {
    const lines = await readDocxFormat(file);
    const project = state.projects.find((p) => p.id === projectId);
    if (!project) return;
    const formatted = attachFormat(project.scenes, lines);
    if (!formatted.some((s) => s.scriptLines?.length)) throw new Error('File không khớp');
    const byId = new Map(formatted.map((s) => [s.id, s.scriptLines]));
    setState((prev) => ({
      ...prev,
      projects: prev.projects.map((p) =>
        p.id === projectId ? { ...p, scenes: p.scenes.map((s) => ({ ...s, scriptLines: byId.get(s.id) })) } : p
      ),
    }));
  };

  const handleReviseOffTrack = (item: OffTrackItem, sceneText: string, instruction: string) =>
    reviseOffTrackWithGemini(
      state.settings.geminiApiKey,
      state.settings.modelName,
      item,
      sceneText,
      instruction,
      state.learnedRules ?? []
    );

  const handleApplyRevision = (id: string, revision: OffRevision, rule: string) => {
    rememberUndo([id], [], rule);
    setState((prev) => {
      const { remove, character, type, lineOrDescription, note } = revision;
      const fields = { character, type, lineOrDescription, note };
      const rules = prev.learnedRules ?? [];
      return {
        ...prev,
        learnedRules: rule && !rules.includes(rule) ? [...rules, rule].slice(-30) : rules,
        offTracks: remove
          ? prev.offTracks.filter((o) => o.id !== id)
          : prev.offTracks.map((o) => (o.id === id ? { ...o, ...fields } : o)),
      };
    });
  };

  // Ghi nhớ trạng thái trước lần AI sửa gần nhất để hoàn tác
  const [aiUndo, setAiUndo] = useState<{ before: OffTrackItem[]; addedIds: string[]; addedRule: string } | null>(null);

  const rememberUndo = (ids: string[], addedIds: string[], rule: string) => {
    setAiUndo({
      before: state.offTracks.filter((o) => ids.includes(o.id)),
      addedIds,
      addedRule: rule && !(state.learnedRules ?? []).includes(rule) ? rule : '',
    });
  };

  const handleUndoAi = () => {
    if (!aiUndo) return;
    setState((prev) => {
      let offTracks = prev.offTracks.filter((o) => !aiUndo.addedIds.includes(o.id));
      for (const old of aiUndo.before) {
        offTracks = offTracks.some((o) => o.id === old.id)
          ? offTracks.map((o) =>
              o.id === old.id
                ? { ...o, character: old.character, type: old.type, lineOrDescription: old.lineOrDescription, note: old.note }
                : o
            )
          : [...offTracks, old];
      }
      return { ...prev, offTracks, learnedRules: (prev.learnedRules ?? []).filter((r) => r !== aiUndo.addedRule) };
    });
    setAiUndo(null);
  };

  const handleReviseScenes = (scenes: Scene[], items: OffTrackItem[], instruction: string) =>
    reviseScenesWithGemini(
      state.settings.geminiApiKey,
      state.settings.modelName,
      scenes,
      items,
      instruction,
      state.learnedRules ?? []
    );

  const handleApplyBulk = (projectId: string, changes: BulkChange[], rule: string) => {
    const now = Date.now();
    rememberUndo(
      changes.filter((c) => c.action === 'update' || c.action === 'delete').map((c) => c.id),
      changes.flatMap((c, i) => (c.action === 'add' ? [`${projectId}_off_ai_${now}_${i}`] : [])),
      rule
    );
    setState((prev) => {
      let offTracks = prev.offTracks;
      changes.forEach((change, index) => {
        const { action, id, sceneNumber, character, type, lineOrDescription, note } = change;
        const fields = { character, type, lineOrDescription, note };
        if (action === 'delete') offTracks = offTracks.filter((o) => o.id !== id);
        if (action === 'update') offTracks = offTracks.map((o) => (o.id === id ? { ...o, ...fields } : o));
        if (action === 'add') {
          offTracks = [
            ...offTracks,
            { ...fields, id: `${projectId}_off_ai_${now}_${index}`, projectId, sceneNumber, status: 'pending', createdAt: now },
          ];
        }
      });
      const rules = prev.learnedRules ?? [];
      return {
        ...prev,
        offTracks,
        learnedRules: rule && !rules.includes(rule) ? [...rules, rule].slice(-30) : rules,
      };
    });
  };

  const handleDeleteRule = (rule: string) => {
    setState((prev) => ({ ...prev, learnedRules: (prev.learnedRules ?? []).filter((r) => r !== rule) }));
  };

  const handleAddPhoto = (id: string, photo: string) => {
    setState((prev) => ({
      ...prev,
      offTracks: prev.offTracks.map((o) => (o.id === id ? { ...o, photos: [...(o.photos ?? []), photo] } : o)),
    }));
  };

  const handleRemovePhoto = (id: string, index: number) => {
    setState((prev) => ({
      ...prev,
      offTracks: prev.offTracks.map((o) =>
        o.id === id ? { ...o, photos: (o.photos ?? []).filter((_, i) => i !== index) } : o
      ),
    }));
  };

  const handleUpdateOffStatus = (id: string, status: OffTrackStatus) => {
    setState((prev) => ({
      ...prev,
      offTracks: prev.offTracks.map((o) => (o.id === id ? { ...o, status } : o)),
    }));
  };

  const handleDeleteOffTrack = (id: string) => {
    setState((prev) => ({
      ...prev,
      offTracks: prev.offTracks.filter((o) => o.id !== id),
    }));
  };

  const handleAddTakeNote = (note: TakeNote) => {
    setState((prev) => ({
      ...prev,
      takeNotes: [note, ...prev.takeNotes],
    }));
  };

  const handleDeleteTakeNote = (id: string) => {
    setState((prev) => ({
      ...prev,
      takeNotes: prev.takeNotes.filter((t) => t.id !== id),
    }));
  };

  const handleUpdateSettings = (settings: AppSettings) => {
    setState((prev) => ({ ...prev, settings }));
  };

  const handleClearAllData = () => {
    setState((prev) => ({
      ...INITIAL_STATE,
      settings: prev.settings,
    }));
  };

  const handleQuickNoteTake = (sceneNumber: string) => {
    setPrefillScene(sceneNumber);
    setActiveTab('takes');
  };

  return (
    <div className="min-h-screen bg-[#090d16] text-slate-100 flex flex-col max-w-md mx-auto relative">
      {/* Top App Bar */}
      <header className="sticky top-0 z-20 bg-[#090d16]/90 backdrop-blur-md border-b border-slate-800/80 px-4 py-3 pt-safe flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400">
            <Headphones className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-sm font-bold tracking-tight text-slate-100">Tiền Kỳ Sound</h1>
            <p className="text-[11px] text-slate-400 truncate max-w-[200px]">
              {activeProject ? activeProject.title : 'Trợ lý Âm thanh Phim Truyền Hình'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {!isOnline && (
            <span className="px-2 py-1 rounded-lg bg-slate-800 border border-slate-700 text-[10px] text-amber-300 flex items-center gap-1">
              <WifiOff className="w-3 h-3" /> Offline
            </span>
          )}
        </div>
      </header>

      {/* Thanh tiến độ nổi khi đang xử lý hàng chờ ở nền (chuyển tab vẫn thấy) */}
      {scriptQueue.loading && activeTab !== 'script' && (
        <button
          onClick={() => setActiveTab('script')}
          className="mx-3.5 mt-3 rounded-xl bg-amber-500/15 border border-amber-500/40 px-3 py-2 text-[11px] text-amber-200 flex items-center gap-2 text-left"
        >
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-amber-400" />
          <span className="truncate flex-1">
            {scriptQueue.progress
              ? `Đang xử lý tập ${scriptQueue.progress.current}/${scriptQueue.progress.total} ở nền...`
              : 'Đang xử lý kịch bản ở nền...'}
          </span>
        </button>
      )}

      {/* Main Content */}
      <main className="flex-1 px-3.5 pt-3.5 overflow-y-auto">
        {activeTab === 'schedule' && (
          <ScheduleTab
            projects={state.projects}
            onUpdateScene={handleUpdateScene}
            onLoadFormat={handleLoadFormat}
            schedules={state.schedules}
            activeProject={activeProject}
            offTracks={state.offTracks}
            settings={state.settings}
            onAddSchedules={handleAddSchedules}
            onDeleteSchedule={handleDeleteSchedule}
            onClearSchedules={handleClearSchedules}
            onQuickNoteTake={handleQuickNoteTake}
            onOpenSettings={() => setActiveTab('settings')}
          />
        )}

        {activeTab === 'script' && (
          <ScriptTab
            projects={state.projects}
            activeProjectId={state.activeProjectId}
            settings={state.settings}
            queueState={scriptQueue}
            onQueueScripts={handleQueueScripts}
            onReplaceScript={(id, file) => handleQueueScripts([file], id)}
            onUpdateScene={handleUpdateScene}
            onLoadFormat={handleLoadFormat}
            onSelectProject={(id) => setState((prev) => ({ ...prev, activeProjectId: id }))}
            onUpdateProject={handleUpdateProject}
            onDeleteProject={handleDeleteProject}
            onOpenSettings={() => setActiveTab('settings')}
          />
        )}

        {activeTab === 'off' && (
          <OffTrackTab
            offTracks={state.offTracks}
            projects={state.projects}
            activeProjectId={state.activeProjectId}
            onAddOffTrack={handleAddOffTrack}
            onUpdateStatus={handleUpdateOffStatus}
            onUpdateScene={handleUpdateScene}
            onLoadFormat={handleLoadFormat}
            onAddPhoto={handleAddPhoto}
            learnedRules={state.learnedRules ?? []}
            onRevise={handleReviseOffTrack}
            onApplyRevision={handleApplyRevision}
            onDeleteRule={handleDeleteRule}
            onReviseScenes={handleReviseScenes}
            onApplyBulk={handleApplyBulk}
            canUndoAi={aiUndo !== null}
            onUndoAi={handleUndoAi}
            onRemovePhoto={handleRemovePhoto}
            onDeleteOffTrack={handleDeleteOffTrack}
          />
        )}

        {activeTab === 'takes' && (
          <TakeNotesTab
            projects={state.projects}
            onAddSpecialOff={(item) => setState((prev) => ({ ...prev, offTracks: [item, ...prev.offTracks] }))}
            onToggleSpecialOff={(id) =>
              setState((prev) => ({
                ...prev,
                offTracks: prev.offTracks.map((o) =>
                  o.id === id ? { ...o, status: o.status === 'recorded_on_set' ? 'pending' : 'recorded_on_set' } : o
                ),
              }))
            }
            onDeleteSpecialOff={(id) =>
              setState((prev) => ({ ...prev, offTracks: prev.offTracks.filter((o) => o.id !== id) }))
            }
            takeNotes={state.takeNotes}
            offTracks={state.offTracks}
            activeProjectId={state.activeProjectId}
            prefillSceneNumber={prefillScene}
            onClearPrefill={() => setPrefillScene(null)}
            onAddTakeNote={handleAddTakeNote}
            onDeleteTakeNote={handleDeleteTakeNote}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsTab
            onEnableNotifications={() => enableNotifications(state)}
            settings={state.settings}
            fullState={state}
            onUpdateSettings={handleUpdateSettings}
            onRestoreState={(nextState) => setState(nextState)}
            onClearAllData={handleClearAllData}
            stats={{
              projects: state.projects.length,
              schedules: state.schedules.length,
              offTracks: state.offTracks.length,
              takeNotes: state.takeNotes.length,
            }}
          />
        )}
      </main>

      {/* Bottom Navigation Bar */}
      <nav className="fixed bottom-0 left-0 right-0 max-w-md mx-auto z-30 bg-slate-950/95 backdrop-blur-md border-t border-slate-800 px-2 pt-1.5 pb-safe">
        <div className="grid grid-cols-5 gap-1">
          <NavButton
            active={activeTab === 'schedule'}
            onClick={() => setActiveTab('schedule')}
            icon={<Calendar className="w-5 h-5" />}
            label="Lịch quay"
          />
          <NavButton
            active={activeTab === 'script'}
            onClick={() => setActiveTab('script')}
            icon={<FileText className="w-5 h-5" />}
            label="Kịch bản"
          />
          <NavButton
            active={activeTab === 'off'}
            onClick={() => setActiveTab('off')}
            icon={<Radio className="w-5 h-5" />}
            label="Đoạn Off"
            badge={pendingOffCount > 0 ? pendingOffCount : undefined}
          />
          <NavButton
            active={activeTab === 'takes'}
            onClick={() => setActiveTab('takes')}
            icon={<Clapperboard className="w-5 h-5" />}
            label="Take/File"
          />
          <NavButton
            active={activeTab === 'settings'}
            onClick={() => setActiveTab('settings')}
            icon={<Settings className="w-5 h-5" />}
            label="Cài đặt"
          />
        </div>
      </nav>
    </div>
  );
}

interface NavButtonProps {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  badge?: number;
}

function NavButton({ active, onClick, icon, label, badge }: NavButtonProps) {
  return (
    <button
      onClick={onClick}
      className={`relative flex flex-col items-center justify-center py-1.5 rounded-xl transition ${
        active ? 'text-amber-400' : 'text-slate-500 hover:text-slate-300'
      }`}
    >
      <div className="relative">
        {icon}
        {badge !== undefined && (
          <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-rose-500 text-white text-[10px] font-bold flex items-center justify-center">
            {badge > 99 ? '99+' : badge}
          </span>
        )}
      </div>
      <span className="text-[10px] font-medium mt-1">{label}</span>
    </button>
  );
}

export default App;
