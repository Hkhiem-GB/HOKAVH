import { getEnvConfig } from './env';
import { getGoogleAccountStatus, getValidGoogleAccessToken } from './google-auth';

export type AIModelInfo = {
  id: string;
  displayName: string;
  description?: string;
};

export type AIProviderDiscovery = {
  provider: 'chatgpt' | 'gemini';
  configured: boolean;
  source: 'api-key' | 'google-oauth' | 'none';
  accountLabel: string;
  tierLabel: string;
  models: AIModelInfo[];
  error: string | null;
};

export type AllAIModelsDiscovery = {
  chatgpt: AIProviderDiscovery;
  gemini: AIProviderDiscovery;
};

function isOpenAIChatModel(id: string): boolean {
  const lower = id.toLowerCase();
  const isFamily =
    lower.startsWith('gpt-') ||
    lower.startsWith('o1') ||
    lower.startsWith('o3') ||
    lower.startsWith('o4') ||
    lower.startsWith('chatgpt-');
  if (!isFamily) return false;

  const excluded = [
    'audio',
    'realtime',
    'transcribe',
    'tts',
    'image',
    'search',
    'instruct',
    'embedding',
  ];
  return !excluded.some((token) => lower.includes(token));
}

function inferOpenAITier(modelIds: string[]): string {
  const hasFlagship = modelIds.some(
    (id) =>
      id.startsWith('gpt-4.1') ||
      id.startsWith('gpt-4o') ||
      id.startsWith('o3') ||
      id.startsWith('o4') ||
      id.startsWith('gpt-5'),
  );
  if (hasFlagship) {
    return 'Tài khoản API đầy đủ (hỗ trợ các dòng GPT-4o / GPT-4.1 / Reasoning)';
  }
  if (modelIds.length > 0) {
    return 'Tài khoản API cơ bản';
  }
  return 'Chưa xác định';
}

function isUsableGeminiTextModel(id: string): boolean {
  const lower = id.toLowerCase();
  if (!lower.startsWith('gemini-') && !lower.startsWith('gemma-')) return false;

  const excluded = [
    'tts',
    'image',
    'nano-banana',
    'lyria',
    'omni',
    'transcribe',
    'robotics',
    'computer-use',
    'deep-research',
    'antigravity',
    'customtools',
    'embedding',
  ];
  if (excluded.some((token) => lower.includes(token))) return false;

  const deprecated = new Set([
    'gemini-2.5-pro',
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-4-argon',
  ]);
  return !deprecated.has(lower);
}

function getGeminiModelPriority(id: string): number {
  const order = [
    'gemini-3.5-flash-lite',
    'gemini-flash-lite-latest',
    'gemini-3.1-flash-lite',
    'gemini-3.5-flash',
    'gemini-3.6-flash',
    'gemini-3-flash-preview',
    'gemini-3.1-flash-lite-preview',
    'gemini-flash-latest',
  ];
  const idx = order.indexOf(id);
  return idx >= 0 ? idx : 100;
}

export async function fetchOpenAIModels(apiKeyOverride?: string): Promise<AIProviderDiscovery> {
  const env = getEnvConfig();
  const apiKey = apiKeyOverride?.trim() || env.openaiApiKey;

  if (!apiKey) {
    return {
      provider: 'chatgpt',
      configured: false,
      source: 'none',
      accountLabel: 'Chưa kết nối API Key ChatGPT',
      tierLabel: 'Cần nhập OpenAI API Key ở Cài đặt hoặc trong .env',
      models: [],
      error: null,
    };
  }

  try {
    const response = await fetch('https://api.openai.com/v1/models', {
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
    });

    if (!response.ok) {
      const errorText = await response.text();
      return {
        provider: 'chatgpt',
        configured: true,
        source: 'api-key',
        accountLabel: 'API Key OpenAI không hợp lệ hoặc hết quyền',
        tierLabel: 'Lỗi xác thực',
        models: [],
        error: `OpenAI trả về lỗi ${response.status}: ${errorText.slice(0, 180)}`,
      };
    }

    const payload = (await response.json()) as {
      data?: Array<{ id: string; owned_by?: string }>;
    };

    const rawModels = (payload.data ?? [])
      .map((item) => item.id)
      .filter(isOpenAIChatModel)
      .sort((a, b) => a.localeCompare(b));

    const uniqueIds = Array.from(new Set(rawModels));

    return {
      provider: 'chatgpt',
      configured: true,
      source: 'api-key',
      accountLabel: env.openaiApiKey && !apiKeyOverride?.trim() ? 'Kết nối qua .env' : 'Kết nối qua API Key',
      tierLabel: inferOpenAITier(uniqueIds),
      models: uniqueIds.map((id) => ({
        id,
        displayName: id,
      })),
      error: null,
    };
  } catch (error) {
    return {
      provider: 'chatgpt',
      configured: true,
      source: 'api-key',
      accountLabel: 'Không kết nối được tới OpenAI',
      tierLabel: 'Lỗi mạng',
      models: [],
      error: error instanceof Error ? error.message : 'Lỗi kết nối OpenAI.',
    };
  }
}

export async function fetchGeminiModels(apiKeyOverride?: string): Promise<AIProviderDiscovery> {
  const env = getEnvConfig();
  const apiKey = apiKeyOverride?.trim() || env.geminiApiKey;
  const googleAccount = await getGoogleAccountStatus();
  const oauthToken = apiKey ? null : await getValidGoogleAccessToken();

  if (!apiKey && !oauthToken) {
    return {
      provider: 'gemini',
      configured: false,
      source: 'none',
      accountLabel: googleAccount.signedIn
        ? `${googleAccount.email} (chưa có Gemini API Key / quyền API)`
        : 'Chưa đăng nhập Google hoặc nhập Gemini API Key',
      tierLabel: 'Đăng nhập Google (có quyền Gemini API) hoặc nhập Gemini API Key',
      models: [],
      error: null,
    };
  }

  try {
    const url = apiKey
      ? `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=100`
      : 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100';

    const headers: Record<string, string> = {};
    if (!apiKey && oauthToken) {
      headers.Authorization = `Bearer ${oauthToken}`;
    }

    const response = await fetch(url, { headers });
    if (!response.ok) {
      const errorText = await response.text();
      const isInsufficientScope =
        response.status === 403 && errorText.includes('insufficient authentication scopes');
      return {
        provider: 'gemini',
        configured: true,
        source: apiKey ? 'api-key' : 'google-oauth',
        accountLabel: apiKey
          ? 'Gemini API Key (AI Studio)'
          : `${googleAccount.email || 'Tài khoản Google'}`,
        tierLabel: isInsufficientScope
          ? 'Phiên Google chưa có quyền Gemini API'
          : 'Chưa kích hoạt Generative Language API hoặc khóa không hợp lệ',
        models: [],
        error: isInsufficientScope
          ? 'Tài khoản Google hiện tại mới cấp quyền cơ bản. Hãy Đăng xuất rồi Đăng nhập lại để cấp quyền Gemini API, hoặc nhập Gemini API Key cá nhân.'
          : `Gemini API trả về ${response.status}: ${errorText.slice(0, 180)}`,
      };
    }

    const payload = (await response.json()) as {
      models?: Array<{
        name: string;
        displayName?: string;
        description?: string;
        supportedGenerationMethods?: string[];
      }>;
    };

    const usableModels = (payload.models ?? [])
      .filter((model) => model.supportedGenerationMethods?.includes('generateContent'))
      .map((model) => ({
        id: model.name.replace(/^models\//, ''),
        displayName: model.displayName || model.name.replace(/^models\//, ''),
        description: model.description,
      }))
      .filter((model) => isUsableGeminiTextModel(model.id))
      .sort((a, b) => {
        const pa = getGeminiModelPriority(a.id);
        const pb = getGeminiModelPriority(b.id);
        if (pa !== pb) return pa - pb;
        return a.id.localeCompare(b.id);
      });

    const hasPro = usableModels.some((model) => model.id.includes('pro'));

    return {
      provider: 'gemini',
      configured: true,
      source: apiKey ? 'api-key' : 'google-oauth',
      accountLabel: apiKey
        ? 'Gemini API Key (Google AI Studio)'
        : `Google OAuth: ${googleAccount.email}`,
      tierLabel: hasPro
        ? 'Hỗ trợ đầy đủ Gemini Flash & Pro'
        : usableModels.length > 0
          ? 'Hỗ trợ các dòng Gemini tiêu chuẩn'
          : 'Không có model generateContent khả dụng',
      models: usableModels,
      error: null,
    };
  } catch (error) {
    return {
      provider: 'gemini',
      configured: true,
      source: apiKey ? 'api-key' : 'google-oauth',
      accountLabel: 'Không kết nối được tới Gemini API',
      tierLabel: 'Lỗi mạng',
      models: [],
      error: error instanceof Error ? error.message : 'Lỗi kết nối Gemini API.',
    };
  }
}

export async function discoverAllAIModels(keys?: {
  openaiApiKey?: string;
  geminiApiKey?: string;
}): Promise<AllAIModelsDiscovery> {
  const [chatgpt, gemini] = await Promise.all([
    fetchOpenAIModels(keys?.openaiApiKey),
    fetchGeminiModels(keys?.geminiApiKey),
  ]);

  return { chatgpt, gemini };
}
