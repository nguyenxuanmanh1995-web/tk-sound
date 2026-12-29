import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import type { AppDataState, ScheduleDay } from '../types';
import { dayRisks, matchScene } from './scheduleInfo';

const HOUR = 7;

/** "24/12/2026" -> 7 giờ sáng ngày đó */
function dayDate(label: string): Date | null {
  const m = label.match(/(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
  return m ? new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]), HOUR, 0, 0) : null;
}

const idOf = (d: Date) => d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();

/** Nội dung nhắc cho ngày mai: số mic, cảnh đông người, mưa... */
function tomorrowText(days: ScheduleDay[], state: AppDataState): string {
  const limit = state.settings.highMicThreshold;
  const mics = Math.max(...days.map((d) => d.maxMicsNeeded));
  const crowded = days.flatMap((d) =>
    d.entries.filter((e) => e.estimatedMics >= limit || e.castCount >= limit).map((e) => e.sceneNumber)
  );
  const risks = days.flatMap((d) => dayRisks(d, state.projects)).map((r) => `${r.label}: PĐ ${r.scenes.join(', ')}`);
  return [
    `Ngày mai: tối đa ${mics} mic cài`,
    crowded.length ? `Đông người: PĐ ${crowded.join(', ')}` : '',
    ...risks,
  ]
    .filter(Boolean)
    .join('. ');
}

/** Các phân đoạn quay hôm nay còn đoạn OFF chưa thu */
function todayOffText(days: ScheduleDay[], state: AppDataState): string {
  const scenes = new Set<string>();
  for (const entry of days.flatMap((d) => d.entries)) {
    for (const project of state.projects) {
      const scene = matchScene(entry, project);
      if (!scene) continue;
      const pending = state.offTracks.some(
        (o) =>
          o.projectId === project.id &&
          o.status !== 'recorded_on_set' &&
          o.sceneNumber.toLowerCase() === scene.sceneNumber.toLowerCase()
      );
      if (pending) scenes.add(`Tập ${entry.episode} PĐ ${entry.sceneNumber}`);
    }
  }
  return scenes.size ? `Hôm nay cần thu OFF: ${[...scenes].join(', ')}` : '';
}

function buildNotifications(state: AppDataState) {
  const byDate = new Map<number, { date: Date; days: ScheduleDay[] }>();
  for (const day of state.schedules) {
    const date = dayDate(day.dateLabel);
    if (!date || !day.entries.length) continue;
    const item = byDate.get(idOf(date)) ?? { date, days: [] };
    item.days.push(day);
    byDate.set(idOf(date), item);
  }

  // Sáng ngày quay và sáng hôm trước đó đều có thể cần nhắc
  const mornings = new Map<number, Date>();
  for (const { date } of byDate.values()) {
    const before = new Date(date);
    before.setDate(before.getDate() - 1);
    const after = new Date(date);
    after.setDate(after.getDate() + 1);
    mornings.set(idOf(after), after);
    mornings.set(idOf(date), date);
    mornings.set(idOf(before), before);
  }

  return [...mornings.values()]
    .filter((at) => at.getTime() > Date.now())
    .sort((a, b) => a.getTime() - b.getTime())
    .slice(0, 60)
    .flatMap((at) => {
      const next = new Date(at);
      next.setDate(next.getDate() + 1);
      const today = byDate.get(idOf(at));
      const tomorrow = byDate.get(idOf(next));
      const previous = new Date(at);
      previous.setDate(previous.getDate() - 1);
      const body = [
        byDate.has(idOf(previous)) ? 'Hôm qua quay đủ chưa? Mở app để tích đoạn còn thiếu.' : '',
        today ? todayOffText(today.days, state) : '',
        tomorrow ? tomorrowText(tomorrow.days, state) : '',
      ]
        .filter(Boolean)
        .join('\n');
      return body
        ? [{ id: idOf(at), title: 'Tiền Kỳ Sound', body, largeBody: body, schedule: { at, allowWhileIdle: true } }]
        : [];
    });
}

let queue: Promise<unknown> = Promise.resolve();

/** Đặt lại toàn bộ thông báo theo lịch mới nhất (chỉ chạy trên app điện thoại) */
export function syncNotifications(state: AppDataState): void {
  if (!Capacitor.isNativePlatform()) return;
  queue = queue
    .then(async () => {
      if ((await LocalNotifications.checkPermissions()).display !== 'granted') return;
      const pending = await LocalNotifications.getPending();
      if (pending.notifications.length) {
        await LocalNotifications.cancel({ notifications: pending.notifications.map((n) => ({ id: n.id })) });
      }
      const notifications = buildNotifications(state);
      if (notifications.length) await LocalNotifications.schedule({ notifications });
    })
    .catch((error) => console.warn('Không đặt được thông báo', error));
}

/** Xin quyền, đặt lịch nhắc và gửi 1 thông báo thử */
export async function enableNotifications(state: AppDataState): Promise<string> {
  if (!Capacitor.isNativePlatform()) return 'Thông báo chỉ hoạt động trên app cài ở điện thoại.';
  const permission = await LocalNotifications.requestPermissions();
  if (permission.display !== 'granted') {
    return 'Bạn chưa cho phép thông báo. Hãy bật trong Cài đặt điện thoại > Ứng dụng > Tiền Kỳ Sound > Thông báo.';
  }
  syncNotifications(state);
  await queue;
  const count = buildNotifications(state).length;
  await LocalNotifications.schedule({
    notifications: [
      { id: 1, title: 'Tiền Kỳ Sound', body: 'Thông báo đã bật.', schedule: { at: new Date(Date.now() + 5000) } },
    ],
  });
  return `Đã bật. Có ${count} thông báo 7 giờ sáng đang chờ. Thông báo thử sẽ hiện sau vài giây.`;
}
