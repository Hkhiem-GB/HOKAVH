import { getEnvConfig } from './env';
import { getGoogleAccountStatus, getValidGoogleAccessToken } from './google-auth';

export type TranslateEntryInput = {
  id: string;
  source: string;
  context: string;
  file: string;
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
  entries: TranslateEntryInput[];
  glossary: TranslateGlossaryInput[];
  openaiApiKey?: string;
  geminiApiKey?: string;
};

export type TranslatedItemResult = {
  id: string;
  target: string;
};

export type TranslateBatchResponse = {
  provider: 'chatgpt' | 'gemini';
  model: string;
  results: TranslatedItemResult[];
};

function buildSystemPrompt(req: TranslateBatchRequest): string {
  const glossaryLines =
    req.glossary.length > 0
      ? req.glossary
          .slice(0, 60)
          .map((g) => `- "${g.source}" => "${g.target}"${g.notes ? ` (${g.notes})` : ''}`)
          .join('\n')
      : '(Không có thuật ngữ cố định)';

  const styleDetail = [req.styleSummary, req.customStyleNote].filter(Boolean).join(' | ');

  return [
    `Bạn là chuyên gia bản địa hóa (Việt hóa) game "${req.gameName}".`,
    `Nhiệm vụ: Dịch các chuỗi văn bản từ "${req.sourceLanguage}" sang "${req.targetLanguage}".`,
    `Phong cách dịch bắt buộc: "${req.styleName}"${styleDetail ? ` — ${styleDetail}` : ''}.`,
    '',
    'Quy tắc bắt buộc:',
    '1. Giữ nguyên tuyệt đối các biến code, thẻ màu, ký tự xuống dòng như {player}, {0}, %s, %d, \\n, <color=...>, [b]...[/b].',
    '2. Xử lý Giao diện Chọn Ngôn ngữ (Language Selector trong Cài đặt hoặc màn hình vào game):',
    '   - Nếu chuỗi có nhãn [CHỌN NGÔN NGỮ] hoặc ngữ cảnh là mục tên ngôn ngữ gốc dùng để chọn tiếng trong game (ví dụ source là "English" trong danh sách chọn ngôn ngữ khởi động, c2array Languages, languages[...].fallbackDisplayName, Preference("language")), HÃY ĐỔI THÀNH "Tiếng Việt" (KHÔNG dịch máy móc thành "Tiếng Anh") để người chơi vào game bấm chọn được bản Việt hóa.',
    '   - Nếu ngữ cảnh ghi rõ "SpriteFont hạn chế dấu", hãy ghi nhãn không dấu rõ ràng là "Tieng Viet" để không bị mất chữ cái trên ảnh font.',
    '   - Giữ nguyên hoặc dịch bình thường các ngôn ngữ khác (French, Spanish, Japanese...), không đổi chúng thành Tiếng Việt.',
    '3. Tuân thủ đúng Bảng thuật ngữ sau (nếu xuất hiện trong câu):',
    glossaryLines,
    '4. Chỉ trả về JSON hợp lệ theo đúng cấu trúc: {"translations": [{"id": "...", "target": "..."}]}. Không thêm giải thích hay markdown.',
  ].join('\n');
}

function buildUserPrompt(entries: TranslateEntryInput[]): string {
  return JSON.stringify({
    items: entries.map((e) => ({
      id: e.id,
      file: e.file,
      context: e.context,
      source: e.source,
    })),
  });
}

function parseTranslationsJson(rawText: string, expectedIds: string[]): TranslatedItemResult[] {
  const cleaned = rawText
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim();

  const parsed = JSON.parse(cleaned) as {
    translations?: Array<{ id?: string; target?: string }>;
  };

  if (!Array.isArray(parsed.translations)) {
    throw new Error('Phản hồi từ AI không đúng định dạng JSON mong đợi.');
  }

  const map = new Map<string, string>();
  for (const item of parsed.translations) {
    if (typeof item.id === 'string' && typeof item.target === 'string') {
      map.set(item.id, item.target);
    }
  }

  return expectedIds
    .filter((id) => map.has(id))
    .map((id) => ({
      id,
      target: map.get(id) ?? '',
    }));
}

async function translateWithOpenAI(req: TranslateBatchRequest): Promise<TranslatedItemResult[]> {
  const env = getEnvConfig();
  const apiKey = req.openaiApiKey?.trim() || env.openaiApiKey;
  if (!apiKey) {
    throw new Error('Chưa có OpenAI / ChatGPT API Key. Hãy nhập trong phần Cài đặt.');
  }

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: req.model,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: buildSystemPrompt(req) },
        { role: 'user', content: buildUserPrompt(req.entries) },
      ],
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`ChatGPT API lỗi (${response.status}): ${errText.slice(0, 220)}`);
  }

  const payload = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };

  const content = payload.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error('ChatGPT API không trả về nội dung dịch.');
  }

  return parseTranslationsJson(
    content,
    req.entries.map((entry) => entry.id),
  );
}

async function callGeminiEndpoint(
  modelId: string,
  req: TranslateBatchRequest,
  apiKey: string,
  oauthToken: string | null,
): Promise<{ ok: boolean; status: number; text: string }> {
  const safeModelId = modelId.replace(/^models\//, '');
  const endpoint = apiKey
    ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(safeModelId)}:generateContent?key=${encodeURIComponent(apiKey)}`
    : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(safeModelId)}:generateContent`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (!apiKey && oauthToken) {
    headers.Authorization = `Bearer ${oauthToken}`;
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(45_000),
    headers,
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: buildSystemPrompt(req) }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: buildUserPrompt(req.entries) }],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
      },
    }),
  });

  return {
    ok: response.ok,
    status: response.status,
    text: await response.text(),
  };
}

const DEPRECATED_OR_NON_TEXT_GEMINI = new Set([
  'gemini-4-argon',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-2.5-flash-lite',
]);

const GEMINI_FALLBACK_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-3.1-flash-lite',
];

async function translateWithGemini(
  req: TranslateBatchRequest,
): Promise<{ results: TranslatedItemResult[]; usedModel: string }> {
  const env = getEnvConfig();
  const apiKey = req.geminiApiKey?.trim() || env.geminiApiKey;
  const googleAccount = apiKey ? null : await getGoogleAccountStatus();
  const oauthToken =
    !apiKey && googleAccount?.hasGeminiScope ? await getValidGoogleAccessToken() : null;

  if (!apiKey && !oauthToken) {
    throw new Error(
      'Chưa có Gemini API Key. Hãy lấy khóa miễn phí tại Google AI Studio và nhập vào phần Cài đặt.',
    );
  }

  let initialModel = req.model.replace(/^models\//, '');
  if (
    DEPRECATED_OR_NON_TEXT_GEMINI.has(initialModel.toLowerCase()) ||
    /(tts|image|nano-banana|lyria|omni|transcribe|robotics|computer-use|deep-research|antigravity)/i.test(
      initialModel,
    )
  ) {
    initialModel = GEMINI_FALLBACK_MODELS[0];
  }

  const candidateOrder = Array.from(new Set([initialModel, ...GEMINI_FALLBACK_MODELS]));
  let usedModel = initialModel;
  let lastError = 'Gemini API không phản hồi.';
  let succeededRes: { ok: boolean; status: number; text: string } | null = null;

  for (const candidate of candidateOrder) {
    usedModel = candidate;
    try {
      const res = await callGeminiEndpoint(candidate, req, apiKey, oauthToken);
      if (res.ok) {
        succeededRes = res;
        break;
      }
      lastError = `Gemini API lỗi (${res.status}): ${res.text.slice(0, 220)}`;
      if (res.status !== 404 && res.status !== 400 && res.status !== 503 && res.status !== 429) {
        break;
      }
      if (res.status === 429 || res.status === 503) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  if (!succeededRes) {
    throw new Error(lastError);
  }
  const res = succeededRes;

  const payload = JSON.parse(res.text) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{ text?: string }>;
      };
    }>;
  };

  const rawText = payload.candidates?.[0]?.content?.parts
    ?.map((part) => part.text ?? '')
    .join('')
    .trim();

  if (!rawText) {
    throw new Error('Gemini API không trả về nội dung dịch.');
  }

  return {
    results: parseTranslationsJson(
      rawText,
      req.entries.map((entry) => entry.id),
    ),
    usedModel,
  };
}

export async function translateEntriesWithAI(
  req: TranslateBatchRequest,
): Promise<TranslateBatchResponse> {
  if (req.entries.length === 0) {
    return {
      provider: req.provider,
      model: req.model,
      results: [],
    };
  }

  if (!req.model.trim()) {
    throw new Error('Chưa chọn model AI cho dự án này.');
  }

  if (req.provider === 'chatgpt') {
    const results = await translateWithOpenAI(req);
    return {
      provider: req.provider,
      model: req.model,
      results,
    };
  }

  const { results, usedModel } = await translateWithGemini(req);
  return {
    provider: req.provider,
    model: usedModel,
    results,
  };
}
