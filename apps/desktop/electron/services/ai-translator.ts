import { parseTranslationsJson } from './ai-json-parser';
import { getEnvConfig } from './env';
import { getGoogleAccountStatus, getValidGoogleAccessToken } from './google-auth';

export { parseTranslationsJson };

export type TranslateEntryInput = {
  id: string;
  source: string;
  context: string;
  file: string;
  draftTarget?: string;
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

  const hasDrafts = req.entries.some((e) => Boolean(e.draftTarget?.trim()));
  const draftRule = hasDrafts
    ? [
        '5. Tái sử dụng theo ngữ cảnh (khi mục có trường "draft"):',
        '   - "draft" là bản dịch sẵn có của cùng câu gốc từ ngữ cảnh khác. Hãy đối chiếu "draft" với "context" và "file" của mục này.',
        '   - Nếu "draft" đã đúng nghĩa, tự nhiên và hợp ngữ cảnh mới, HÃY GIỮ NGUYÊN "draft" làm "target".',
        '   - Nếu "draft" chưa hợp ngữ cảnh mới (ví dụ khác loại từ danh từ/động từ, khác đối tượng/xưng hô hoặc sắc thái), hãy chỉnh sửa lại "target" cho thật hợp lý.',
      ]
    : [];

  return [
    `Bạn là chuyên gia bản địa hóa (Việt hóa) game "${req.gameName}".`,
    `Nhiệm vụ: Dịch các chuỗi văn bản từ "${req.sourceLanguage}" sang "${req.targetLanguage}".`,
    `Phong cách dịch bắt buộc: "${req.styleName}"${styleDetail ? ` — ${styleDetail}` : ''}.`,
    '',
    'Quy tắc bắt buộc:',
    '1. Giữ nguyên tuyệt đối các biến code, thẻ màu, ký tự xuống dòng như {player}, {0}, %s, %d, \\n, <color=...>, [b]...[/b].',
    '2. Xử lý Giao diện Chọn Ngôn ngữ (Language Selector):',
    '   - LUÔN giữ nguyên ý nghĩa của Tiếng Anh ("English" dịch là "Tiếng Anh" hoặc giữ nguyên "English" nếu đó là nhãn tên ngôn ngữ), TUYỆT ĐỐI KHÔNG đổi mục chọn Tiếng Anh thành "Tiếng Việt". Việc thêm nút "Tiếng Việt" mới hoặc thay thế ngôn ngữ cuối cùng thành "Tiếng Việt" sẽ do bộ đóng gói xử lý theo khả năng của từng game engine.',
    '   - Giữ nguyên hoặc dịch bình thường các tên ngôn ngữ khác (French, Spanish, Japanese...).',
    '3. Tuân thủ đúng Bảng thuật ngữ sau (nếu xuất hiện trong câu):',
    glossaryLines,
    '4. BẮT BUỘC dịch đầy đủ 100% tất cả các mục theo đúng "id" được gửi lên (kể cả từ đơn ngắn). Chỉ trả về JSON hợp lệ theo đúng cấu trúc: {"translations": [{"id": "...", "target": "..."}]}. Không thêm giải thích hay markdown.',
    ...draftRule,
  ].join('\n');
}

function buildUserPromptWithShortIds(entries: TranslateEntryInput[]): {
  prompt: string;
  indexToRealId: Map<string, string>;
} {
  const indexToRealId = new Map<string, string>();
  const items = entries.map((e, idx) => {
    const shortId = String(idx);
    indexToRealId.set(shortId, e.id);
    const payload: Record<string, string> = {
      id: shortId,
      file: e.file,
      context: e.context,
      source: e.source,
    };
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

async function translateWithOpenAI(req: TranslateBatchRequest): Promise<TranslatedItemResult[]> {
  const env = getEnvConfig();
  const apiKey = req.openaiApiKey?.trim() || env.openaiApiKey;
  if (!apiKey) {
    throw new Error('Chưa có OpenAI / ChatGPT API Key. Hãy nhập trong phần Cài đặt.');
  }

  const { prompt, indexToRealId } = buildUserPromptWithShortIds(req.entries);

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: req.model,
      temperature: 0.25,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: buildSystemPrompt(req) },
        { role: 'user', content: prompt },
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

  return parseTranslationsJson(content, indexToRealId);
}

async function callGeminiEndpoint(
  modelId: string,
  req: TranslateBatchRequest,
  userPrompt: string,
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

  const isLegacyGemini1 = /^gemini-1\./i.test(safeModelId);
  const maxOutputTokens = isLegacyGemini1 ? 8192 : 32768;

  const response = await fetch(endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(90_000),
    headers,
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: buildSystemPrompt(req) }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: userPrompt }],
        },
      ],
      generationConfig: {
        temperature: 0.25,
        maxOutputTokens,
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

  const { prompt, indexToRealId } = buildUserPromptWithShortIds(req.entries);

  for (const candidate of candidateOrder) {
    usedModel = candidate;
    try {
      const res = await callGeminiEndpoint(candidate, req, prompt, apiKey, oauthToken);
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
      finishReason?: string;
      content?: {
        parts?: Array<{ text?: string; thought?: boolean }>;
      };
    }>;
  };

  const parts = payload.candidates?.[0]?.content?.parts ?? [];
  const answerParts = parts.filter((part) => !part.thought && typeof part.text === 'string');
  const rawText = (answerParts.length > 0 ? answerParts : parts)
    .map((part) => part.text ?? '')
    .join('')
    .trim();

  if (!rawText) {
    throw new Error('Gemini API không trả về nội dung dịch.');
  }

  return {
    results: parseTranslationsJson(rawText, indexToRealId),
    usedModel,
  };
}

async function runSingleProviderBatch(
  req: TranslateBatchRequest,
): Promise<{ results: TranslatedItemResult[]; usedModel: string }> {
  if (req.provider === 'chatgpt') {
    const results = await translateWithOpenAI(req);
    return { results, usedModel: req.model };
  }
  return translateWithGemini(req);
}

async function runBatchWithSplitRecovery(
  req: TranslateBatchRequest,
): Promise<{ results: TranslatedItemResult[]; usedModel: string }> {
  try {
    return await runSingleProviderBatch(req);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isRecoverableSplitError =
      /json|syntax|unterminated|unexpected|max_tokens|timeout|abort|cắt/i.test(msg);
    if (!isRecoverableSplitError || req.entries.length <= 1) {
      throw err;
    }

    const mid = Math.ceil(req.entries.length / 2);
    const first = await runBatchWithSplitRecovery({
      ...req,
      entries: req.entries.slice(0, mid),
    });
    const second = await runBatchWithSplitRecovery({
      ...req,
      model: first.usedModel,
      entries: req.entries.slice(mid),
    });
    return {
      usedModel: second.usedModel || first.usedModel,
      results: [...first.results, ...second.results],
    };
  }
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

  const collected = new Map<string, string>();
  const primary = await runBatchWithSplitRecovery(req);
  let activeModel = primary.usedModel;
  for (const item of primary.results) {
    if (item.target.trim().length > 0) {
      collected.set(item.id, item.target);
    }
  }

  // Tự động bù các câu bị AI bỏ sót trong lô bằng cách tách nhỏ (tối đa 2 lượt bù)
  for (const subBatchLimit of [6, 1]) {
    const missing = req.entries.filter((entry) => !collected.has(entry.id));
    if (missing.length === 0) break;

    for (let i = 0; i < missing.length; i += subBatchLimit) {
      const subSlice = missing.slice(i, i + subBatchLimit);
      try {
        const recovery = await runSingleProviderBatch({
          ...req,
          model: activeModel,
          entries: subSlice,
        });
        activeModel = recovery.usedModel;
        for (const item of recovery.results) {
          if (item.target.trim().length > 0) {
            collected.set(item.id, item.target);
          }
        }
      } catch {
        // Bỏ qua lỗi tạm thời của từng mảnh nhỏ để tránh làm mất các câu đã dịch
      }
    }
  }

  return {
    provider: req.provider,
    model: activeModel,
    results: req.entries
      .filter((entry) => collected.has(entry.id))
      .map((entry) => ({
        id: entry.id,
        target: collected.get(entry.id) ?? '',
      })),
  };
}
