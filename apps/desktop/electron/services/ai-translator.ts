import { parseTranslationsJson } from './ai-json-parser';
import {
  buildSystemPrompt,
  buildUserPromptWithShortIds,
  classifyEntryForLocalization,
  parseGameBriefJson,
} from './ai-prompt-builder';
import type {
  AnalyzeGameContextRequest,
  EntryLocalizationKind,
  GameLocalizationBrief,
  TranslateBatchRequest,
  TranslateEntryInput,
  TranslateGlossaryInput,
} from './ai-prompt-builder';
import { getEnvConfig } from './env';
import { getGoogleAccountStatus, getValidGoogleAccessToken } from './google-auth';
import { resolveVietnameseLanguageName } from '../../src/utils/language-names';

export {
  buildSystemPrompt,
  classifyEntryForLocalization,
  parseGameBriefJson,
  parseTranslationsJson,
};
export type {
  AnalyzeGameContextRequest,
  EntryLocalizationKind,
  GameLocalizationBrief,
  TranslateBatchRequest,
  TranslateEntryInput,
  TranslateGlossaryInput,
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

async function requestOpenAIJson(params: {
  model: string;
  systemPrompt: string;
  userPrompt: string;
  temperature: number;
  openaiApiKey?: string;
}): Promise<string> {
  const env = getEnvConfig();
  const apiKey = params.openaiApiKey?.trim() || env.openaiApiKey;
  if (!apiKey) {
    throw new Error('Chưa có OpenAI / ChatGPT API Key. Hãy nhập trong phần Cài đặt.');
  }

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    signal: AbortSignal.timeout(90_000),
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: params.model,
      temperature: params.temperature,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: params.systemPrompt },
        { role: 'user', content: params.userPrompt },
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
    throw new Error('ChatGPT API không trả về nội dung.');
  }
  return content;
}

async function callGeminiEndpoint(
  modelId: string,
  systemPrompt: string,
  userPrompt: string,
  temperature: number,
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
        parts: [{ text: systemPrompt }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: userPrompt }],
        },
      ],
      generationConfig: {
        temperature,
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

async function requestGeminiJson(params: {
  model: string;
  systemPrompt: string;
  userPrompt: string;
  temperature: number;
  geminiApiKey?: string;
}): Promise<{ rawText: string; usedModel: string }> {
  const env = getEnvConfig();
  const apiKey = params.geminiApiKey?.trim() || env.geminiApiKey;
  const googleAccount = apiKey ? null : await getGoogleAccountStatus();
  const oauthToken =
    !apiKey && googleAccount?.hasGeminiScope ? await getValidGoogleAccessToken() : null;

  if (!apiKey && !oauthToken) {
    throw new Error(
      'Chưa có Gemini API Key. Hãy lấy khóa miễn phí tại Google AI Studio và nhập vào phần Cài đặt.',
    );
  }

  let initialModel = params.model.replace(/^models\//, '');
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
      const res = await callGeminiEndpoint(
        candidate,
        params.systemPrompt,
        params.userPrompt,
        params.temperature,
        apiKey,
        oauthToken,
      );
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

  const payload = JSON.parse(succeededRes.text) as {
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
    throw new Error('Gemini API không trả về nội dung.');
  }

  return { rawText, usedModel };
}

/**
 * Phân tích trước bối cảnh, cốt truyện, tông cảm xúc, xưng hô và thuật ngữ đặc thù của game từ các dòng mẫu.
 */
export async function analyzeGameLocalizationContext(
  req: AnalyzeGameContextRequest,
): Promise<GameLocalizationBrief> {
  if (!req.model.trim() || req.sampleEntries.length === 0) {
    return {
      gameOverview: '',
      storyAndEmotion: '',
      pronounsAndVoice: '',
      uiAndTechnicalRules: '',
      coreTerms: [],
    };
  }

  const styleDetail = [req.styleSummary, req.customStyleNote].filter(Boolean).join(' | ');
  const systemPrompt = [
    `Bạn là Giám đốc Bản địa hóa (Localization Director) tiếng Việt cho game "${req.gameName}"${req.engine ? ` (${req.engine})` : ''}.`,
    `Ngôn ngữ nguồn: ${req.sourceLanguage} -> Đích: ${req.targetLanguage}. Phong cách mục tiêu: "${req.styleName}"${styleDetail ? ` (${styleDetail})` : ''}.`,
    'Hãy đọc kỹ tên game cùng các câu mẫu trích xuất từ game để xây dựng Hồ sơ Ngữ cảnh (Localization Bible) ngắn gọn, chính xác, phục vụ AI dịch hàng nghìn câu tiếp theo thật sát nghĩa, đúng cảm xúc và chuyên nghiệp.',
    'Trả về DUY NHẤT JSON hợp lệ theo schema:',
    '{',
    '  "gameOverview": "1-2 câu mô tả thể loại, thế giới, bối cảnh và tính chất cốt lõi của game",',
    '  "storyAndEmotion": "1-2 câu về mạch truyện, bầu không khí, cảm xúc chủ đạo cần truyền tải",',
    '  "pronounsAndVoice": "Quy ước xưng hô tiếng Việt theo vai vế nhân vật/người chơi/hệ thống và nhịp điệu thoại",',
    '  "uiAndTechnicalRules": "Hướng dẫn dịch gọn UI nút bấm và chuẩn thuật ngữ chuyên ngành/kỹ thuật phù hợp game này",',
    '  "coreTerms": [{"source": "tên riêng hoặc thuật ngữ gốc", "target": "cách dịch/giữ nguyên thống nhất", "note": "ngữ cảnh ngắn"}]',
    '}',
  ].join('\n');

  const userPrompt = JSON.stringify({
    gameName: req.gameName,
    engine: req.engine ?? '',
    samples: req.sampleEntries.slice(0, 70),
  });

  const rawText =
    req.provider === 'chatgpt'
      ? await requestOpenAIJson({
          model: req.model,
          systemPrompt,
          userPrompt,
          temperature: 0.2,
          openaiApiKey: req.openaiApiKey,
        })
      : (
          await requestGeminiJson({
            model: req.model,
            systemPrompt,
            userPrompt,
            temperature: 0.2,
            geminiApiKey: req.geminiApiKey,
          })
        ).rawText;

  return parseGameBriefJson(rawText);
}

async function runSingleProviderBatch(
  req: TranslateBatchRequest,
): Promise<{ results: TranslatedItemResult[]; usedModel: string }> {
  const systemPrompt = buildSystemPrompt(req);
  const { prompt, indexToRealId } = buildUserPromptWithShortIds(req.entries);

  if (req.provider === 'chatgpt') {
    const rawText = await requestOpenAIJson({
      model: req.model,
      systemPrompt,
      userPrompt: prompt,
      temperature: 0.3,
      openaiApiKey: req.openaiApiKey,
    });
    return {
      results: parseTranslationsJson(rawText, indexToRealId),
      usedModel: req.model,
    };
  }

  const res = await requestGeminiJson({
    model: req.model,
    systemPrompt,
    userPrompt: prompt,
    temperature: 0.3,
    geminiApiKey: req.geminiApiKey,
  });
  return {
    results: parseTranslationsJson(res.rawText, indexToRealId),
    usedModel: res.usedModel,
  };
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
      .map((entry) => {
        const rawTarget = (collected.get(entry.id) ?? '').trim();
        const viLangName = resolveVietnameseLanguageName(
          entry.source,
          entry.context,
          entry.file,
        );
        if (
          viLangName &&
          (!rawTarget || rawTarget.toLowerCase() === entry.source.trim().toLowerCase())
        ) {
          return { id: entry.id, target: viLangName };
        }
        return collected.has(entry.id)
          ? { id: entry.id, target: collected.get(entry.id) ?? '' }
          : null;
      })
      .filter((item): item is TranslatedItemResult => item !== null),
  };
}
