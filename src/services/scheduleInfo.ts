import type { ScheduleDay, ScriptProject } from '../types';

const RISKS: Array<[string, RegExp]> = [
  ['Mưa', /mưa/i],
  ['Không mặc áo / hở', /không (mặc )?áo|cởi trần|ở trần|trang phục hở/i],
  ['Nước vào người', /(tạt|đổ|té|xối|dội) nước|xuống nước|ngâm nước|đi tắm|đang tắm/i],
];

/** Cảnh báo của 1 ngày: loại rủi ro kèm các phân đoạn liên quan */
export function dayRisks(day: ScheduleDay, projects: ScriptProject[]) {
  return RISKS.map(([label, pattern]) => {
    const scenes = day.entries
      .filter((e) => {
        const scene = findScene(e, projects)?.scene;
        const text = [e.notes, e.location, ...(scene?.soundWarnings ?? [])].join(' ').normalize('NFC');
        return pattern.test(text);
      })
      .map((e) => e.sceneNumber);
    return { label, scenes: [...new Set(scenes)] };
  }).filter((r) => r.scenes.length > 0);
}

const norm = (s: string) => s.normalize('NFC').trim().toLowerCase();

/** Lịch hay ghi tên gọi ngắn: "Thành" là "Chí Thành" */
const sameName = (a: string, b: string) => a === b || a.endsWith(` ${b}`) || b.endsWith(` ${a}`);

/** Chỉ ghép lịch với kịch bản khi đúng số tập VÀ trùng ít nhất 1 diễn viên */
export function matchScene(entry: ScheduleDay['entries'][number], project: ScriptProject | null) {
  const episode = project?.fileName.normalize('NFC').match(/tập\s*(\d+)/i)?.[1];
  if (!project || !episode || Number(entry.episode) !== Number(episode)) return undefined;
  const cast = entry.cast.map(norm);
  const code = norm(entry.sceneNumber);
  // "11A" không có trong kịch bản thì lấy PĐ chính 11
  const scene =
    project.scenes.find((s) => norm(s.sceneNumber) === code) ??
    project.scenes.find((s) => norm(s.sceneNumber) === code.replace(/(\.\w+|[a-z])$/, ''));
  return scene?.characters.some((c) => cast.some((n) => sameName(norm(c), n))) ? scene : undefined;
}

/** Tìm cảnh trong mọi tập đã nạp */
export function findScene(entry: ScheduleDay['entries'][number], projects: ScriptProject[]) {
  for (const project of projects) {
    const scene = matchScene(entry, project);
    if (scene) return { project, scene };
  }
  return undefined;
}
