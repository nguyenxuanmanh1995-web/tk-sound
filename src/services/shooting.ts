import * as XLSX from 'xlsx';
import type { ScheduleDay, ScheduleSceneEntry, ScheduleTable, ShotRecord } from '../types';

/** "Thứ 4 ngày 30/12/2026" -> "2026-12-30" */
export function dateKey(label: string): string {
  const m = label.match(/(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : '';
}

export function todayKey(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return dateKey(`${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`);
}

export const showDate = (key: string) => key.split('-').reverse().join('/');

/** Thứ được tính từ ngày tháng, vì file Excel có thể ghi sai */
export function fixWeekday(text: string, key: string): string {
  if (!key) return text;
  const [y, m, d] = key.split('-').map(Number);
  const weekday = new Date(y, m - 1, d).getDay();
  const name = weekday === 0 ? 'Chủ nhật' : `Thứ ${weekday + 1}`;
  return text
    .normalize('NFC')
    .replace(/thứ\s*(\d|hai|ba|tư|năm|sáu|bảy)|chủ\s*nhật/i, (old) =>
      old === old.toUpperCase() ? name.toUpperCase() : name
    );
}

export const sortDays = (days: ScheduleDay[]) =>
  days
    .map((day) => {
      const key = dateKey(day.dateLabel);
      return {
        ...day,
        dateLabel: key ? showDate(key) : day.dateLabel,
        dayTitle: fixWeekday(day.dayTitle, key),
        table: day.table && { ...day.table, title: fixWeekday(day.table.title, key) },
      };
    })
    .sort((a, b) => dateKey(a.dateLabel).localeCompare(dateKey(b.dateLabel)));

export const toNumber = (value: unknown) => Number(String(value ?? '').trim().replace(',', '.')) || 0;

const cell = (v: unknown) => String(v ?? '').normalize('NFC').trim();

/** Tìm các cột trong bảng lịch */
function columns(header: string[]) {
  const find = (name: string) => header.findIndex((h) => h.toLowerCase() === name);
  const first = (...names: string[]) => names.map(find).find((i) => i >= 0) ?? -1;
  // Số trang quay: cột "Lượng" hoặc "TR" tùy đoàn
  return {
    episode: find('tập'),
    scene: find('pđ'),
    pages: first('lượng', 'tr'),
    place: find('bối cảnh'),
    cast: first('diễn viên', 'dv chính'),
  };
}

/** Đọc nguyên bảng lịch của từng ngày trong file Excel (không dùng AI) */
export async function readExcelTables(file: File): Promise<Map<string, ScheduleTable>> {
  const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const tables = new Map<string, ScheduleTable>();
  for (const sheetName of workbook.SheetNames) {
    const raw = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[sheetName], { header: 1, raw: false, defval: '' });
    const rows = raw.map((r) => Array.from(r, cell));
    const headerAt = rows.findIndex((r) => r.some((c) => c.toLowerCase() === 'pđ'));
    if (headerAt < 0) continue;
    const title = rows.slice(0, headerAt).flat().find((c) => dateKey(c)) ?? '';
    const titleKey = dateKey(title);
    if (!titleKey) continue;
    // Tên sheet "2.1" mà tiêu đề ghi 2/12: đúng ngày, sai tháng thì tin tên sheet
    let key = titleKey;
    const sheet = sheetName.trim().match(/^(\d{1,2})\.(\d{1,2})$/);
    const [year, month, day] = titleKey.split('-').map(Number);
    if (sheet && Number(sheet[1]) === day && Number(sheet[2]) !== month) {
      const sheetMonth = Number(sheet[2]);
      key = dateKey(`${day}/${sheetMonth}/${month === 12 && sheetMonth === 1 ? year + 1 : year}`);
    }
    const header = rows[headerAt];
    const col = columns(header);
    const body = rows.slice(headerAt + 1).filter((r) => r[col.scene]);
    if (!body.length) continue;
    // Bỏ các cột trống hoàn toàn ở cuối bảng
    const width = Math.max(...[header, ...body].map((r) => r.reduce((last, c, i) => (c ? i + 1 : last), 0)));
    const cut = (r: string[]) => Array.from({ length: width }, (_, i) => r[i] ?? '');
    const fixed = key !== titleKey;
    tables.set(key, {
      title: fixed ? title.replace(/\d{1,2}[./-]\d{1,2}[./-]\d{4}/, showDate(key)) : title,
      header: cut(header),
      rows: body.map(cut),
      wrongDate: fixed ? titleKey : undefined,
    });
  }
  return tables;
}

export interface DayScene {
  key: string;
  label: string;
  pages: number;
}

/** Danh sách phân đoạn và số trang của 1 ngày quay */
export function scenesOfDay(day: ScheduleDay): DayScene[] {
  const make = (episode: string, scene: string, pages: number): DayScene => {
    const ep = episode.replace(/\.0$/, '');
    return { key: `${ep}|${scene}`, label: `${ep ? `Tập ${ep} · ` : ''}PĐ ${scene}`, pages };
  };
  if (day.table) {
    const col = columns(day.table.header);
    return day.table.rows.map((r) => make(r[col.episode] ?? '', r[col.scene] ?? '', toNumber(r[col.pages])));
  }
  return day.entries.map((e) => make(e.episode ?? '', e.sceneNumber, e.pages ?? 0));
}

/** Tạo thẻ ngày quay từ bảng Excel cho ngày chưa có trong app */
export function dayFromTable(key: string, table: ScheduleTable): ScheduleDay {
  const col = columns(table.header);
  const entries: ScheduleSceneEntry[] = table.rows.map((r) => {
    const cast = (r[col.cast] ?? '').split(/[,\n+]/).map((c) => c.trim()).filter(Boolean);
    return {
      sceneNumber: r[col.scene] ?? '',
      episode: (r[col.episode] ?? '').replace(/\.0$/, ''),
      timeSlot: '',
      location: r[col.place] ?? '',
      cast,
      castCount: cast.length,
      estimatedMics: Math.max(1, cast.length),
      pages: toNumber(r[col.pages]),
      notes: '',
    };
  });
  const mics = Math.max(0, ...entries.map((e) => e.estimatedMics));
  return {
    id: `sched_table_${key}`,
    projectId: 'general',
    dateLabel: showDate(key),
    dayTitle: table.title,
    totalCastCount: new Set(entries.flatMap((e) => e.cast)).size,
    maxMicsNeeded: mics,
    highMicAlert: false,
    alertMessage: '',
    aiDailySummary: '',
    entries,
    sourceType: 'excel',
    createdAt: Date.now(),
    table,
  };
}

/** Số trang đã quay được của 1 ngày (trừ các đoạn còn thiếu) */
export function pagesShot(day: ScheduleDay, record: ShotRecord): number {
  if (record.status !== 'shot') return 0;
  return scenesOfDay(day)
    .filter((s) => !record.missed.includes(s.key))
    .reduce((sum, s) => sum + s.pages, 0);
}

export const round1 = (n: number) => Math.round(n * 10) / 10;

export function shootingTotals(records: ShotRecord[]) {
  const shot = records.filter((r) => r.status === 'shot');
  return {
    days: shot.length,
    pages: round1(shot.reduce((sum, r) => sum + r.pages, 0)),
    unknown: shot.filter((r) => !r.pages).length,
  };
}

/** 4 ngày đã quay trước khi có chức năng đếm */
const FIRST_DAYS = ['2026-12-25', '2026-12-26', '2026-12-28', '2026-12-29'];
const AUTO_FROM = '2026-12-30';

/**
 * Cập nhật sổ ngày quay: ngày đã qua mà chưa trả lời thì mặc định quay đủ,
 * số trang được tính lại theo lịch và được giữ kể cả khi xóa lịch.
 */
export function refreshShotDays(records: ShotRecord[] | undefined, schedules: ScheduleDay[]): ShotRecord[] {
  const next: ShotRecord[] =
    records ?? FIRST_DAYS.map((date) => ({ date, status: 'shot', missed: [], pages: 0, confirmed: true }));
  const byDate = new Map(schedules.filter((d) => d.entries.length).map((d) => [dateKey(d.dateLabel), d]));
  const added: ShotRecord[] = [...byDate.keys()]
    .filter((k) => k >= AUTO_FROM && k < todayKey() && !next.some((r) => r.date === k))
    .map((date) => ({ date, status: 'shot', missed: [], pages: 0, confirmed: false }));
  let changed = !records || added.length > 0;
  const all = [...next, ...added].map((record) => {
    const day = byDate.get(record.date);
    if (!day) return record;
    const pages = round1(pagesShot(day, record));
    if (pages === record.pages || (record.status === 'shot' && !scenesOfDay(day).some((s) => s.pages))) return record;
    changed = true;
    return { ...record, pages };
  });
  return changed ? all : (records as ShotRecord[]);
}

/** Liệt kê chỗ ảnh lịch mới khác lịch đang có (thường là từ Excel) */
export function compareDays(before: ScheduleDay, after: ScheduleDay): string[] {
  const norm = (d: ScheduleDay) =>
    new Map(scenesOfDay(d).map((s) => [s.key.toLowerCase().replace(/\s+/g, ''), s]));
  const a = norm(before);
  const b = norm(after);
  const changes: string[] = [];
  for (const [key, scene] of b) {
    const old = a.get(key);
    if (!old) changes.push(`Thêm ${scene.label}`);
    else if (round1(old.pages) !== round1(scene.pages)) changes.push(`${scene.label}: ${old.pages} → ${scene.pages} trang`);
  }
  for (const [key, scene] of a) if (!b.has(key)) changes.push(`Bỏ ${scene.label}`);
  return changes;
}
