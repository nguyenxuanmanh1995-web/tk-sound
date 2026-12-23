import JSZip from 'jszip';
import * as XLSX from 'xlsx';

/**
 * Extracts readable text from .docx (via JSZip reading word/document.xml directly),
 * .doc (best-effort binary extraction), or .txt files and tags scene headings with [PĐ X].
 */
export async function extractScriptText(file: File): Promise<{ text: string; warning?: string }> {
  const name = file.name.toLowerCase();

  if (name.endsWith('.txt') || name.endsWith('.md')) {
    const text = await file.text();
    return { text: autoNumberScenes(normalizeWhitespace(text)) };
  }

  if (name.endsWith('.docx')) {
    const arrayBuffer = await file.arrayBuffer();
    const { text, warning } = await extractDocxFromXml(arrayBuffer);
    return { text: normalizeWhitespace(text), warning };
  }

  if (name.endsWith('.doc')) {
    const arrayBuffer = await file.arrayBuffer();
    // Check if it's actually a .docx zip renamed to .doc
    const header = new Uint8Array(arrayBuffer.slice(0, 4));
    if (header[0] === 0x50 && header[1] === 0x4b) {
      const { text, warning } = await extractDocxFromXml(arrayBuffer);
      return { text: normalizeWhitespace(text), warning };
    }

    const extracted = extractTextFromLegacyDoc(arrayBuffer);
    if (extracted.length < 80) {
      throw new Error(
        'Không đọc được nội dung file .doc cũ này (mã hóa nhị phân phức tạp). Vui lòng mở bằng Word/Google Docs và lưu lại thành .docx rồi tải lên nhé.'
      );
    }
    return {
      text: autoNumberScenes(extracted),
      warning:
        'File .doc định dạng cũ đã được trích xuất văn bản. Nếu thấy thiếu chữ, bạn nên lưu sang .docx để đạt độ chính xác 100%.',
    };
  }

  throw new Error('Định dạng kịch bản chưa hỗ trợ. Vui lòng chọn file .doc, .docx hoặc .txt.');
}

// ---- Nhận diện phân đoạn ----
// "NỘI"/"NGOẠI" phải đứng như một mục của tiêu đề (sau dấu . - – / , ( hoặc đầu dòng),
// để lời thoại kiểu "Bà nội - ..." không bị tính là phân đoạn.
const INT_EXT_REGEX =
  /(?:^|[.\-–—/,():])\s*(?:nội|ngoại)(?:\s+(?:ngoại|nội))?(?=\s*(?:$|[.\-–—/,():])|\s+(?:ngày|đêm|sáng|trưa|chiều|tối|rạng))/i;
const GROUP_HEADING_REGEX = /(?:^|\s|\))(?:cụm\s*cảnh|montage)(?=$|[\s.:\-–])/i;
const SUB_NUMBER_REGEX = /^\d{1,3}\.(?:\d+|[a-z](?![a-zà-ỹ]))/i; // 1.1, 4.a: mục con, không tính riêng

function looksLikeHeading(text: string): boolean {
  return text.length <= 160 && (INT_EXT_REGEX.test(text) || GROUP_HEADING_REGEX.test(text));
}

/**
 * Đọc trực tiếp word/document.xml. Nếu kịch bản dùng đánh số tự động của Word,
 * danh sách đó là nguồn đếm chuẩn: mỗi mục cấp 1 là một phân đoạn, mục cấp dưới
 * (a, b, c...) thuộc về phân đoạn cha.
 */
async function extractDocxFromXml(arrayBuffer: ArrayBuffer): Promise<{ text: string; warning?: string }> {
  const zip = await JSZip.loadAsync(arrayBuffer);
  const documentXmlFile = zip.file('word/document.xml');
  if (!documentXmlFile) {
    throw new Error('Không tìm thấy word/document.xml trong file .docx.');
  }

  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(await documentXmlFile.async('string'), 'text/xml');
  const attr = (el: Element | undefined, tag: string) =>
    el?.getElementsByTagName(tag)[0]?.getAttribute('w:val') ?? undefined;

  // Một số kịch bản gắn đánh số vào Style thay vì vào từng dòng.
  const styleNumbering = new Map<string, { numId?: string; level: string }>();
  const stylesXml = await zip.file('word/styles.xml')?.async('string');
  if (stylesXml) {
    const styles = parser.parseFromString(stylesXml, 'text/xml');
    for (const style of Array.from(styles.getElementsByTagName('w:style'))) {
      const numPr = style.getElementsByTagName('w:numPr')[0];
      const id = style.getAttribute('w:styleId');
      if (id && numPr) styleNumbering.set(id, { numId: attr(numPr, 'w:numId'), level: attr(numPr, 'w:ilvl') ?? '0' });
    }
  }

  const paragraphs = Array.from(xmlDoc.getElementsByTagName('w:p'))
    .map((p) => {
      const pPr = p.getElementsByTagName('w:pPr')[0];
      const numPr = pPr?.getElementsByTagName('w:numPr')[0];
      const fromStyle = styleNumbering.get(attr(pPr, 'w:pStyle') ?? '');
      const numId = attr(numPr, 'w:numId') ?? fromStyle?.numId;
      const level = attr(numPr, 'w:ilvl') ?? fromStyle?.level ?? '0';
      return { text: getWordParagraphText(p), numId: numId === '0' ? undefined : numId, level };
    })
    .filter((p) => p.text);

  // Danh sách nào có từ một nửa số mục cấp 1 là tiêu đề cảnh thì đó là danh sách phân đoạn.
  const stats = new Map<string, { total: number; headings: number }>();
  for (const p of paragraphs) {
    if (!p.numId || p.level !== '0') continue;
    const s = stats.get(p.numId) ?? { total: 0, headings: 0 };
    s.total += 1;
    if (looksLikeHeading(p.text)) s.headings += 1;
    stats.set(p.numId, s);
  }
  const sceneLists = new Set(
    [...stats].filter(([, s]) => s.headings >= 2 && s.headings * 2 >= s.total).map(([id]) => id)
  );

  if (sceneLists.size === 0) {
    return { text: autoNumberScenes(paragraphs.map((p) => p.text).join('\n')) };
  }

  let sceneCounter = 0;
  const uncounted: string[] = [];
  const lines = paragraphs.map((p) => {
    if (p.numId && p.level === '0' && sceneLists.has(p.numId)) {
      sceneCounter += 1;
      return `[PĐ ${sceneCounter}] ${p.text}`;
    }
    if (!p.numId && looksLikeHeading(p.text) && /^\d/.test(p.text)) uncounted.push(p.text);
    return p.text;
  });

  return {
    text: lines.join('\n'),
    warning: uncounted.length
      ? `Đếm được ${sceneCounter} phân đoạn. Các dòng sau giống tiêu đề cảnh nhưng được gộp vào phân đoạn đứng trước, bạn hãy kiểm tra: ${uncounted.join(' | ')}`
      : undefined,
  };
}

function getWordParagraphText(p: Element): string {
  const parts: string[] = [];

  const walk = (node: Node) => {
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const name = el.nodeName;

    if (name === 'w:t') {
      parts.push(el.textContent || '');
      return;
    }
    if (name === 'w:tab' || name === 'w:br' || name === 'w:cr') {
      parts.push(' ');
      return;
    }

    for (let i = 0; i < el.childNodes.length; i++) {
      walk(el.childNodes[i]);
    }
  };

  walk(p);
  return parts.join('').normalize('NFC').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Dùng khi không có đánh số tự động của Word (.txt, .doc cũ, số gõ tay).
 */
function autoNumberScenes(text: string): string {
  let sceneCounter = 0;
  const numbered = /^(?:(?:pđ|phân\s*đoạn|cảnh)\s*[:\-]?\s*)?(\d{1,3}[a-z]?)\s*(?:[.\-:/)]|$|\s)/i;

  return text
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (!looksLikeHeading(trimmed) || SUB_NUMBER_REGEX.test(trimmed)) return line;
      const number = trimmed.match(numbered)?.[1];
      sceneCounter = number ? parseInt(number, 10) : sceneCounter + 1;
      return `[PĐ ${number ?? sceneCounter}] ${trimmed}`;
    })
    .join('\n');
}

function extractTextFromLegacyDoc(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunks: string[] = [];

  let currentRun = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const code = bytes[i] | (bytes[i + 1] << 8);
    if (isValidTextCharCode(code)) {
      currentRun += code === 0x000d ? '\n' : String.fromCharCode(code);
    } else {
      if (currentRun.trim().length >= 12) {
        chunks.push(currentRun);
      }
      currentRun = '';
    }
  }
  if (currentRun.trim().length >= 12) {
    chunks.push(currentRun);
  }

  const filtered = chunks.filter((chunk) => {
    const trimmed = chunk.trim();
    if (trimmed.length < 10) return false;
    if (
      /^(Times New Roman|Calibri|Arial|Tahoma|Cambria|Normal|Heading|Microsoft|Root Entry|WordDocument)/i.test(
        trimmed
      )
    ) {
      return false;
    }
    return /\s/.test(trimmed);
  });

  if (filtered.length > 0) {
    return normalizeWhitespace(filtered.join('\n'));
  }

  let asciiRun = '';
  const asciiChunks: string[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if ((b >= 32 && b <= 126) || b === 10 || b === 13 || b === 9) {
      asciiRun += b === 13 ? '\n' : String.fromCharCode(b);
    } else {
      if (asciiRun.trim().length >= 20) {
        asciiChunks.push(asciiRun);
      }
      asciiRun = '';
    }
  }
  return normalizeWhitespace(asciiChunks.join('\n'));
}

function isValidTextCharCode(code: number): boolean {
  if (code === 0x000a || code === 0x000d || code === 0x0009) return true;
  if (code >= 0x0020 && code <= 0x007e) return true;
  if (code >= 0x00c0 && code <= 0x024f) return true;
  if (code >= 0x1e00 && code <= 0x1eff) return true;
  if (code >= 0x2010 && code <= 0x2027) return true;
  return false;
}

function normalizeWhitespace(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function extractExcelScheduleText(file: File): Promise<string> {
  const arrayBuffer = await file.arrayBuffer();
  const workbook = XLSX.read(arrayBuffer, { type: 'array' });
  const sections: string[] = [];

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false });
    if (csv.trim()) {
      sections.push(`=== SHEET: ${sheetName} ===\n${csv}`);
    }
  }

  const combined = sections.join('\n\n');
  if (!combined.trim()) {
    throw new Error('File Excel không có dữ liệu.');
  }
  return combined;
}

export function fileToBase64(file: File): Promise<{ base64: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      const [header, base64] = dataUrl.split(',');
      const mimeMatch = header.match(/data:(.*?);/);
      resolve({
        base64,
        mimeType: mimeMatch ? mimeMatch[1] : file.type || 'image/jpeg',
      });
    };
    reader.onerror = () => reject(new Error('Không thể đọc file ảnh.'));
    reader.readAsDataURL(file);
  });
}
