import type { ScheduleDay, ScriptProject } from '../types';

const RISKS: Array<[string, RegExp]> = [
  ['Mưa', /mưa/i],
  ['Không mặc áo / hở', /không (mặc )?áo|cởi trần|ở trần|trang phục hở/i],
  ['Nước vào người', /(tạt|đổ|té|xối|dội) nước|xuống nước|ngâm nước|đi tắm|đang tắm/i],
];

/** Cảnh báo của 1 ngày: loại rủi ro kèm các phân đoạn liên quan */
export function dayRisks(day: ScheduleDay, project: ScriptProject | null) {
  // Chỉ lấy cảnh báo từ kịch bản khi đúng số tập, tránh ghép nhầm
  const scriptEpisode = project?.fileName.normalize('NFC').match(/tập\s*(\d+)/i)?.[1];
  return RISKS.map(([label, pattern]) => {
    const scenes = day.entries
      .filter((e) => {
        const scene =
          scriptEpisode && Number(e.episode) === Number(scriptEpisode)
            ? project?.scenes.find((s) => s.sceneNumber === e.sceneNumber)
            : undefined;
        const text = [e.notes, e.location, ...(scene?.soundWarnings ?? [])].join(' ').normalize('NFC');
        return pattern.test(text);
      })
      .map((e) => e.sceneNumber);
    return { label, scenes: [...new Set(scenes)] };
  }).filter((r) => r.scenes.length > 0);
}
