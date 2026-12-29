export type OffTrackType =
  | 'OFF_SCREEN'
  | 'PHONE_CALL'
  | 'READING_TEXT'
  | 'MONOLOGUE_VO'
  | 'AMBIENCE_SFX';

export type OffTrackStatus = 'pending' | 'recorded_on_set' | 'record_later';

export interface OffTrackItem {
  id: string;
  projectId: string;
  sceneNumber: string;
  character: string;
  type: OffTrackType;
  lineOrDescription: string;
  note: string;
  status: OffTrackStatus;
  /** Ảnh chụp tại hiện trường (data URL) */
  photos?: string[];
  isManual?: boolean;
  /** OFF đặc biệt ghi tại set, hiện màu đỏ */
  special?: boolean;
  createdAt: number;
}

export interface ScriptRun {
  t: string;
  b?: boolean;
  i?: boolean;
  u?: boolean;
}

export interface ScriptLine {
  key: string;
  runs: ScriptRun[];
  align?: 'left' | 'center' | 'right' | 'justify';
  left?: number;
  right?: number;
}

export interface Scene {
  id: string;
  sceneNumber: string;
  heading: string;
  locationType: 'NỘI' | 'NGOẠI' | 'NỘI/NGOẠI';
  timeOfDay: string;
  summary: string;
  characters: string[];
  estimatedMics: number;
  micNotes: string;
  soundWarnings: string[];
  hasHighMicCount: boolean;
  /** Nguyên văn đoạn kịch bản của phân đoạn */
  scriptText?: string;
  /** Bản gốc, giữ lại khi đã sửa kịch bản */
  originalScriptText?: string;
  /** Định dạng lấy từ file Word */
  scriptLines?: ScriptLine[];
}

export interface ScriptProject {
  /** Số trang của file Word */
  pageCount?: number;
  id: string;
  title: string;
  episodeName: string;
  fileName: string;
  summary: string;
  overallSoundNotes: string[];
  scenes: Scene[];
  rawTextPreview?: string;
  createdAt: number;
}

export interface ScheduleSceneEntry {
  sceneNumber: string;
  episode?: string;
  /** Số trang quay (cột Lượng) */
  pages?: number;
  timeSlot: string;
  location: string;
  cast: string[];
  castCount: number;
  estimatedMics: number;
  notes: string;
}

export interface ScheduleTable {
  /** Ngày ghi sai trong tiêu đề Excel, đã được sửa theo tên sheet */
  wrongDate?: string;
  title: string;
  header: string[];
  rows: string[][];
}

export interface ShotRecord {
  date: string; // yyyy-mm-dd
  status: 'shot' | 'off';
  missed: string[];
  pages: number;
  confirmed: boolean;
}

export interface ScheduleDay {
  /** Bảng lịch nguyên bản từ Excel */
  table?: ScheduleTable;
  /** Ảnh lịch ngày đã tải lên */
  image?: string;
  id: string;
  projectId: string;
  dateLabel: string;
  dayTitle: string;
  totalCastCount: number;
  maxMicsNeeded: number;
  highMicAlert: boolean;
  alertMessage: string;
  aiDailySummary: string;
  entries: ScheduleSceneEntry[];
  sourceType: 'image' | 'excel';
  createdAt: number;
}

export type TakeStatus = 'ok' | 'noisy' | 'need_off' | 'mic_issue';

export interface TakeNote {
  id: string;
  projectId: string;
  sceneNumber: string;
  takeNumber: string;
  fileNumber: string;
  status: TakeStatus;
  note: string;
  timestamp: number;
}

export interface AppSettings {
  geminiApiKey: string;
  modelName: string;
  highMicThreshold: number;
}

export interface OffRevision {
  remove: boolean;
  character: string;
  type: OffTrackType;
  lineOrDescription: string;
  note: string;
  rule: string;
}

export interface BulkChange {
  action: 'update' | 'delete' | 'add' | 'keep';
  id: string;
  sceneNumber: string;
  character: string;
  type: OffTrackType;
  lineOrDescription: string;
  note: string;
  reason: string;
}

export interface AppDataState {
  shotDays?: ShotRecord[];
  /** Quy tắc người dùng đã dạy AI */
  learnedRules?: string[];
  projects: ScriptProject[];
  activeProjectId: string | null;
  schedules: ScheduleDay[];
  offTracks: OffTrackItem[];
  takeNotes: TakeNote[];
  settings: AppSettings;
}
