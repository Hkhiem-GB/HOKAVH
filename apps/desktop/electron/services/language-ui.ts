import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export type LanguageUiMode = 'add-option' | 'replace-last' | 'single-slot';

export type LanguageUiPlan = {
  mode: LanguageUiMode;
  canModifyUi: boolean;
  activeCultureCode: string;
  replacedCultureCode?: string;
  availableCultures: string[];
  summary: string;
};

const ENGLISH_CODE_RE = /^(?:en|english)(?:$|[-_])/i;
const VIETNAMESE_CODE_RE = /^(?:vi|vie|vietnamese)(?:$|[-_])/i;

export function isEnglishCultureCode(code: string): boolean {
  return ENGLISH_CODE_RE.test(code.trim());
}

export function isVietnameseCultureCode(code: string): boolean {
  return VIETNAMESE_CODE_RE.test(code.trim());
}

/**
 * Chọn ngôn ngữ cuối cùng (không phải Tiếng Anh và Tiếng Việt) trong danh sách ngôn ngữ sẵn có
 * để thay thế khi giao diện chọn ngôn ngữ của game bị đóng cứng và không thể chèn thêm nút mới.
 */
export function pickLastReplaceableCulture(cultures: string[]): string | undefined {
  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const raw of cultures) {
    const c = raw.trim();
    if (!c) continue;
    const low = c.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    cleaned.push(c);
  }

  const nonPrimary = cleaned.filter(
    (c) => !isEnglishCultureCode(c) && !isVietnameseCultureCode(c),
  );
  return nonPrimary.length > 0 ? nonPrimary[nonPrimary.length - 1] : undefined;
}

/**
 * Phân tích khả năng chỉnh sửa UI chọn ngôn ngữ của game Unreal Engine:
 * - Nếu UI đã biên dịch cứng (.uasset/.ucas) và có >= 2 ngôn ngữ: giữ nguyên Tiếng Anh (en),
 *   thay thế ngôn ngữ cuối cùng (vd zh-Hans) bằng Tiếng Việt và đặt làm ngôn ngữ khởi chạy mặc định.
 * - Nếu chỉ có 1 ngôn ngữ gốc (chỉ có en): bổ sung nhánh /vi/ + .locmeta (giữ nguyên en).
 */
export function detectUnrealLanguageUiPlan(params: {
  compiledCultures: string[];
  siblingCultures?: string[];
  hasCompiledUiAssets?: boolean;
}): LanguageUiPlan {
  const allCultures: string[] = [];
  const seen = new Set<string>();

  for (const raw of [...params.compiledCultures, ...(params.siblingCultures ?? [])]) {
    const c = raw.trim();
    if (!c) continue;
    const low = c.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    allCultures.push(c);
  }

  const lastOther = pickLastReplaceableCulture(allCultures);
  if (lastOther && params.hasCompiledUiAssets !== false) {
    return {
      mode: 'replace-last',
      canModifyUi: false,
      activeCultureCode: lastOther,
      replacedCultureCode: lastOther,
      availableCultures: allCultures,
      summary: `UI chọn ngôn ngữ của Unreal Engine đã biên dịch cứng (không chèn thêm nút mới được): Giữ nguyên Tiếng Anh, thay thế ngôn ngữ cuối (${lastOther}) bằng Tiếng Việt và đặt làm ngôn ngữ mặc định khi mở game.`,
    };
  }

  return {
    mode: 'add-option',
    canModifyUi: true,
    activeCultureCode: 'vi',
    availableCultures: allCultures,
    summary:
      'Bổ sung nhánh ngôn ngữ Tiếng Việt (vi) vào Game.locmeta / cấu hình khởi động và giữ nguyên Tiếng Anh (en).',
  };
}

/**
 * Thêm lựa chọn Tiếng Việt vào mảng `languages[]` (Unity / JSON mở rộng) mà KHÔNG ghi đè Tiếng Anh.
 * Khi `selectFirst` được bật, đặt `vi` lên vị trí đầu tiên để game mở ra là chọn Tiếng Việt ngay.
 */
export function patchUnityLanguagesDatabase(
  db: { languages: Array<Record<string, unknown> & { code?: string; fallbackDisplayName?: string }> },
  options: { selectFirst: boolean; displayLabel?: string },
): { updated: boolean; mode: 'add-option'; added: boolean } {
  if (!Array.isArray(db.languages)) {
    return { updated: false, mode: 'add-option', added: false };
  }

  const label = (options.displayLabel ?? 'Tiếng Việt').trim() || 'Tiếng Việt';
  const viIdx = db.languages.findIndex(
    (item) =>
      item &&
      typeof item === 'object' &&
      isVietnameseCultureCode(String(item.code ?? '')),
  );

  let updated = false;
  let added = false;

  if (viIdx < 0) {
    const enTemplate = db.languages.find(
      (item) => item && typeof item === 'object' && isEnglishCultureCode(String(item.code ?? '')),
    ) ?? db.languages[0];

    const newEntry: Record<string, unknown> & { code?: string; fallbackDisplayName?: string } =
      enTemplate && typeof enTemplate === 'object'
        ? { ...enTemplate }
        : {};

    newEntry.code = 'vi';
    newEntry.fallbackDisplayName = label;
    if ('nativeName' in newEntry) newEntry.nativeName = label;
    if ('displayName' in newEntry) newEntry.displayName = label;
    if ('isDefault' in newEntry) newEntry.isDefault = options.selectFirst;

    if (options.selectFirst) {
      for (const item of db.languages) {
        if (item && typeof item === 'object' && 'isDefault' in item) {
          item.isDefault = false;
        }
      }
      db.languages.unshift(newEntry);
    } else {
      db.languages.push(newEntry);
    }
    updated = true;
    added = true;
  } else {
    const existing = db.languages[viIdx]!;
    if (existing.fallbackDisplayName !== label) {
      existing.fallbackDisplayName = label;
      updated = true;
    }
    if (options.selectFirst && viIdx > 0) {
      db.languages.splice(viIdx, 1);
      db.languages.unshift(existing);
      updated = true;
    }
    if (options.selectFirst && 'isDefault' in existing) {
      for (const item of db.languages) {
        if (item && typeof item === 'object' && 'isDefault' in item) {
          item.isDefault = false;
        }
      }
      existing.isDefault = true;
      updated = true;
    }
  }

  return { updated, mode: 'add-option', added };
}

/**
 * Thêm bản dịch Tiếng Việt vào mảng `values` của bảng chuỗi Unity `{ localeCode, text }[]`
 * mà vẫn giữ nguyên bản Tiếng Anh gốc (`en`).
 */
export function applyTranslationToUnityEntryValues(
  values: Array<Record<string, unknown> & { localeCode?: string; text?: string }>,
  translatedText: string,
  options?: { preferMode?: 'add-option' | 'replace-last' },
): boolean {
  if (!Array.isArray(values)) return false;

  const existingVi = values.find(
    (v) => v && typeof v === 'object' && isVietnameseCultureCode(String(v.localeCode ?? '')),
  );
  if (existingVi) {
    existingVi.text = translatedText;
    return true;
  }

  if (options?.preferMode !== 'replace-last') {
    const enTemplate =
      values.find((v) => v && typeof v === 'object' && isEnglishCultureCode(String(v.localeCode ?? ''))) ??
      values[0];
    const nextItem: Record<string, unknown> & { localeCode?: string; text?: string } =
      enTemplate && typeof enTemplate === 'object' ? { ...enTemplate } : {};
    nextItem.localeCode = 'vi';
    nextItem.text = translatedText;
    values.push(nextItem);
    return true;
  }

  const lastCode = pickLastReplaceableCulture(
    values.map((v) => String(v?.localeCode ?? '')),
  );
  if (lastCode) {
    const lastEntry = values.find(
      (v) => v && typeof v === 'object' && String(v.localeCode ?? '') === lastCode,
    );
    if (lastEntry) {
      lastEntry.text = translatedText;
      return true;
    }
  }

  return false;
}

/**
 * Xác định cột ngôn ngữ đích cho bảng Construct 2/3 (`c2array` với cấu trúc `data[langX][y][z]`):
 * - Nếu có >= 2 ngôn ngữ (`c2Data.length >= 3`): GIỮ NGUYÊN cột Tiếng Anh, thay thế cột CUỐI CÙNG.
 * - Nếu game chỉ có duy nhất 1 cột ngôn ngữ (`c2Data.length === 2`): cập nhật cột duy nhất đó.
 */
export function selectConstructC2ArrayTargetLang(c2Data: unknown[][][]): {
  mode: 'replace-last' | 'single-slot';
  enLangX: number;
  targetLangX: number;
} {
  let enLangX = c2Data.findIndex(
    (col) =>
      Array.isArray(col) &&
      Array.isArray(col[0]) &&
      col[0].some((cell) => typeof cell === 'string' && /^(english|en)$/i.test(cell.trim())),
  );
  if (enLangX < 0 && c2Data.length > 1) {
    enLangX = 1;
  }
  if (enLangX < 0) {
    enLangX = 0;
  }

  if (c2Data.length >= 3) {
    // Luôn tránh cột Tiếng Anh (enLangX), ưu tiên thay thế ngôn ngữ cuối cùng trong bảng
    let targetLangX = c2Data.length - 1;
    if (targetLangX === enLangX && c2Data.length > 2) {
      targetLangX = c2Data.length - 2;
    }
    if (targetLangX >= 1 && targetLangX !== enLangX) {
      return { mode: 'replace-last', enLangX, targetLangX };
    }
  }

  return { mode: 'single-slot', enLangX, targetLangX: enLangX };
}

/**
 * Tìm các tệp `GameUserSettings.ini` (và `Engine.ini` nếu có khóa `[Internationalization]`) của Unreal Engine
 * dưới `%LOCALAPPDATA%` hoặc thư mục `Saved/` cục bộ để đặt sẵn ngôn ngữ khởi động.
 */
export function findUnrealSavedUserSettingsPaths(
  projectNames: string[],
  localAppDataDir = process.env.LOCALAPPDATA,
  gamePath?: string,
): string[] {
  const results: string[] = [];
  const seen = new Set<string>();
  const addIfExists = (candidate: string) => {
    const key = candidate.toLowerCase();
    if (!seen.has(key) && existsSync(candidate)) {
      seen.add(key);
      results.push(candidate);
    }
  };

  const scanSavedConfigRoot = (savedConfigDir: string) => {
    if (!existsSync(savedConfigDir)) return;
    for (const variant of ['Windows', 'WindowsNoEditor', 'WinGDK', 'WindowsClient']) {
      addIfExists(join(savedConfigDir, variant, 'GameUserSettings.ini'));
    }
    try {
      for (const sub of readdirSync(savedConfigDir, { withFileTypes: true })) {
        if (!sub.isDirectory() || !/^(?:Windows|WinGDK)/i.test(sub.name)) continue;
        addIfExists(join(savedConfigDir, sub.name, 'GameUserSettings.ini'));
        addIfExists(join(savedConfigDir, sub.name, 'Engine.ini'));
      }
    } catch {
      // Bỏ qua lỗi đọc thư mục cấu hình cục bộ
    }
  };

  const cleanNames = Array.from(
    new Set(projectNames.map((p) => p.trim()).filter(Boolean)),
  );
  const cleanLowerSet = new Set(cleanNames.map((n) => n.toLowerCase()));

  if (localAppDataDir) {
    for (const trimmed of cleanNames) {
      scanSavedConfigRoot(join(localAppDataDir, trimmed, 'Saved', 'Config'));
    }
    // Khớp không phân biệt hoa-thường trong %LOCALAPPDATA%
    try {
      if (existsSync(localAppDataDir)) {
        for (const entry of readdirSync(localAppDataDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          if (cleanLowerSet.has(entry.name.toLowerCase())) {
            scanSavedConfigRoot(join(localAppDataDir, entry.name, 'Saved', 'Config'));
          }
        }
      }
    } catch {
      // Bỏ qua
    }
  }

  // Hỗ trợ game portable lưu Saved/Config ngay trong thư mục game
  if (gamePath && existsSync(gamePath)) {
    scanSavedConfigRoot(join(gamePath, 'Saved', 'Config'));
    for (const trimmed of cleanNames) {
      scanSavedConfigRoot(join(gamePath, trimmed, 'Saved', 'Config'));
    }
  }

  return results;
}
