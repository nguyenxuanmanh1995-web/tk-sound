import type { ScheduleDay, ScriptProject } from '../types';

const RISKS: Array<[string, RegExp]> = [
  ['Mưa', /mưa/i],
  ['Không mặc áo / hở', /không (mặc )?áo|cởi trần|ở trần|trang phục hở/i],
  ['Nước vào người', /(tạt|đổ|té|xối|dội) nước|xuống nước|ngâm nước|đi tắm|đang tắm/i],
];

/** Cảnh báo của 1 ngày: loại rủi ro kèm các phân đoạn liên quan */
export function dayRisks(day: ScheduleDay, project: ScriptProject | null) {
  return RISKS.map(([label, pattern]) => {
    const scenes = day.entries
      .filter((e) => {
        const scene = matchScene(e, project);
        const text = [e.notes, e.location, ...(scene?.soundWarnings ?? [])].join(' ').normalize('NFC');
        return pattern.test(text);
      })
      .map((e) => e.sceneNumber);
    return { label, scenes: [...new Set(scenes)] };
  }).filter((r) => r.scenes.length > 0);
}

const norm = (s: string) => s.normalize('NFC').trim().toLowerCase();

/** Chỉ ghép lịch với kịch bản khi đúng số tập VÀ trùng ít nhất 1 diễn viên */
export function matchScene(entry: ScheduleDay['entries'][number], project: ScriptProject | null) {
  const episode = project?.fileName.normalize('NFC').match(/tập\s*(\d+)/i)?.[1];
  if (!project || !episode || Number(entry.episode) !== Number(episode)) return undefined;
  const cast = entry.cast.map(norm);
  return project.scenes.find(
    (s) => norm(s.sceneNumber) === norm(entry.sceneNumber) && s.characters.some((c) => cast.includes(norm(c)))
  );
}
