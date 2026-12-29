import type { BulkChange, OffRevision, OffTrackItem, OffTrackType, Scene, ScheduleDay, ScriptProject } from '../types';

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string; thought?: boolean }>;
    };
    finishReason?: string;
  }>;
  error?: {
    message?: string;
    code?: number;
  };
}

type GeminiPart = { text?: string; inlineData?: { mimeType: string; data: string } };

const FALLBACK_MODEL = 'gemini-3.5-flash-lite';
/** Lịch quay luôn dùng bản Flash nhẹ cho nhanh và nhiều lượt */
const SCHEDULE_MODEL = FALLBACK_MODEL;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Mã phân đoạn: 4, 4a, 18.b, tập4pd5.a */
const SCENE_CODE = String.raw`(?:t[aậ]p\s*\d+\s*p[dđ]\s*)?\d+(?:\.\w+|[a-z])?`;

/** Chuẩn hóa để so khớp mã phân đoạn giữa thẻ và kết quả AI */
function sceneKey(code: string): string {
  return code.normalize('NFC').toLowerCase().replace(/\s+/g, '');
}

function cleanSceneNumber(raw: unknown, fallback: string): string {
  const text = String(raw ?? '').trim();
  if (!text) return fallback;

  // "[PĐ 4]", "[PĐ 18.b]", "[PĐ tập4pd5.a]"
  const bracketMatch = text.match(new RegExp(String.raw`\[\s*p[dđ]\s*(${SCENE_CODE})\s*\]`, 'i'));
  if (bracketMatch) return bracketMatch[1].replace(/\s+/g, '');

  const tapPdMatch = text.match(/t[aậ]p\s*\d+\s*p[dđ]\s*\d+(?:\.\w+|[a-z])?/i);
  if (tapPdMatch) return tapPdMatch[0].replace(/\s+/g, '');

  const pdMatch = text.match(/^(?:p[dđ]|ph[aâ]n\s*đo[aạ]n|c[aả]nh)\s*[:\-]?\s*(\d+(?:\.\w+|\w)?)\b/i);
  if (pdMatch) return pdMatch[1];

  const leadingNum = text.match(/^(\d+(?:\.\w+|\w)?)\b/);
  if (leadingNum && text.length > 10) return leadingNum[1];

  if (text.length > 20 || /\b(n[oộ]i|ngo[aạ]i|ng[aà]y|đ[eê]m|s[aá]ng|chi[eề]u)\b/i.test(text)) {
    return fallback;
  }

  return text;
}

/** Đọc JSON an toàn, kể cả khi model bọc ```json hoặc kèm chữ thừa */
function safeParseJson<T>(raw: string): T {
  const text = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');

  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) {
      throw new Error('Gemini trả về dữ liệu không phải JSON hợp lệ. Vui lòng thử lại.');
    }
    try {
      value = JSON.parse(text.slice(start, end + 1));
    } catch {
      throw new Error('Gemini trả về JSON bị lỗi hoặc bị cắt giữa chừng. Vui lòng thử lại.');
    }
  }

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Gemini trả về JSON sai cấu trúc. Vui lòng thử lại.');
  }
  return value as T;
}

/** Đổi lỗi tiếng Anh của Gemini sang tiếng Việt dễ hiểu */
function toVietnameseError(message: string, status: number, model: string): string {
  if (/per\s*day/i.test(message)) {
    const wait = message.match(/retry in\s+(?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?/i);
    const seconds = wait
      ? Number(wait[1] || 0) * 3600 + Number(wait[2] || 0) * 60 + Number(wait[3] || 0)
      : 0;
    const when = seconds
      ? ` Dùng lại được lúc khoảng ${new Date(Date.now() + seconds * 1000).toLocaleTimeString('vi-VN', {
          hour: '2-digit',
          minute: '2-digit',
        })}.`
      : ' Hãy thử lại sau.';
    return `Đã hết lượt miễn phí trong ngày của model ${model}.${when}`;
  }
  if (status === 429) return 'Bạn đang gọi AI quá nhanh hoặc đã hết hạn mức. Đợi vài phút rồi thử lại.';
  if (status === 503 || /high demand|overloaded/i.test(message)) {
    return 'Máy chủ AI đang quá tải. Đợi vài phút rồi thử lại.';
  }
  if (/api key not valid|api_key_invalid|permission denied/i.test(message)) {
    return 'API key không đúng hoặc không có quyền. Vào Cài đặt kiểm tra lại key.';
  }
  return `AI báo lỗi (${status}): ${message.slice(0, 200)}`;
}

/** Đợi tới khi người dùng quay lại app (Android hay ngắt mạng khi app chạy nền) */
function waitUntilVisible(): Promise<void> {
  if (typeof document === 'undefined' || document.visibilityState === 'visible') return Promise.resolve();
  return new Promise((resolve) => {
    const onChange = () => {
      if (document.visibilityState !== 'visible') return;
      document.removeEventListener('visibilitychange', onChange);
      resolve();
    };
    document.addEventListener('visibilitychange', onChange);
  });
}

async function callGemini(
  apiKey: string,
  modelName: string,
  parts: GeminiPart[],
  expectJson = true,
  attempt = 0
): Promise<string> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    throw new Error('Bạn chưa nhập Gemini API Key. Vào mục Cài đặt để nhập key nhé.');
  }

  const targetModel = (modelName || FALLBACK_MODEL).replace(/^models\//, '').trim();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${targetModel}:generateContent?key=${encodeURIComponent(
    cleanKey
  )}`;

  const body: Record<string, unknown> = {
    contents: [{ role: 'user', parts }],
    // Không gửi temperature: các model Gemini mới đã ngừng hỗ trợ tham số này
    ...(expectJson ? { generationConfig: { responseMimeType: 'application/json' } } : {}),
  };

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    if (attempt < 4) {
      await waitUntilVisible();
      await sleep(3000);
      return callGemini(cleanKey, targetModel, parts, expectJson, attempt + 1);
    }
    throw new Error(
      'Không thể kết nối tới máy chủ Gemini (Failed to fetch). Vui lòng kiểm tra Wi-Fi/4G, VPN hoặc thử lại.'
    );
  }

  // Lỗi 503 đôi khi trả về trang HTML thay vì JSON
  let data: GeminiResponse = {};
  try {
    data = (await res.json()) as GeminiResponse;
  } catch {
    data = {};
    // Phản hồi bị đứt giữa chừng thì gọi lại
    if (res.ok && attempt < 4) {
      await waitUntilVisible();
      await sleep(3000);
      return callGemini(cleanKey, targetModel, parts, expectJson, attempt + 1);
    }
  }

  if (!res.ok || data.error) {
    const errMsg = data.error?.message || `Lỗi kết nối Gemini (${res.status})`;

    if (targetModel !== FALLBACK_MODEL && /no longer available|not found|deprecated/i.test(errMsg)) {
      console.warn(`Model "${targetModel}" không dùng được, chuyển sang ${FALLBACK_MODEL}: ${errMsg}`);
      return callGemini(cleanKey, FALLBACK_MODEL, parts, expectJson, 0);
    }

    if (
      attempt < 4 &&
      !/per\s*day/i.test(errMsg) && // hết lượt trong ngày thì thử lại vô ích
      (res.status === 503 || res.status === 429 || /high demand|overloaded|try again later/i.test(errMsg))
    ) {
      await sleep(8000 * (attempt + 1));
      return callGemini(cleanKey, targetModel, parts, expectJson, attempt + 1);
    }

    throw new Error(toVietnameseError(errMsg, res.status, targetModel));
  }

  const candidate = data.candidates?.[0];
  if (candidate?.finishReason === 'MAX_TOKENS') {
    throw new Error('Kết quả quá dài nên bị cắt giữa chừng. Hãy thử chia nhỏ kịch bản hoặc lịch quay.');
  }

  const text = (candidate?.content?.parts ?? [])
    .filter((p) => !p.thought)
    .map((p) => p.text ?? '')
    .join('');
  if (!text.trim()) {
    throw new Error('Gemini không trả về kết quả. Vui lòng thử lại.');
  }
  return text;
}

/** Gọi Gemini lấy JSON; nếu JSON hỏng thì gọi lại 1 lần */
async function callGeminiJson<T>(apiKey: string, modelName: string, parts: GeminiPart[]): Promise<T> {
  const first = await callGemini(apiKey, modelName, parts, true);
  try {
    return safeParseJson<T>(first);
  } catch {
    await sleep(4500);
    return safeParseJson<T>(await callGemini(apiKey, modelName, parts, true));
  }
}

export async function testGeminiConnection(apiKey: string, modelName: string): Promise<string> {
  const reply = await callGemini(
    apiKey,
    modelName,
    [{ text: 'Trả lời ngắn gọn bằng tiếng Việt: Kết nối thành công!' }],
    false
  );
  return reply.trim();
}

interface ParsedScriptOnlyAIResponse {
  title: string;
  episodeName: string;
  summary: string;
  overallSoundNotes: string[];
  scenes: Array<{
    sceneNumber: string;
    heading: string;
    locationType: 'NỘI' | 'NGOẠI' | 'NỘI/NGOẠI';
    timeOfDay: string;
    summary: string;
    characters: string[];
    estimatedMics: number;
    micNotes: string;
    soundWarnings: string[];
  }>;
}

interface TaggedSceneBlock {
  sceneNumber: string;
  heading: string;
  body: string;
}

/** Build the authoritative scene list from parser-inserted [PĐ n] tags.
 * AI may enrich a scene, but it must never decide how many scenes exist.
 */
function extractTaggedSceneBlocks(scriptText: string): TaggedSceneBlock[] {
  const tagRegex = new RegExp(String.raw`^[ \t]*\[\s*p[dđ]\s*(${SCENE_CODE})\s*\][ \t]*(.*)$`, 'gim');
  const matches = [...scriptText.matchAll(tagRegex)];
  return matches.map((match, index) => {
    const start = match.index ?? 0;
    const nextStart = index + 1 < matches.length ? (matches[index + 1].index ?? scriptText.length) : scriptText.length;
    const body = scriptText.slice(start, nextStart).trim();
    const sceneNumber = match[1].replace(/\s+/g, '');
    return {
      sceneNumber,
      heading: (match[2] || '').trim() || `Phân đoạn ${sceneNumber}`,
      body,
    };
  });
}

function inferLocationType(heading: string): Scene['locationType'] {
  const value = heading.normalize('NFC').toLocaleUpperCase('vi-VN');
  const hasInterior = /(^|[^A-ZÀ-Ỹ])NỘI([^A-ZÀ-Ỹ]|$)/u.test(value);
  const hasExterior = /(^|[^A-ZÀ-Ỹ])NGOẠI([^A-ZÀ-Ỹ]|$)/u.test(value);
  if (hasInterior && hasExterior) return 'NỘI/NGOẠI';
  return hasExterior ? 'NGOẠI' : 'NỘI';
}

function inferTimeOfDay(heading: string): string {
  const value = heading.normalize('NFC').toLocaleUpperCase('vi-VN');
  for (const token of ['RẠNG SÁNG', 'NGÀY MỚI', 'SÁNG SỚM', 'CHIỀU MUỘN', 'SÁNG', 'CHIỀU', 'TỐI', 'ĐÊM', 'NGÀY']) {
    if (value.includes(token)) return token;
  }
  return 'CHƯA RÕ';
}

/** Quy tắc riêng chỉ áp dụng cho dự án B503 */
function isB503Project(fileName: string, scriptText: string): boolean {
  return /b\s*503/i.test(`${fileName}\n${scriptText}`);
}

function buildScriptPrompt(
  scriptText: string,
  fileName: string,
  sceneNumbers: string[],
  highMicThreshold: number,
  isB503: boolean
): string {
  const b503Cast = isB503
    ? `\n- Tuyến nhân vật cố định của "Bí ẩn căn hộ B503": Chí Thành, Khánh Vy, Trung Dũng, Băng Tâm, Cẩm Linh, Bà Hoàn, Chú Hà, Ông Việt... Dùng đúng tên, không gán nhầm vai hay thoại.`
    : '';

  return `Bạn là một Đạo diễn Âm thanh Tiền kỳ (Production Sound Mixer) chuyên nghiệp cho phim truyền hình Việt Nam.
Đọc toàn bộ kịch bản dưới đây (dòng bối cảnh đã gắn sẵn mã [PĐ X]) và trả về JSON chính xác.

A. TỔNG QUAN
Tóm tắt kịch bản và các lưu ý âm thanh chung cho cả tập.

B. PHÂN ĐOẠN
- Danh sách chuẩn gồm ${sceneNumbers.length} phân đoạn: ${sceneNumbers.join(', ')}.
- Trả về đúng 1 scene cho mỗi mã, theo đúng thứ tự. TUYỆT ĐỐI không đếm lại, không gộp, không bỏ sót.
- sceneNumber chép đúng mã trong thẻ (VD: "4", "18.b", "tập4pd5.a"). Không ghi địa điểm, NỘI/NGOẠI, NGÀY/ĐÊM vào đây.
- Các đoạn (HỒI TƯỞNG), (CLIP-1), (CLIP-2), (CLIP PHÁT LẠI), CỤM CẢNH, (ĐIỆN THOẠI 2 CHIỀU), CUTTO và mục con a/b/c bên trong thuộc về phân đoạn chính chứa nó.
- heading: tiêu đề bối cảnh đầy đủ (bỏ phần "[PĐ X]").
- summary: 1-2 câu.

C. NHÂN VẬT VÀ MIC${b503Cast}
- characters: nhân vật có thoại, kể cả người nói nền.
- estimatedMics: người có thoại + người nói nền + người đứng trong khung hình theo kịch bản. Không tự thêm người kịch bản không nhắc.
- Đội có 8 mic không dây, mượn thêm được tối đa 12. Ngưỡng cảnh báo: ${highMicThreshold} mic.
- micNotes: bố trí mic cài và boom. Nếu đạt từ ${highMicThreshold} mic, nhất là trên 8 người nói: cảnh báo và đề xuất phương án ghép/chuyển mic theo lượt thoại, dùng boom. Trên 12: ghi rõ không đủ mic.

D. RỦI RO (soundWarnings: mỗi ý ngắn, kèm cách xử lý, chỉ ghi khi kịch bản có căn cứ)
- MƯA không có thoại trực tiếp: "Cảnh MƯA đơn thuần", chỉ cần bọc chống nước boom/thiết bị nếu thu tiếng môi trường.
- MƯA có thoại trực tiếp: nguy cơ ướt mic cài, tiếng mưa át thoại.
- Không mặc áo / trang phục hở: không có điểm cài mic.
- Đổ / tạt / té nước vào diễn viên: nguy cơ hỏng bộ phát.
- Ngoại cảnh ồn, đông quần chúng, nhạc nền lớn (karaoke, quán bar): thoại bị át.
- Va chạm mạnh (tát, đập vỡ chai bia): chỉnh limiter chống clipping, chú ý mic cài.
- Mọi hành động khác tác động vào mic đeo trên người.

E. ROOM TONE
Ghi ngắn vào micNotes hoặc soundWarnings việc thu room tone / wild track cần làm.

Trả về JSON theo schema:
{
  "title": "Tên phim",
  "episodeName": "Tập số mấy hoặc tên file",
  "summary": "Tóm tắt nội dung kịch bản",
  "overallSoundNotes": ["Lưu ý 1", "Lưu ý 2"],
  "scenes": [
    {
      "sceneNumber": "4",
      "heading": "Tiêu đề bối cảnh",
      "locationType": "NỘI | NGOẠI | NỘI/NGOẠI",
      "timeOfDay": "NGÀY",
      "summary": "Tóm tắt cảnh",
      "characters": ["Tên nhân vật"],
      "estimatedMics": 2,
      "micNotes": "Gợi ý mic",
      "soundWarnings": ["Cảnh báo"]
    }
  ]
}

NỘI DUNG KỊCH BẢN (${fileName}):
"""
${scriptText}
"""`;
}

function formatLearnedRules(rules: string[]): string {
  if (!rules.length) return '';
  return `QUY TẮC NGƯỜI DÙNG ĐÃ DẠY (ưu tiên cao hơn các mục ở trên):\n${rules.map((r) => `- ${r}`).join('\n')}\n\n`;
}

function buildOffPrompt(
  chunkText: string,
  fileName: string,
  chunkIndex: number,
  chunkCount: number,
  isB503: boolean,
  learnedRules: string[] = []
): string {
  const b503Rule = isB503
    ? `\nNGOẠI LỆ BẮT BUỘC (B503): loại câu thoại của ông Việt tại tòa soạn báo Sự Thật, trừ khi có ghi chú rõ là thu trực tiếp bị lỗi.\n`
    : '';

  return `Bạn là Đạo diễn Âm thanh Tiền kỳ (Production Sound Mixer) dày dạn kinh nghiệm hiện trường.
Đây là CỤM PHÂN ĐOẠN ${chunkIndex + 1}/${chunkCount} trích từ kịch bản "${fileName}".
Đọc THẬT KỸ từng dòng, từng dấu ngoặc đơn, từng đoạn mô tả hành động và màn hình để lọc các đoạn OFF cần thu bù.

A. LẤY ĐẦY ĐỦ 4 LOẠI
- "READING_TEXT": chữ viết tay, nhật ký, thư, note, lời đề tặng sách hiển thị trên hình (kể cả khi không ghi "OFF" hay "đọc"); tin nhắn qua lại (SMS/chat/inbox); TẤT CẢ bình luận (comment) quay cận trên điện thoại/iPad cần lồng VO.
- "PHONE_CALL": cuộc gọi 1 CHIỀU (chỉ quay 1 bối cảnh) và CÓ ghi thoại/nội dung đầu dây bên kia.
- "OFF_SCREEN": thoại OFF mà diễn viên KHÔNG xuất hiện mặt trong cảnh.
- "MONOLOGUE_VO": độc thoại nội tâm, suy nghĩ, voice-over.

B. TUYỆT ĐỐI BỎ QUA (không tạo item)
1. Tiếng động / phản ứng cơ thể tự nhiên (thở dài, khóc, cười, hét, ho, rên...), kể cả khi ghi "vang lên".
2. Tiếng phát qua loa máy tính/điện thoại, TV, radio, podcast, livestream, intro logo kênh, khi là phát lại từ phân đoạn khác hoặc chỉ làm bối cảnh.
3. Diễn viên nói từ ngoài hình rồi ngay sau đó bước vào cảnh (nói vọng ngoài cổng, ngoài cửa, gọi từ xa rồi xuất hiện), kể cả khi ghi "(OFF)".
4. Hồi tưởng / Flashback có quay hình trực tiếp.
5. Clip có quay hình trực tiếp (VD: clip-1, clip-2).
6. Điện thoại 2 chiều ghi rõ cả 2 bối cảnh (VD: "Nghĩa trang // Phòng Cẩm Linh").
7. Cuộc gọi KHÔNG ghi thoại đầu dây bên kia (VD: "Bên kia nói gì đó...").
${b503Rule}
LƯU Ý QUAN TRỌNG
- Diễn viên có mặt trong phân đoạn và nói trực tiếp thì đã được thu tại hiện trường: KHÔNG ghi vào OFF.
- Bình luận (comment/livestream) là giọng của người xem, cần người đọc: character ghi "Giọng đọc bình luận", KHÔNG ghi tên diễn viên đang livestream hay đang xem. Không chép thoại trực tiếp của diễn viên đó vào item bình luận.
- Khi kịch bản ghi nhân vật có mặt "mở bình luận đọc" (vd Cẩm Linh xem iPad): CHỈ tạo item cho giọng của những người bình luận. KHÔNG tạo item cho nhân vật đang đọc, kể cả chữ khác trên màn hình gắn với tên nhân vật đó.
- Giọng phát qua loa máy tính/điện thoại/TV của đoạn đã quay hoặc thu ở phân đoạn trước (vd PĐ 4 mở lại nội dung PĐ 3): KHÔNG tạo item, kể cả khi kịch bản ghi (OFF).

CHỮ ĐANG VIẾT / ĐANG GÕ
- Chữ hiện trên màn hình Word, máy tính, hoặc đang viết trên giấy/nhật ký: BẮT BUỘC lấy OFF giọng NGƯỜI VIẾT (READING_TEXT), kể cả khi người viết có mặt trong cảnh, vì họ không nói thành tiếng. Chép đủ mọi đoạn, nguyên văn.

TIN NHẮN VÀ ĐIỆN THOẠI
- Tin nhắn: mỗi tin 1 dòng riêng (xuống dòng bằng \\n), ghi rõ ai gửi cho ai, vd: Khánh Vy → mèo đen: "nội dung nguyên văn". character là người gửi.
- Nếu trong phân đoạn (thường ở "Ghi chú" cuối đoạn) có nói một nick hay số lạ là ai, ghi vào note, vd: "mèo đen là <tên thật>".
- Điện thoại 1 chiều: lời của người cầm máy đang có mặt trên set đã thu tại chỗ, KHÔNG tạo item. Chỉ tạo PHONE_CALL khi kịch bản ghi lời của đầu dây bên kia, và chỉ chép lời đầu dây bên kia.
- Đoạn bị bỏ qua thì không tạo item. Không bao giờ tạo item chỉ để ghi chú là "bỏ qua".

C. GOM NHÓM VÀ CHÉP NGUYÊN VĂN
- Gom các dòng cùng 1 nhóm (nhiều bình luận, chuỗi tin nhắn) trong cùng 1 [PĐ X] thành 1 item. Loại OFF khác nhau thì để item riêng, ứng dụng sẽ tự gộp khi hiển thị.
- lineOrDescription: chép NGUYÊN VĂN từng chữ, từng dòng, giữ nguyên dấu. Không tóm tắt, không lược bỏ, không sửa lỗi.
- sceneNumber: chỉ chép đúng mã trong thẻ [PĐ X].
- Không có đoạn OFF nào thì trả về "offTracks": [].

Trả về JSON theo schema:
{
  "offTracks": [
    {
      "sceneNumber": "3",
      "character": "Tên nhân vật",
      "type": "READING_TEXT",
      "lineOrDescription": "Chép nguyên văn",
      "note": "Ghi chú ngắn gọn loại OFF"
    }
  ]
}

${formatLearnedRules(learnedRules)}NỘI DUNG CỤM PHÂN ĐOẠN:
"""
${chunkText}
"""`;
}

interface ParsedOffTracksAIResponse {
  offTracks: Array<{
    sceneNumber: string;
    character: string;
    type: OffTrackType;
    lineOrDescription: string;
    note: string;
  }>;
}

const VALID_OFF_TYPES: OffTrackType[] = ['READING_TEXT', 'PHONE_CALL', 'OFF_SCREEN', 'MONOLOGUE_VO'];

// Cắt kịch bản thành từng cụm theo thẻ [PĐ X] (mặc định 4 phân đoạn/lượt)
function splitScriptIntoSceneChunks(scriptText: string, scenesPerChunk = 4): string[] {
  const blocks = extractTaggedSceneBlocks(scriptText).map((b) => b.body);
  if (blocks.length === 0) {
    // Dự phòng nếu file không có thẻ [PĐ X] rõ ràng
    const chunks: string[] = [];
    for (let i = 0; i < scriptText.length; i += 5000) {
      chunks.push(scriptText.slice(i, i + 5000));
    }
    return chunks;
  }

  const chunks: string[] = [];
  for (let i = 0; i < blocks.length; i += scenesPerChunk) {
    chunks.push(blocks.slice(i, i + scenesPerChunk).join('\n\n'));
  }
  return chunks;
}

const PLAYBACK_NOTE = /(qua|từ|trên) loa|loa (máy|điện thoại|tivi|tv)|phát lại/i;
const COMMENT_NOTE = /bình luận|comment/i;

const OFF_TYPE_LABELS: Record<OffTrackType, string> = {
  READING_TEXT: 'Đọc chữ/tin nhắn',
  PHONE_CALL: 'Điện thoại',
  OFF_SCREEN: 'Ngoài hình',
  MONOLOGUE_VO: 'Độc thoại',
  AMBIENCE_SFX: 'Tiếng nền',
};

/** Phân đoạn đã có bình luận thì bỏ chữ trên màn hình bị gán cho nhân vật đang xem */
function dropViewerScreenText(items: OffTrackItem[]): OffTrackItem[] {
  const isComment = (i: OffTrackItem) => i.character === 'Giọng đọc bình luận';
  const commentScenes = new Set(items.filter(isComment).map((i) => sceneKey(i.sceneNumber)));
  return items.filter(
    (i) =>
      isComment(i) ||
      i.type !== 'READING_TEXT' ||
      !commentScenes.has(sceneKey(i.sceneNumber)) ||
      !/màn hình|ipad/i.test(i.note) ||
      /tin nhắn|sms|chat|inbox|nhật ký|thư|viết|gõ|word/i.test(i.note)
  );
}

/** "Màn hình laptop – trang Word:" rồi tới dòng chữ được gõ */
const TYPED_HEADER = /^(?:\/\/\s*)?màn hình (?:laptop|lap top|máy tính)[^:]*word[^:]*:\s*(.*)$/i;

function findWriter(body: string): string {
  const match = body
    .normalize('NFC')
    .match(/(\p{Lu}\p{Ll}+(?: \p{Lu}\p{Ll}+)?) (?:tiếp tục viết|tiếp tục gõ|gõ|viết|mở balo|mở laptop)/u);
  return match ? match[1] : 'Người viết';
}

/** Code tự bắt chữ gõ trên màn hình, phòng khi AI bỏ sót */
function addTypedText(items: OffTrackItem[], scriptText: string, projectId: string): OffTrackItem[] {
  const squash = (v: string) => v.normalize('NFC').replace(/\s+/g, '').toLowerCase();
  const added: OffTrackItem[] = [];
  for (const block of extractTaggedSceneBlocks(scriptText)) {
    const lines = block.body.split('\n').map((l) => l.trim()).filter(Boolean);
    const typed: string[] = [];
    lines.forEach((line, i) => {
      const header = line.normalize('NFC').match(TYPED_HEADER);
      if (!header) return;
      const text = header[1] || lines[i + 1] || '';
      if (text && !text.startsWith('//')) typed.push(text);
    });
    const existing = squash(
      items
        .filter((o) => sceneKey(o.sceneNumber) === sceneKey(block.sceneNumber))
        .map((o) => o.lineOrDescription)
        .join('')
    );
    const missing = typed.filter((t) => !existing.includes(squash(t)));
    if (!missing.length) continue;
    added.push({
      id: `${projectId}_off_typed_${sceneKey(block.sceneNumber)}`,
      projectId,
      sceneNumber: block.sceneNumber,
      character: findWriter(block.body),
      type: 'READING_TEXT',
      lineOrDescription: missing.join('\n'),
      note: 'Chữ gõ trên màn hình - thu giọng người viết',
      status: 'pending',
      createdAt: Date.now(),
    });
  }
  return [...items, ...added];
}

/** Gộp mọi mục OFF của cùng 1 phân đoạn thành 1 thẻ */
function mergeOffTracksByScene(items: OffTrackItem[]): OffTrackItem[] {
  const groups = new Map<string, OffTrackItem[]>();
  for (const item of items) {
    const key = item.sceneNumber === '?' ? item.id : sceneKey(item.sceneNumber);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }

  const unique = (values: string[]) => [...new Set(values.filter(Boolean))];

  return [...groups.values()].map((group) => {
    if (group.length === 1) return group[0];
    const sameCharacter = unique(group.map((i) => i.character)).length === 1;
    const sameType = unique(group.map((i) => i.type)).length === 1;
    return {
      ...group[0],
      character: unique(group.map((i) => i.character)).join(', '),
      lineOrDescription: group
        .map((i) => {
          const label = [sameCharacter ? '' : i.character, sameType ? '' : `(${OFF_TYPE_LABELS[i.type]})`]
            .filter(Boolean)
            .join(' ');
          return label ? `▸ ${label}\n${i.lineOrDescription}` : i.lineOrDescription;
        })
        .join('\n\n'),
      note: unique(group.map((i) => i.note)).join('; '),
    };
  });
}

// LƯỢT 2: Quét từng cụm 4 phân đoạn để không sót và đủ ngữ cảnh
async function extractOffTracksWithGemini(
  apiKey: string,
  modelName: string,
  scriptText: string,
  fileName: string,
  projectId: string,
  learnedRules: string[],
  onProgress?: (message: string) => void
): Promise<OffTrackItem[]> {
  const chunks = splitScriptIntoSceneChunks(scriptText, 4);
  const isB503 = isB503Project(fileName, scriptText);
  const allOffTracks: OffTrackItem[] = [];
  const startedAt = Date.now();

  for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
    // Thời gian còn lại tính theo tốc độ thực tế của các cụm đã xong
    let remaining = '';
    if (cIdx > 0) {
      const seconds = Math.ceil((((Date.now() - startedAt) / cIdx) * (chunks.length - cIdx)) / 1000);
      remaining = seconds >= 60 ? ` - còn khoảng ${Math.ceil(seconds / 60)} phút` : ` - còn khoảng ${seconds} giây`;
    }
    onProgress?.(`Đang lọc OFF cụm ${cIdx + 1}/${chunks.length}${remaining}`);

    const offPrompt = buildOffPrompt(chunks[cIdx], fileName, cIdx, chunks.length, isB503, learnedRules);
    const parsedOff = await callGeminiJson<ParsedOffTracksAIResponse>(apiKey, modelName, [{ text: offPrompt }]);
    const items = Array.isArray(parsedOff.offTracks) ? parsedOff.offTracks : [];

    const mapped: OffTrackItem[] = items
      .filter((o) => o && o.type !== 'AMBIENCE_SFX')
      // Bỏ mục rác: AI ghi "bỏ qua", hoặc chỉ chép tiêu đề kiểu "[PĐ 1] (hồi tưởng)"
      .filter((o) => !/bỏ qua|không cần thu/i.test(o.note || ''))
      .filter((o) => !/^\s*\[\s*p[dđ][^\]]*\]\s*(\([^)]*\))?\s*$/i.test(o.lineOrDescription || ''))
      // Bỏ giọng phát lại qua loa (đã thu ở phân đoạn gốc)
      .filter((o) => !(o.type === 'OFF_SCREEN' && PLAYBACK_NOTE.test(o.note || '')))
      .map((o, idx) => ({
        id: `${projectId}_off_${cIdx}_${idx}_${Date.now()}`,
        projectId,
        sceneNumber: cleanSceneNumber(o.sceneNumber, '?'),
        character: COMMENT_NOTE.test(o.note || '') ? 'Giọng đọc bình luận' : o.character || 'Không rõ',
        type: VALID_OFF_TYPES.includes(o.type) ? o.type : 'OFF_SCREEN',
        lineOrDescription: o.lineOrDescription || '',
        note: o.note || '',
        status: 'pending' as const,
        createdAt: Date.now(),
      }));

    allOffTracks.push(...mapped);

    // Nghỉ 4.5 giây giữa các cụm để không bị giới hạn tốc độ
    if (cIdx < chunks.length - 1) {
      await sleep(4500);
    }
  }

  return mergeOffTracksByScene(addTypedText(dropViewerScreenText(allOffTracks), scriptText, projectId));
}

export async function analyzeScriptWithGemini(
  apiKey: string,
  modelName: string,
  scriptText: string,
  fileName: string,
  highMicThreshold: number,
  learnedRules: string[] = [],
  onProgress?: (message: string) => void
): Promise<{ project: ScriptProject; offTracks: OffTrackItem[] }> {
  const truncatedText = scriptText.slice(0, 350000);

  // Danh sách thẻ do bộ đọc DOCX tạo ra là nguồn đếm chuẩn
  const taggedBlocks = extractTaggedSceneBlocks(scriptText);
  if (taggedBlocks.length === 0) {
    throw new Error('Không tìm thấy thẻ phân đoạn [PĐ ...] trong văn bản đã đọc. Hãy kiểm tra định dạng tiêu đề cảnh trong file kịch bản; ứng dụng không tự đoán số phân đoạn.');
  }

  // LƯỢT 1: Cấu trúc và âm thanh từng phân đoạn
  const scriptPrompt = buildScriptPrompt(
    truncatedText,
    fileName,
    taggedBlocks.map((b) => b.sceneNumber),
    highMicThreshold,
    isB503Project(fileName, scriptText)
  );
  onProgress?.('Bước 1/2: đang phân tích cả tập (chưa tính được thời gian còn lại)');
  const parsed = await callGeminiJson<ParsedScriptOnlyAIResponse>(apiKey, modelName, [{ text: scriptPrompt }]);
  const projectId = `proj_${Date.now()}`;

  const aiScenesByNumber = new Map<string, ParsedScriptOnlyAIResponse['scenes'][number]>();
  for (const item of Array.isArray(parsed.scenes) ? parsed.scenes : []) {
    const key = sceneKey(cleanSceneNumber(item.sceneNumber, ''));
    if (key && !aiScenesByNumber.has(key)) aiScenesByNumber.set(key, item);
  }

  const scenes: Scene[] = taggedBlocks.map((block, idx) => {
    const ai = aiScenesByNumber.get(sceneKey(block.sceneNumber));
    const heading = (ai?.heading || block.heading).replace(/^\[\s*p[dđ]\s*[^\]]*\]\s*/i, '');
    const characters = Array.isArray(ai?.characters) ? ai.characters : [];
    const mics = Number(ai?.estimatedMics) || characters.length;
    return {
      id: `${projectId}_sc_${idx}`,
      sceneNumber: block.sceneNumber,
      heading,
      locationType: ai?.locationType || inferLocationType(block.heading),
      timeOfDay: ai?.timeOfDay || inferTimeOfDay(block.heading),
      summary: ai?.summary || 'AI chưa phân tích được nội dung phân đoạn này; cần kiểm tra thủ công.',
      characters,
      estimatedMics: mics,
      micNotes: ai?.micNotes || 'Chưa có dữ liệu mic đáng tin cậy — cần kiểm tra thoại và số diễn viên.',
      soundWarnings: Array.isArray(ai?.soundWarnings) ? ai.soundWarnings : [],
      hasHighMicCount: mics >= highMicThreshold,
      scriptText: block.body,
    };
  });

  const project: ScriptProject = {
    id: projectId,
    title: parsed.title || fileName.replace(/\.(docx?|txt)$/i, ''),
    episodeName: parsed.episodeName || 'Tập hiện tại',
    fileName,
    summary: parsed.summary || '',
    overallSoundNotes: Array.isArray(parsed.overallSoundNotes) ? parsed.overallSoundNotes : [],
    scenes,
    rawTextPreview: truncatedText.slice(0, 1500),
    createdAt: Date.now(),
  };

  // LƯỢT 2: chỉ lọc OFF
  const offTracks = await extractOffTracksWithGemini(apiKey, modelName, scriptText, fileName, projectId, learnedRules, onProgress);

  return { project, offTracks };
}

/** Sửa 1 ghi chú OFF theo lời người dùng */
export async function reviseOffTrackWithGemini(
  apiKey: string,
  modelName: string,
  item: OffTrackItem,
  sceneText: string,
  instruction: string,
  learnedRules: string[]
): Promise<OffRevision> {
  const current = {
    character: item.character,
    type: item.type,
    lineOrDescription: item.lineOrDescription,
    note: item.note,
  };
  const prompt = `Bạn là Đạo diễn Âm thanh Tiền kỳ. Hãy sửa 1 ghi chú thu OFF đúng theo yêu cầu của người dùng.

GHI CHÚ HIỆN TẠI:
${JSON.stringify(current)}

KỊCH BẢN PHÂN ĐOẠN ${item.sceneNumber}:
"""
${sceneText || '(không có)'}
"""

${formatLearnedRules(learnedRules)}YÊU CẦU SỬA: ${instruction}

- Chỉ sửa những gì người dùng yêu cầu, giữ nguyên phần còn lại.
- Lời thoại, tin nhắn, bình luận phải chép nguyên văn từ kịch bản, không tự bịa.
- remove = true nếu người dùng muốn bỏ hẳn ghi chú này.
- rule: 1 câu tiếng Việt, khái quát lỗi này thành quy tắc áp dụng cho các tập sau (không nhắc số phân đoạn). Nếu đây chỉ là lỗi riêng, không khái quát được, để "".

Trả về JSON:
{ "remove": false, "character": "", "type": "READING_TEXT | PHONE_CALL | OFF_SCREEN | MONOLOGUE_VO", "lineOrDescription": "", "note": "", "rule": "" }`;

  const result = await callGeminiJson<Partial<OffRevision>>(apiKey, modelName, [{ text: prompt }]);
  return {
    remove: result.remove === true,
    character: result.character || item.character,
    type: result.type && VALID_OFF_TYPES.includes(result.type) ? result.type : item.type,
    lineOrDescription: result.lineOrDescription || item.lineOrDescription,
    note: result.note ?? item.note,
    rule: result.rule || '',
  };
}

/** Sửa ghi chú OFF của nhiều phân đoạn trong 1 lượt gọi */
export async function reviseScenesWithGemini(
  apiKey: string,
  modelName: string,
  scenes: Scene[],
  items: OffTrackItem[],
  instruction: string,
  learnedRules: string[]
): Promise<{ changes: BulkChange[]; rule: string }> {
  const sceneBlocks = scenes
    .map((s) => {
      const current = items
        .filter((i) => sceneKey(i.sceneNumber) === sceneKey(s.sceneNumber))
        .map(({ id, character, type, lineOrDescription, note }) => ({ id, character, type, lineOrDescription, note }));
      return `=== PĐ ${s.sceneNumber} ===
KỊCH BẢN:
${s.scriptText || '(không có)'}
GHI CHÚ OFF HIỆN TẠI: ${JSON.stringify(current)}`;
    })
    .join('\n\n');

  const prompt = `Bạn là Đạo diễn Âm thanh Tiền kỳ. Sửa ghi chú thu OFF của các phân đoạn dưới đây theo yêu cầu của người dùng. Được đối chiếu giữa các phân đoạn.

${sceneBlocks}

${formatLearnedRules(learnedRules)}YÊU CẦU SỬA: ${instruction}

- Chỉ sửa những gì được yêu cầu.
- Mỗi ghi chú hiện có trả về 1 mục, giữ đúng id, action là "update", "delete" hoặc "keep".
- Nếu cần ghi chú mới cho phân đoạn chưa có: action "add", id "".
- Lời thoại, tin nhắn, bình luận chép nguyên văn từ kịch bản, không tự bịa.
- reason: lý do ngắn gọn.
- rule: 1 câu quy tắc chung cho các tập sau (không nhắc số phân đoạn), hoặc "".

Trả về JSON:
{ "changes": [ { "action": "update", "id": "", "sceneNumber": "", "character": "", "type": "READING_TEXT | PHONE_CALL | OFF_SCREEN | MONOLOGUE_VO", "lineOrDescription": "", "note": "", "reason": "" } ], "rule": "" }`;

  const result = await callGeminiJson<{ changes?: Array<Partial<BulkChange>>; rule?: string }>(apiKey, modelName, [
    { text: prompt },
  ]);

  const changes: BulkChange[] = [];
  for (const c of Array.isArray(result.changes) ? result.changes : []) {
    const old = items.find((i) => i.id === c.id);
    const scene = scenes.find((s) => sceneKey(s.sceneNumber) === sceneKey(cleanSceneNumber(c.sceneNumber, '')));
    const action = c.action === 'add' ? 'add' : c.action === 'update' || c.action === 'delete' ? c.action : 'keep';
    // Bỏ đề xuất trỏ tới ghi chú hoặc phân đoạn không tồn tại
    if (action === 'add' ? !scene || !c.lineOrDescription : !old) continue;
    changes.push({
      action,
      id: old && action !== 'add' ? old.id : '',
      sceneNumber: action === 'add' ? scene!.sceneNumber : old!.sceneNumber,
      character: c.character || old?.character || 'Không rõ',
      type: c.type && VALID_OFF_TYPES.includes(c.type) ? c.type : (old?.type ?? 'OFF_SCREEN'),
      lineOrDescription: c.lineOrDescription || old?.lineOrDescription || '',
      note: c.note ?? old?.note ?? '',
      reason: c.reason || '',
    });
  }
  return { changes, rule: result.rule || '' };
}

/** Trả lời câu hỏi bất kỳ về lịch quay đã nạp */
export async function askScheduleWithGemini(
  apiKey: string,
  _modelName: string,
  schedules: ScheduleDay[],
  question: string
): Promise<string> {
  // Tổng số được tính sẵn bằng code để AI không phải tự đếm
  const data = schedules.map((d) => ({
    ngay: d.dateLabel,
    tieuDe: d.dayTitle,
    soPhanDoan: d.entries.length,
    soDienVien: d.totalCastCount || new Set(d.entries.flatMap((e) => e.cast)).size,
    micToiDa: d.maxMicsNeeded,
    phanDoan: d.entries.map((e) => ({
      tap: e.episode || '?',
      pd: e.sceneNumber,
      gio: e.timeSlot,
      boiCanh: e.location,
      dienVien: e.cast,
      mic: e.estimatedMics,
      ghiChu: e.notes,
    })),
  }));

  const prompt = `Bạn là thư ký âm thanh tiền kỳ. Trả lời câu hỏi CHỈ dựa trên dữ liệu lịch quay dưới đây.
- Trả lời tiếng Việt, ngắn gọn, nêu rõ ngày, tập, phân đoạn. Không dùng ký hiệu markdown.
- Nếu nhiều ngày cùng thỏa, liệt kê đủ.
- Dữ liệu không có thì nói là lịch không ghi, không đoán.

LỊCH QUAY (JSON): ${JSON.stringify(data)}

CÂU HỎI: ${question}`;

  return (await callGemini(apiKey, SCHEDULE_MODEL, [{ text: prompt }], false)).trim();
}

interface ParsedScheduleAIResponse {
  days: Array<{
    dateLabel: string;
    dayTitle: string;
    totalCastCount: number;
    maxMicsNeeded: number;
    alertMessage: string;
    aiDailySummary: string;
    entries: Array<{
      sceneNumber: string;
      episode?: string;
      pages?: number | string;
      timeSlot: string;
      location: string;
      cast: string[];
      castCount: number;
      estimatedMics: number;
      notes: string;
    }>;
  }>;
}

function buildScriptContextForSchedule(scenes: Scene[]): string {
  if (!scenes.length) return 'Chưa có dữ liệu kịch bản.';
  const rule = 'CHỈ đối chiếu khi lịch đúng cùng phim, cùng tập và trùng diễn viên. Khác thì bỏ qua hoàn toàn kịch bản này.\n';
  return rule + scenes
    .map(
      (s) =>
        `PĐ ${s.sceneNumber} (${s.locationType} - ${s.timeOfDay}): ${s.summary} | Nhân vật: ${s.characters.join(
          ', '
        )} | Mic ước tính: ${s.estimatedMics} | Lưu ý: ${s.soundWarnings.join('; ')}`
    )
    .join('\n');
}

export async function analyzeScheduleImageWithGemini(
  apiKey: string,
  _modelName: string,
  imageBase64: string,
  mimeType: string,
  project: ScriptProject | null,
  highMicThreshold: number
): Promise<ScheduleDay[]> {
  const scriptContext = project ? buildScriptContextForSchedule(project.scenes) : '';

  const prompt = `Bạn là trợ lý âm thanh tiền kỳ phim truyền hình. Hãy đọc ẢNH LỊCH QUAY HÀNG NGÀY (Call Sheet) đính kèm và đối chiếu với tóm tắt kịch bản (nếu có).

Hãy trích xuất chính xác:
- Ngày quay (dateLabel), tiêu đề ngày (dayTitle).
- Danh sách từng phân đoạn quay trong ngày theo đúng thứ tự trên ảnh lịch:
  - sceneNumber: CHỈ ghi số phân đoạn (VD: "1", "4.a", "tập4pd5.a"). TUYỆT ĐỐI KHÔNG ghi tên địa điểm/bối cảnh vào trường này.
  - episode: Số tập (chỉ ghi số, không rõ thì "")
  - pages: số trang quay, lấy ở cột "Lượng" (hoặc "TR"), KHÔNG lấy cột số thứ tự trang "Trang"; không có thì 0
  - timeSlot: Khung giờ quay (nếu có)
  - location: Bối cảnh / địa điểm
  - cast: Danh sách diễn viên/nhân vật tham gia trong phân đoạn đó
  - castCount: Số lượng diễn viên
  - estimatedMics: Số mic cần dùng cho phân đoạn (ưu tiên đối chiếu kịch bản + số diễn viên trên lịch)
  - notes: Lưu ý âm thanh riêng cho phân đoạn (cảnh mưa, nước tạt, không áo, nhiều mic, đoạn off...)
- Tổng số diễn viên xuất hiện trong ngày (totalCastCount).
- Số mic tối đa cần chuẩn bị trong ngày (maxMicsNeeded).
- alertMessage: Cảnh báo nổi bật nếu ngày hôm đó có phân đoạn >= ${highMicThreshold} mic hoặc có cảnh mưa/nước nguy hiểm cho thiết bị.
- aiDailySummary: Tóm tắt ngắn gọn lịch quay hôm nay cho kỹ thuật viên âm thanh (2-4 câu).

KỊCH BẢN ĐỐI CHIẾU:
${scriptContext}

Trả về JSON theo schema:
{
  "days": [
    {
      "dateLabel": "21/12/2026",
      "dayTitle": "Ngày quay 01",
      "totalCastCount": 8,
      "maxMicsNeeded": 5,
      "alertMessage": "Cảnh báo: Phân đoạn cần nhiều mic hoặc có mưa/nước...",
      "aiDailySummary": "Tóm tắt ngày quay...",
      "entries": [
        { "sceneNumber": "1", "episode": "1", "pages": 0, "timeSlot": "", "location": "", "cast": [], "castCount": 0, "estimatedMics": 0, "notes": "" }
      ]
    }
  ]
}`;

  const parsed = await callGeminiJson<ParsedScheduleAIResponse>(apiKey, SCHEDULE_MODEL, [
    { text: prompt },
    { inlineData: { mimeType, data: imageBase64 } },
  ]);
  return mapScheduleDays(parsed, project?.id || 'general', 'image', highMicThreshold);
}

export async function analyzeExcelScheduleWithGemini(
  apiKey: string,
  _modelName: string,
  excelText: string,
  project: ScriptProject | null,
  highMicThreshold: number
): Promise<ScheduleDay[]> {
  const scriptContext = project ? buildScriptContextForSchedule(project.scenes) : '';

  const prompt = `Bạn là trợ lý âm thanh tiền kỳ phim truyền hình. Hãy đọc file LỊCH QUAY DÀI NGÀY (từ Excel) dưới đây, tách thành từng ngày quay riêng biệt và đối chiếu với kịch bản (nếu có).

NGÀY TRỐNG: ngày không có phân đoạn nào (chỉ có khung Sáng/Chiều/Tối, cột PĐ để trống) thì KHÔNG đưa vào "days". Không tự bịa phân đoạn.

Với MỖI NGÀY QUAY, hãy trích xuất:
- dateLabel, dayTitle
- totalCastCount (tổng số diễn viên trong ngày)
- maxMicsNeeded (số mic tối đa cần chuẩn bị cho phân đoạn đông nhất trong ngày)
- alertMessage (cảnh báo nếu ngày đó đông diễn viên, cần >= ${highMicThreshold} mic, hoặc có cảnh mưa/nước/không mặc áo)
- aiDailySummary (tóm tắt các phân đoạn quay trong ngày + lưu ý âm thanh chính)
- notes của entry: nếu lịch ghi hoặc kịch bản đối chiếu cho thấy cảnh MƯA, tạt/đổ nước, diễn viên không mặc áo thì ghi rõ đúng các chữ đó.
- Mỗi entry có "pages": số trang quay ở cột "Lượng" (hoặc "TR"), không lấy cột "Trang" nếu đã có "Lượng"; không có thì 0.
- Mỗi entry phải có "episode": số tập lấy đúng từ cột "Tập" của dòng đó (chỉ ghi số, vd "33"; không rõ thì ""). Một ô ghi nhiều phân đoạn (17+18) thì giữ nguyên.
- entries: từng phân đoạn (sceneNumber - CHỈ ghi số/mã phân đoạn, KHÔNG ghi địa điểm; timeSlot; location; cast; castCount; estimatedMics; notes)

KỊCH BẢN ĐỐI CHIẾU:
${scriptContext}

DỮ LIỆU EXCEL LỊCH QUAY:
"""
${excelText.slice(0, 200000)}
"""

Trả về JSON theo schema:
{
  "days": [
    {
      "dateLabel": "...",
      "dayTitle": "...",
      "totalCastCount": 0,
      "maxMicsNeeded": 0,
      "alertMessage": "...",
      "aiDailySummary": "...",
      "entries": [
        { "sceneNumber": "1", "episode": "1", "pages": 0, "timeSlot": "", "location": "", "cast": [], "castCount": 0, "estimatedMics": 0, "notes": "" }
      ]
    }
  ]
}`;

  const parsed = await callGeminiJson<ParsedScheduleAIResponse>(apiKey, SCHEDULE_MODEL, [{ text: prompt }]);
  // Loại ngày trống ngay trong code, không phụ thuộc vào AI
  return mapScheduleDays(parsed, project?.id || 'general', 'excel', highMicThreshold).filter(
    (day) => day.entries.length > 0
  );
}

function mapScheduleDays(
  parsed: ParsedScheduleAIResponse,
  projectId: string,
  sourceType: 'image' | 'excel',
  highMicThreshold: number
): ScheduleDay[] {
  return (parsed.days || []).map((d, idx) => {
    const entries = (d.entries || []).map((e, eIdx) => {
      const cast = Array.isArray(e.cast) ? e.cast : [];
      const castCount = Number(e.castCount) || cast.length;
      const estimatedMics = Number(e.estimatedMics) || Math.max(1, castCount);
      return {
        sceneNumber: cleanSceneNumber(e.sceneNumber, String(eIdx + 1)),
        episode: String(e.episode ?? '').replace(/\.0$/, ''),
        pages: Number(String(e.pages ?? '').replace(',', '.')) || 0,
        timeSlot: e.timeSlot || '',
        location: e.location || '',
        cast,
        castCount,
        estimatedMics,
        notes: e.notes || '',
      };
    });

    const computedMaxMics = entries.reduce((max, e) => Math.max(max, e.estimatedMics), 0);
    const maxMicsNeeded = Math.max(Number(d.maxMicsNeeded) || 0, computedMaxMics);

    return {
      id: `sched_${Date.now()}_${idx}`,
      projectId,
      dateLabel: d.dateLabel || `Ngày ${idx + 1}`,
      dayTitle: d.dayTitle || `Lịch quay ${idx + 1}`,
      totalCastCount: Number(d.totalCastCount) || 0,
      maxMicsNeeded,
      highMicAlert: maxMicsNeeded >= highMicThreshold,
      alertMessage: d.alertMessage || '',
      aiDailySummary: d.aiDailySummary || '',
      entries,
      sourceType,
      createdAt: Date.now(),
    };
  });
}
