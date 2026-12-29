import JSZip from 'jszip';
import type { Scene, ScriptLine, ScriptRun } from '../types';

/** Khóa so khớp dòng: bỏ thẻ [PĐ x] và mọi khoảng trắng */
export function lineKey(text: string): string {
  return text.normalize('NFC').replace(/^\s*\[\s*p[dđ][^\]]*\]/i, '').replace(/\s+/g, '');
}

type Format = {
  b?: boolean;
  i?: boolean;
  u?: boolean;
  caps?: boolean;
  align?: ScriptLine['align'];
  left?: number;
  right?: number;
};

const child = (el: Element | undefined, tag: string): Element | undefined =>
  el ? Array.from(el.children).find((c) => c.nodeName === tag) : undefined;

const isOn = (el: Element | undefined) => !['0', 'false', 'none'].includes(el?.getAttribute('w:val') ?? '');

/** Đọc các thuộc tính định dạng có khai báo trong pPr / rPr */
function readFormat(pPr?: Element, rPr?: Element): Format {
  const f: Format = {};
  const toggles = [['w:b', 'b'], ['w:i', 'i'], ['w:u', 'u'], ['w:caps', 'caps']] as const;
  for (const [tag, key] of toggles) {
    const el = child(rPr, tag);
    if (el) f[key] = isOn(el);
  }
  const jc = child(pPr, 'w:jc')?.getAttribute('w:val');
  if (jc) f.align = jc === 'center' ? 'center' : jc === 'right' || jc === 'end' ? 'right' : jc === 'both' ? 'justify' : 'left';
  const ind = child(pPr, 'w:ind');
  const left = ind?.getAttribute('w:left') ?? ind?.getAttribute('w:start');
  const right = ind?.getAttribute('w:right') ?? ind?.getAttribute('w:end');
  if (left) f.left = Number(left);
  if (right) f.right = Number(right);
  return f;
}

/** Đọc định dạng từng đoạn trong file .docx (đậm, nghiêng, gạch chân, canh lề) */
export async function readDocxFormat(file: File): Promise<ScriptLine[]> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) return [];
  const parser = new DOMParser();

  const styles = new Map<string, Element>();
  let defaultStyle = '';
  const stylesXml = await zip.file('word/styles.xml')?.async('string');
  if (stylesXml) {
    for (const s of Array.from(parser.parseFromString(stylesXml, 'text/xml').getElementsByTagName('w:style'))) {
      const id = s.getAttribute('w:styleId') ?? '';
      styles.set(id, s);
      if (s.getAttribute('w:type') === 'paragraph' && s.getAttribute('w:default') === '1') defaultStyle = id;
    }
  }
  const styleFormat = (id: string | null | undefined, depth = 0): Format => {
    const s = id ? styles.get(id) : undefined;
    if (!s || depth > 10) return {};
    return {
      ...styleFormat(child(s, 'w:basedOn')?.getAttribute('w:val'), depth + 1),
      ...readFormat(child(s, 'w:pPr'), child(s, 'w:rPr')),
    };
  };

  const doc = parser.parseFromString(xml, 'text/xml');
  const lines: ScriptLine[] = [];
  for (const p of Array.from(doc.getElementsByTagName('w:p'))) {
    const pPr = child(p, 'w:pPr');
    const base: Format = {
      ...styleFormat(child(pPr, 'w:pStyle')?.getAttribute('w:val') ?? defaultStyle),
      ...readFormat(pPr),
    };
    const runs: ScriptRun[] = [];
    for (const r of Array.from(p.getElementsByTagName('w:r'))) {
      const text = Array.from(r.children)
        .map((c) => (c.nodeName === 'w:t' ? c.textContent || '' : ['w:tab', 'w:br', 'w:cr'].includes(c.nodeName) ? ' ' : ''))
        .join('');
      if (!text) continue;
      const rPr = child(r, 'w:rPr');
      const f = { ...base, ...styleFormat(child(rPr, 'w:rStyle')?.getAttribute('w:val')), ...readFormat(undefined, rPr) };
      runs.push({ t: f.caps ? text.toLocaleUpperCase('vi-VN') : text, b: f.b, i: f.i, u: f.u });
    }
    const key = lineKey(runs.map((r) => r.t).join('')).toLocaleLowerCase('vi-VN');
    if (key) lines.push({ key, runs, align: base.align, left: base.left, right: base.right });
  }
  return lines;
}

const textOf = (s: Scene) => lineKey(s.originalScriptText ?? s.scriptText ?? '');

/** So bản cũ và bản mới: PĐ cũ tương ứng PĐ mới nào, PĐ nào đã đổi */
export function compareScripts(oldScenes: Scene[], newScenes: Scene[]) {
  const sceneMap = new Map<string, string>();
  const same = new Set<string>();
  // Ưu tiên khớp theo nội dung (phòng khi chèn thêm cảnh làm đổi số), sau đó mới theo số
  for (const old of oldScenes) {
    const match = textOf(old) ? newScenes.find((n) => textOf(n) === textOf(old)) : undefined;
    if (match) {
      sceneMap.set(old.sceneNumber, match.sceneNumber);
      same.add(match.sceneNumber);
    }
  }
  for (const old of oldScenes) {
    if (!sceneMap.has(old.sceneNumber)) sceneMap.set(old.sceneNumber, old.sceneNumber);
  }
  const changed = newScenes.filter((n) => !same.has(n.sceneNumber)).map((n) => n.sceneNumber);
  return { sceneMap, changed };
}

/** Gắn định dạng vào từng phân đoạn, dò lần lượt theo thứ tự trong file */
export function attachFormat(scenes: Scene[], lines: ScriptLine[]): Scene[] {
  let pointer = 0;
  return scenes.map((scene) => {
    const source = scene.originalScriptText ?? scene.scriptText;
    if (!source) return scene;
    const scriptLines: ScriptLine[] = [];
    for (const raw of source.split('\n')) {
      const key = lineKey(raw).toLocaleLowerCase('vi-VN');
      if (!key) continue;
      const found = lines.findIndex((l, i) => i >= pointer && l.key === key);
      if (found < 0) continue;
      scriptLines.push(lines[found]);
      pointer = found + 1;
    }
    return { ...scene, scriptLines };
  });
}

/** Số trang mà Word đã lưu trong file .docx */
export async function readDocxPageCount(file: File): Promise<number> {
  if (!/\.docx$/i.test(file.name)) return 0;
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const xml = await zip.file('docProps/app.xml')?.async('string');
  return Number(xml?.match(/<Pages>(\d+)<\/Pages>/)?.[1] ?? 0);
}
