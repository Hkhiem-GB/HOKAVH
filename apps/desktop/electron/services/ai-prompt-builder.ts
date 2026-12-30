export type EntryLocalizationKind =
  | 'ui_short'
  | 'settings_tech'
  | 'tutorial_mechanic'
  | 'dialogue_narrative';

export type GameLocalizationBrief = {
  gameOverview: string;
  storyAndEmotion: string;
  pronounsAndVoice: string;
  uiAndTechnicalRules: string;
  coreTerms: Array<{ source: string; target: string; note?: string }>;
};

export type AnalyzeGameContextRequest = {
  provider: 'chatgpt' | 'gemini';
  model: string;
  sourceLanguage: string;
  targetLanguage: string;
  styleName: string;
  styleSummary?: string;
  customStyleNote?: string;
  gameName: string;
  engine?: string;
  sampleEntries: Array<{ file: string; context: string; source: string }>;
  openaiApiKey?: string;
  geminiApiKey?: string;
};

export type TranslateEntryInput = {
  id: string;
  source: string;
  context: string;
  file: string;
  draftTarget?: string;
  prevSource?: string;
  nextSource?: string;
};

export type TranslateGlossaryInput = {
  source: string;
  target: string;
  notes?: string;
};

export type TranslateBatchRequest = {
  provider: 'chatgpt' | 'gemini';
  model: string;
  sourceLanguage: string;
  targetLanguage: string;
  styleName: string;
  styleSummary?: string;
  customStyleNote?: string;
  gameName: string;
  localizationBrief?: GameLocalizationBrief;
  entries: TranslateEntryInput[];
  glossary: TranslateGlossaryInput[];
  openaiApiKey?: string;
  geminiApiKey?: string;
};

const SETTINGS_TECH_RE =
  /\b(fps|vsync|v-sync|dlss|fsr|tsr|xess|hdr|gamma|resolution|fullscreen|borderless|windowed|upscaling|frame\s*gen|generation|anti-aliasing|aliasing|ray\s*tracing|shadow|texture|foliage|shader|bloom|ambient\s*occlusion|motion\s*blur|depth\s*of\s*field|field\s*of\s*view|fov|sensitivity|deadzone|invert|vibration|haptic|keybind|key\s*binding|controller|gamepad|mouse|keyboard|volume|audio|master|music|sfx|voice|subtitles?|caption|colorblind|accessibility|crossplay|network|ping|latency|server|lobby|session|save|autosave|benchmark|preset|quality|refresh\s*rate|aspect\s*ratio|driver|gpu|directx|vulkan|crash|error|warning|connection|timeout)\b/i;

const TUTORIAL_MECHANIC_RE =
  /\b(press|hold|release|tap|double-tap|aim|dodge|sprint|interact|craft|equip|consume|upgrade|unlock|cooldown|stamina|mana|health|damage|quest|objective|mission|checkpoint|tutorial|tip|hint|tooltip|collect|inventory|backpack)\b/i;

const UI_CONTEXT_RE = /\b(button|btn|menu|tab|header|title|label|nav|hud|option|select)\b/i;
const TECH_CONTEXT_RE = /\b(setting|config|graphics|video|audio|sound|input|control|network|error|system)\b/i;
const TUTORIAL_CONTEXT_RE = /\b(tutorial|hint|tip|tooltip|quest|item|skill|ability|inventory|objective)\b/i;
const DIALOGUE_CONTEXT_RE = /\b(dialog|dialogue|subtitle|caption|story|npc|talk|voice|cutscene|narration)\b/i;

/**
 * Phân loại ngữ cảnh dòng văn bản để AI điều chỉnh độ súc tích, thuật ngữ chuyên ngành hoặc cảm xúc thoại.
 */
export function classifyEntryForLocalization(entry: {
  source: string;
  context: string;
  file: string;
}): EntryLocalizationKind {
  const src = entry.source.trim();
  const ctxAndFile = `${entry.context} ${entry.file}`;
  const words = src.split(/\s+/).filter(Boolean);

  if (DIALOGUE_CONTEXT_RE.test(ctxAndFile)) {
    return 'dialogue_narrative';
  }
  if (TECH_CONTEXT_RE.test(ctxAndFile) || SETTINGS_TECH_RE.test(src)) {
    return 'settings_tech';
  }
  if (TUTORIAL_CONTEXT_RE.test(ctxAndFile) || (TUTORIAL_MECHANIC_RE.test(src) && words.length >= 4)) {
    return 'tutorial_mechanic';
  }

  const hasSentenceTone = /["“”'’!?…]|\.\.\.|[.!?]\s+\S/.test(src);
  if (!hasSentenceTone && words.length <= 4 && src.length <= 32) {
    return 'ui_short';
  }
  if (UI_CONTEXT_RE.test(ctxAndFile) && words.length <= 6 && src.length <= 42) {
    return 'ui_short';
  }

  return 'dialogue_narrative';
}

function buildEffectiveGlossaryLines(
  userGlossary: TranslateGlossaryInput[],
  brief?: GameLocalizationBrief,
): string {
  const merged: TranslateGlossaryInput[] = [];
  const seen = new Set<string>();

  for (const g of userGlossary) {
    const key = g.source.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(g);
  }
  for (const c of brief?.coreTerms ?? []) {
    const key = c.source.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push({ source: c.source, target: c.target, notes: c.note });
  }

  if (merged.length === 0) {
    return '(Không có thuật ngữ cố định)';
  }
  return merged
    .slice(0, 80)
    .map((g) => `- "${g.source}" => "${g.target}"${g.notes ? ` (${g.notes})` : ''}`)
    .join('\n');
}

export function buildSystemPrompt(req: TranslateBatchRequest): string {
  const glossaryLines = buildEffectiveGlossaryLines(req.glossary, req.localizationBrief);
  const styleDetail = [req.styleSummary, req.customStyleNote].filter(Boolean).join(' | ');

  const briefSection = req.localizationBrief
    ? [
        '',
        `Hồ sơ Ngữ cảnh & Mạch truyện của game "${req.gameName}":`,
        req.localizationBrief.gameOverview
          ? `- Nội dung & Thể loại: ${req.localizationBrief.gameOverview}`
          : '',
        req.localizationBrief.storyAndEmotion
          ? `- Mạch truyện & Cảm xúc chủ đạo: ${req.localizationBrief.storyAndEmotion}`
          : '',
        req.localizationBrief.pronounsAndVoice
          ? `- Quy chuẩn Xưng hô & Giọng nhân vật: ${req.localizationBrief.pronounsAndVoice}`
          : '',
        req.localizationBrief.uiAndTechnicalRules
          ? `- Chuẩn UI & Thuật ngữ chuyên ngành: ${req.localizationBrief.uiAndTechnicalRules}`
          : '',
      ].filter(Boolean)
    : [];

  const hasDrafts = req.entries.some((e) => Boolean(e.draftTarget?.trim()));
  const draftRule = hasDrafts
    ? [
        '6. Tái sử dụng theo ngữ cảnh (khi mục có trường "draft"):',
        '   - "draft" là bản dịch sẵn có của cùng câu gốc từ ngữ cảnh khác. Hãy đối chiếu "draft" với "kind", "context" và "file" của mục này.',
        '   - Nếu "draft" đã đúng nghĩa, gọn gàng, đúng cảm xúc và hợp ngữ cảnh mới, giữ nguyên "draft" làm "target".',
        '   - Nếu "draft" dài dòng, lệch sắc thái hoặc sai loại từ (danh từ/động từ/xưng hô), hãy viết lại "target" cho thật chuẩn.',
      ]
    : [];

  return [
    `Bạn là đạo diễn bản địa hóa (Game Localization Director) tiếng Việt cho trò chơi "${req.gameName}".`,
    `Nhiệm vụ: Chuyển ngữ các chuỗi văn bản từ "${req.sourceLanguage}" sang "${req.targetLanguage}" sao cho ĐÚNG HỒN GAME, ĐÚNG CẢM XÚC, SÁT NGỮ CẢNH và TỰ NHIÊN NHƯ BẢN VIỆT HÓA CHUYÊN NGHIỆP.`,
    `Phong cách dịch chủ đạo: "${req.styleName}"${styleDetail ? ` — ${styleDetail}` : ''}.`,
    ...briefSection,
    '',
    'Nguyên tắc bản địa hóa BẮT BUỘC (tránh dịch máy word-by-word):',
    '1. Thoát ly trật tự câu ngoại ngữ — KHÔNG dịch kiểu "nghĩa đen từng chữ rồi ghép lại" gây dài dòng, sượng tai:',
    '   - Với khẩu ngữ/cảm thán: dịch theo ý đồ cảm xúc (vd: "You got this!" -> "Cố lên nào!", "No way!" -> "Không đời nào!", "Hold on!" -> "Khoan đã!").',
    '   - Với thơ, câu đố, lời thì thầm, thoại cảm xúc: giữ nhịp điệu, hình ảnh ẩn dụ, cảm xúc nhân vật và cách xưng hô nhất quán theo Hồ sơ trò chơi.',
    '   - Với nội dung chuyên môn, lore trang trọng, y khoa/kỹ thuật/cơ chế phức tạp: dùng từ vựng tiếng Việt chuẩn xác, chuyên nghiệp, gãy gọn.',
    '2. Phân tầng theo trường "kind" của từng mục:',
    '   - "ui_short": Nút bấm, menu, tiêu đề ngắn. PHẢI cực kỳ súc tích (ưu tiên 1–5 từ, độ dài tương đương "maxChars"), không viết thành câu dài làm vỡ khung giao diện.',
    '   - "settings_tech": Thiết lập đồ họa, âm thanh, điều khiển, mạng, lỗi hệ thống. Dùng chuẩn thuật ngữ game/công nghệ tiếng Việt chuyên nghiệp (vd: Đồng bộ dọc, Tạo khung hình, Nâng độ phân giải, Độ nhạy chuột, Vùng chết cần analog, Chơi chéo nền tảng, Tự động lưu). Giữ các tên công nghệ chuẩn quốc tế (DLSS, FSR, TSR, HDR, VSync, FPS) nếu quen thuộc với game thủ.',
    '   - "tutorial_mechanic": Hướng dẫn chơi, kỹ năng, vật phẩm, nhiệm vụ. Rõ ràng, mạch lạc, đúng động từ thao tác trong game.',
    '   - "dialogue_narrative": Thoại nhân vật & cốt truyện. Diễn đạt giàu cảm xúc, đúng tính cách, đúng mạch câu chuyện; nếu có "prev" / "next", CHỈ dùng để hiểu mạch hội thoại và xưng hô — TUYỆT ĐỐI KHÔNG gộp hay dịch "prev"/"next" vào "target".',
    '3. Giữ nguyên tuyệt đối các biến code, thẻ màu, ký tự xuống dòng như {player}, {0}, {min}, %s, %d, \\n, <color=...>, [b]...[/b].',
    '4. Xử lý Giao diện Chọn Ngôn ngữ (Language Selector / Settings):',
    '   - BẮT BUỘC dịch TẤT CẢ tên ngôn ngữ sang tiếng Việt tự nhiên, kể cả khi văn bản gốc viết bằng tiếng bản địa (vd: "English" -> "Tiếng Anh", "한국어" -> "Tiếng Hàn", "Polski" -> "Tiếng Ba Lan", "Українська" -> "Tiếng Ukraina", "日本語" -> "Tiếng Nhật", "简体中文" -> "Tiếng Trung (Giản thể)", "Français" -> "Tiếng Pháp", "Deutsch" -> "Tiếng Đức", "Español" -> "Tiếng Tây Ban Nha", "Русский" -> "Tiếng Nga").',
    '   - TUYỆT ĐỐI KHÔNG giữ nguyên tên ngôn ngữ bằng tiếng nước ngoài; riêng "English" dịch là "Tiếng Anh", không tự ý đổi thành "Tiếng Việt".',
    '5. Tuân thủ đúng Bảng thuật ngữ cố định (nếu xuất hiện):',
    glossaryLines,
    '7. BẮT BUỘC dịch đầy đủ 100% tất cả các mục theo đúng "id" được gửi lên. Chỉ trả về JSON hợp lệ: {"translations": [{"id": "...", "target": "..."}]}. Không thêm giải thích hay markdown.',
    ...draftRule,
  ].join('\n');
}

export function buildUserPromptWithShortIds(entries: TranslateEntryInput[]): {
  prompt: string;
  indexToRealId: Map<string, string>;
} {
  const indexToRealId = new Map<string, string>();
  const items = entries.map((e, idx) => {
    const shortId = String(idx);
    indexToRealId.set(shortId, e.id);
    const kind = classifyEntryForLocalization(e);
    const payload: Record<string, string | number> = {
      id: shortId,
      kind,
      file: e.file,
      context: e.context,
      source: e.source,
    };
    if (kind === 'ui_short') {
      payload.maxChars = Math.max(12, Math.round(e.source.length * 1.35));
    }
    if (e.prevSource?.trim()) {
      payload.prev = e.prevSource.trim().slice(0, 140);
    }
    if (e.nextSource?.trim()) {
      payload.next = e.nextSource.trim().slice(0, 140);
    }
    if (e.draftTarget?.trim()) {
      payload.draft = e.draftTarget.trim();
    }
    return payload;
  });
  return {
    prompt: JSON.stringify({ items }),
    indexToRealId,
  };
}

export function parseGameBriefJson(rawText: string): GameLocalizationBrief {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const parsed = JSON.parse(cleaned) as Partial<GameLocalizationBrief>;

  const coreTerms: GameLocalizationBrief['coreTerms'] = [];
  if (Array.isArray(parsed.coreTerms)) {
    for (const item of parsed.coreTerms) {
      if (!item || typeof item !== 'object') continue;
      const src = typeof item.source === 'string' ? item.source.trim() : '';
      const tgt = typeof item.target === 'string' ? item.target.trim() : '';
      if (!src || !tgt) continue;
      coreTerms.push({
        source: src,
        target: tgt,
        ...(typeof item.note === 'string' && item.note.trim() ? { note: item.note.trim() } : {}),
      });
    }
  }

  return {
    gameOverview: typeof parsed.gameOverview === 'string' ? parsed.gameOverview.trim() : '',
    storyAndEmotion: typeof parsed.storyAndEmotion === 'string' ? parsed.storyAndEmotion.trim() : '',
    pronounsAndVoice: typeof parsed.pronounsAndVoice === 'string' ? parsed.pronounsAndVoice.trim() : '',
    uiAndTechnicalRules:
      typeof parsed.uiAndTechnicalRules === 'string' ? parsed.uiAndTechnicalRules.trim() : '',
    coreTerms: coreTerms.slice(0, 25),
  };
}
