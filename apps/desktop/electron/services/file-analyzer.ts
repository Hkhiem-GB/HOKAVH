import { open, readdir, readFile, stat } from 'node:fs/promises';
import { extname, join, relative } from 'node:path';

export type FileCategory = 'text' | 'image' | 'audio' | 'font' | 'archive' | 'binary';

export type DetectedEncoding =
  | 'ascii'
  | 'utf-8'
  | 'utf-8-bom'
  | 'utf-16le'
  | 'utf-16be'
  | 'shift-jis'
  | 'windows-1252'
  | 'binary';

export type DetectedDataFormat =
  | 'json'
  | 'xml'
  | 'po'
  | 'pot'
  | 'csv'
  | 'tsv'
  | 'ini'
  | 'yaml'
  | 'properties'
  | 'strings'
  | 'xliff'
  | 'resx'
  | 'vdf'
  | 'toml'
  | 'arb'
  | 'lua'
  | 'html'
  | 'markdown'
  | 'rpy'
  | 'tscn'
  | 'srt'
  | 'vtt'
  | 'ass'
  | 'locres'
  | 'pak'
  | 'utoc'
  | 'rpa'
  | 'pck'
  | 'zip'
  | 'asar'
  | 'unity-assets'
  | 'unity-fs'
  | 'uasset'
  | 'rgss'
  | 'png'
  | 'jpeg'
  | 'webp'
  | 'bmp'
  | 'gif'
  | 'dds'
  | 'ttf'
  | 'otf'
  | 'woff'
  | 'audio'
  | 'pe'
  | 'plain-text'
  | 'unknown';

export type AnalyzedFileRecord = {
  fullPath: string;
  relativePath: string;
  size: number;
  mtimeMs: number;
  category: FileCategory;
  format: DetectedDataFormat;
  encoding: DetectedEncoding;
  hasTextPotential: boolean;
  signatureNotes: string;
};

export type GameAnalysisSummary = {
  gamePath: string;
  totalFiles: number;
  totalBytes: number;
  cacheHits: number;
  cancelled: boolean;
  durationMs: number;
  categoryCounts: Record<FileCategory, number>;
  encodingCounts: Record<string, number>;
  files: AnalyzedFileRecord[];
  textCandidates: AnalyzedFileRecord[];
  imageTextCandidates: AnalyzedFileRecord[];
  archives: AnalyzedFileRecord[];
  errors: Array<{ file: string; error: string }>;
};

const LOCRES_MAGIC = Buffer.from([
  0x0e, 0x14, 0x74, 0x75, 0x67, 0x4a, 0x03, 0xfc, 0x4a, 0x15, 0x90, 0x9d, 0xc3, 0x37, 0x7f, 0x1b,
]);

const SKIP_SCAN_DIRS = new Set([
  'node_modules',
  '.git',
  '.hokavh_manual_backup',
  '__pycache__',
  '_commonredist',
  'commonredist',
  'redist',
  'directx',
  'easyanticheat',
  'battleye',
]);

// Bộ nhớ đệm quét tăng dần (Hash & Incremental Scan theo path + mtimeMs + size)
const analysisCache = new Map<string, Map<string, AnalyzedFileRecord>>();

function isValidUtf8Sample(buf: Buffer): boolean {
  let i = 0;
  while (i < buf.length) {
    const b0 = buf[i]!;
    if (b0 === 0) return false;
    if (b0 < 0x80) {
      i += 1;
      continue;
    }
    let seqLen: number;
    if ((b0 & 0xe0) === 0xc0) seqLen = 2;
    else if ((b0 & 0xf0) === 0xe0) seqLen = 3;
    else if ((b0 & 0xf8) === 0xf0) seqLen = 4;
    else return false;

    if (i + seqLen > buf.length) {
      // Cuối buffer mẫu bị cắt giữa chuỗi multi-byte -> vẫn coi là hợp lệ
      return true;
    }
    for (let k = 1; k < seqLen; k += 1) {
      if ((buf[i + k]! & 0xc0) !== 0x80) return false;
    }
    i += seqLen;
  }
  return true;
}

function looksLikeShiftJis(buf: Buffer): boolean {
  let sjisPairs = 0;
  let i = 0;
  while (i < buf.length) {
    const b = buf[i]!;
    if (b === 0) return false;
    if (b < 0x80 || (b >= 0xa1 && b <= 0xdf)) {
      i += 1;
      continue;
    }
    if ((b >= 0x81 && b <= 0x9f) || (b >= 0xe0 && b <= 0xef)) {
      if (i + 1 >= buf.length) break;
      const b2 = buf[i + 1]!;
      if ((b2 >= 0x40 && b2 <= 0x7e) || (b2 >= 0x80 && b2 <= 0xfc)) {
        sjisPairs += 1;
        i += 2;
        continue;
      }
      return false;
    }
    return false;
  }
  return sjisPairs >= 2;
}

export function detectTextEncoding(buf: Buffer): DetectedEncoding {
  if (buf.length === 0) return 'ascii';

  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return 'utf-8-bom';
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return 'utf-16le';
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return 'utf-16be';
  }

  // Kiểm tra UTF-16 không BOM bằng tỷ lệ null byte xen kẽ kèm kiểm tra độ hợp lệ của lane ký tự
  if (buf.length >= 16) {
    let evenZero = 0;
    let oddZero = 0;
    let evenCtrl = 0;
    let oddCtrl = 0;
    let evenPrintable = 0;
    let oddPrintable = 0;
    const sampleLen = Math.min(buf.length, 512) & ~1;
    for (let i = 0; i < sampleLen; i += 2) {
      const e = buf[i]!;
      const o = buf[i + 1]!;
      if (e === 0) evenZero += 1;
      else if (e < 0x20 && e !== 9 && e !== 10 && e !== 13) evenCtrl += 1;
      else if (e >= 0x20 && e <= 0x7e) evenPrintable += 1;

      if (o === 0) oddZero += 1;
      else if (o < 0x20 && o !== 9 && o !== 10 && o !== 13) oddCtrl += 1;
      else if (o >= 0x20 && o <= 0x7e) oddPrintable += 1;
    }
    const pairs = sampleLen / 2;
    if (
      oddZero > pairs * 0.4 &&
      evenZero < pairs * 0.1 &&
      evenCtrl <= pairs * 0.05 &&
      evenPrintable >= pairs * 0.6
    ) {
      return 'utf-16le';
    }
    if (
      evenZero > pairs * 0.4 &&
      oddZero < pairs * 0.1 &&
      oddCtrl <= pairs * 0.05 &&
      oddPrintable >= pairs * 0.6
    ) {
      return 'utf-16be';
    }
  }

  // Loại bỏ buffer nhị phân có byte điều khiển lạ
  let ctrlCount = 0;
  let highCount = 0;
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  for (let i = 0; i < sample.length; i += 1) {
    const b = sample[i]!;
    if (b === 0) return 'binary';
    if (b < 0x20 && b !== 9 && b !== 10 && b !== 13 && b !== 12) {
      ctrlCount += 1;
    }
    if (b >= 0x80) highCount += 1;
  }
  if (ctrlCount > Math.max(2, sample.length * 0.02)) {
    return 'binary';
  }
  if (highCount === 0) return 'ascii';

  if (isValidUtf8Sample(sample)) return 'utf-8';
  if (looksLikeShiftJis(sample)) return 'shift-jis';
  return 'windows-1252';
}

export function decodeTextBuffer(buf: Buffer, encodingOverride?: DetectedEncoding | 'auto'): {
  text: string;
  encoding: DetectedEncoding;
} {
  const detected =
    encodingOverride && encodingOverride !== 'auto' ? encodingOverride : detectTextEncoding(buf);

  const slice =
    detected === 'utf-8-bom'
      ? buf.subarray(3)
      : (detected === 'utf-16le' && buf[0] === 0xff && buf[1] === 0xfe) ||
          (detected === 'utf-16be' && buf[0] === 0xfe && buf[1] === 0xff)
        ? buf.subarray(2)
        : buf;

  if (detected === 'utf-16le') {
    return { text: slice.toString('utf16le'), encoding: detected };
  }
  if (detected === 'utf-16be') {
    const swapped = Buffer.from(slice);
    swapped.swap16();
    return { text: swapped.toString('utf16le'), encoding: detected };
  }
  if (detected === 'shift-jis' || detected === 'windows-1252') {
    try {
      const label = detected === 'shift-jis' ? 'shift_jis' : 'windows-1252';
      return { text: new TextDecoder(label).decode(slice), encoding: detected };
    } catch {
      return { text: slice.toString('latin1'), encoding: detected };
    }
  }
  return { text: slice.toString('utf8'), encoding: detected };
}

function inferStructuredTextFormat(
  headText: string,
  extLower: string,
): { format: DetectedDataFormat; note: string } {
  const trimmed = headText.trimStart();

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    if (extLower === '.arb') {
      return { format: 'arb', note: 'Phát hiện tệp đa ngôn ngữ ARB (JSON).' };
    }
    return { format: 'json', note: 'Phát hiện cấu trúc JSON từ nội dung.' };
  }
  if (/<xliff\b/i.test(headText) && /<trans-unit\b/i.test(headText)) {
    return { format: 'xliff', note: 'Phát hiện tệp bản địa hóa XLIFF.' };
  }
  if (extLower === '.resx' || (/<root[\s>]/i.test(headText) && /<data\s+name=/i.test(headText))) {
    return { format: 'resx', note: 'Phát hiện tệp tài nguyên .NET/Unity RESX.' };
  }
  if (trimmed.startsWith('<?xml') || (/^<[A-Za-z_][\w:-]*[\s>]/.test(trimmed) && trimmed.includes('>'))) {
    return { format: 'xml', note: 'Phát hiện cấu trúc XML từ nội dung.' };
  }
  if (/^\s*msgid\s+"/m.test(headText) && /^\s*msgstr\s+"/m.test(headText)) {
    return {
      format: extLower === '.pot' ? 'pot' : 'po',
      note: extLower === '.pot' ? 'Phát hiện mẫu Gettext .pot.' : 'Phát hiện cú pháp Gettext .po.',
    };
  }
  if (/^\s*WEBVTT\b/i.test(trimmed)) {
    return { format: 'vtt', note: 'Phát hiện phụ đề WebVTT.' };
  }
  if (/^\s*1\s*\r?\n\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}/.test(trimmed)) {
    return { format: 'srt', note: 'Phát hiện phụ đề SubRip (.srt).' };
  }
  if (/^\s*\[Script Info\]/im.test(trimmed) && /^\[Events\]/im.test(headText)) {
    return { format: 'ass', note: 'Phát hiện phụ đề ASS/SSA.' };
  }
  if (/^\[gd_(?:scene|resource)\b/i.test(trimmed)) {
    return { format: 'tscn', note: 'Phát hiện scene/resource Godot text.' };
  }
  if (/^\s*(?:label\s+\w+\s*:|translate\s+\w+|define\s+config\.)/m.test(headText)) {
    return { format: 'rpy', note: 'Phát hiện mã kịch bản Ren’Py.' };
  }
  if (/^\s*"(?:lang|Tokens)"\s*\{/im.test(headText) || extLower === '.vdf') {
    return { format: 'vdf', note: 'Phát hiện định dạng KeyValues / Valve VDF.' };
  }
  if (extLower === '.strings' || /^\s*"(?:\\.|[^"\\])+"\s*=\s*"(?:\\.|[^"\\])*"\s*;/m.test(headText)) {
    return { format: 'strings', note: 'Phát hiện tệp chuỗi Apple/Unity .strings.' };
  }
  if (extLower === '.properties') {
    return { format: 'properties', note: 'Tệp chuỗi Java/ICU .properties.' };
  }
  if (extLower === '.yaml' || extLower === '.yml') {
    return { format: 'yaml', note: 'Tệp cấu trúc YAML.' };
  }
  if (extLower === '.toml') {
    return { format: 'toml', note: 'Tệp cấu trúc TOML.' };
  }
  if (extLower === '.lua') {
    return { format: 'lua', note: 'Tệp bảng dữ liệu / kịch bản Lua.' };
  }
  if (extLower === '.html' || extLower === '.htm') {
    return { format: 'html', note: 'Tệp HTML / Twine.' };
  }
  if (extLower === '.md' || extLower === '.markdown') {
    return { format: 'markdown', note: 'Tệp văn bản Markdown.' };
  }

  const lines = headText.split(/\r?\n/).filter((l) => l.trim().length > 0).slice(0, 8);
  if (lines.length >= 2) {
    const iniCount = lines.filter((l) => /^\[[^\]]+\]$|^[^=;\r\n]{1,64}=/.test(l.trim())).length;
    if (iniCount >= Math.ceil(lines.length * 0.6)) {
      return { format: 'ini', note: 'Phát hiện cặp Key=Value (INI/CFG).' };
    }
    const yamlCount = lines.filter((l) =>
      /^(?:-\s+)?[A-Za-z0-9_.-]{1,64}\s*:\s*(?:\S.*)?$/.test(l.trim()),
    ).length;
    if (yamlCount >= Math.ceil(lines.length * 0.6) && !headText.includes(';')) {
      return { format: 'yaml', note: 'Phát hiện cấu trúc YAML từ nội dung.' };
    }
    const tabLines = lines.filter((l) => l.includes('\t')).length;
    if (tabLines >= Math.ceil(lines.length * 0.7)) {
      return { format: 'tsv', note: 'Phát hiện bảng phân tách Tab (TSV).' };
    }
    const semiLines = lines.filter((l) => l.includes(';')).length;
    if (semiLines >= Math.ceil(lines.length * 0.7) && (extLower === '.csv' || lines[0]!.split(';').length >= 2)) {
      return { format: 'csv', note: 'Phát hiện bảng phân tách chấm phẩy (;).' };
    }
    const commaLines = lines.filter((l) => l.includes(',')).length;
    if (extLower === '.csv' && commaLines >= 2) {
      return { format: 'csv', note: 'Phát hiện bảng CSV.' };
    }
  }

  if (extLower === '.csv') return { format: 'csv', note: 'Tệp văn bản CSV.' };
  if (extLower === '.tsv') return { format: 'tsv', note: 'Tệp văn bản TSV.' };
  if (extLower === '.ini' || extLower === '.cfg') return { format: 'ini', note: 'Tệp cấu hình INI.' };
  if (extLower === '.json') return { format: 'json', note: 'Tệp JSON.' };
  if (extLower === '.xml') return { format: 'xml', note: 'Tệp XML.' };
  if (extLower === '.po') return { format: 'po', note: 'Tệp ngôn ngữ PO.' };
  if (extLower === '.pot') return { format: 'pot', note: 'Tệp mẫu ngôn ngữ POT.' };
  if (extLower === '.xliff' || extLower === '.xlf') return { format: 'xliff', note: 'Tệp XLIFF.' };
  if (extLower === '.rpy') return { format: 'rpy', note: 'Tệp kịch bản Ren’Py.' };
  if (extLower === '.srt') return { format: 'srt', note: 'Tệp phụ đề SRT.' };
  if (extLower === '.vtt') return { format: 'vtt', note: 'Tệp phụ đề VTT.' };
  if (extLower === '.ass' || extLower === '.ssa') return { format: 'ass', note: 'Tệp phụ đề ASS/SSA.' };

  return { format: 'plain-text', note: 'Văn bản thuần đọc được.' };
}

export async function inspectSingleFile(
  fullPath: string,
  relativePath: string,
  fileSize: number,
  mtimeMs: number,
): Promise<AnalyzedFileRecord> {
  const extLower = extname(relativePath).toLowerCase();
  const baseRecord = {
    fullPath,
    relativePath,
    size: fileSize,
    mtimeMs,
  };

  if (fileSize === 0) {
    return {
      ...baseRecord,
      category: 'binary',
      format: 'unknown',
      encoding: 'binary',
      hasTextPotential: false,
      signatureNotes: 'Tệp rỗng (0 byte).',
    };
  }

  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(fullPath, 'r');
    const headLen = Math.min(8192, fileSize);
    const head = Buffer.alloc(headLen);
    await handle.read(head, 0, headLen, 0);

    // 1. Magic-byte Archive / Binary / Image / Audio / Font signatures
    if (head.length >= 2 && head[0] === 0x4d && head[1] === 0x5a) {
      return {
        ...baseRecord,
        category: 'binary',
        format: 'pe',
        encoding: 'binary',
        hasTextPotential: false,
        signatureNotes: 'PE Executable / DLL (MZ header).',
      };
    }

    if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
      const uiHint = /(?:^|\/)(?:ui|menu|hud|title|tutorial|dialog|dialogue|subtitle|screen|splash|button|logo|font|locale|en|tex|textures)(?:\/|_|-|\.)/i.test(
        relativePath,
      );
      return {
        ...baseRecord,
        category: 'image',
        format: 'png',
        encoding: 'binary',
        hasTextPotential: uiHint,
        signatureNotes: uiHint ? 'Ảnh PNG (có khả năng chứa chữ UI/Menu).' : 'Ảnh PNG.',
      };
    }

    if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
      const uiHint = /(?:^|\/)(?:ui|menu|hud|title|tutorial|screen|splash|poster|locale|en)(?:\/|_|-|\.)/i.test(
        relativePath,
      );
      return {
        ...baseRecord,
        category: 'image',
        format: 'jpeg',
        encoding: 'binary',
        hasTextPotential: uiHint,
        signatureNotes: uiHint ? 'Ảnh JPEG (có khả năng chứa chữ UI).' : 'Ảnh JPEG.',
      };
    }

    if (head.length >= 6 && (head.subarray(0, 6).toString('ascii') === 'GIF87a' || head.subarray(0, 6).toString('ascii') === 'GIF89a')) {
      return {
        ...baseRecord,
        category: 'image',
        format: 'gif',
        encoding: 'binary',
        hasTextPotential: false,
        signatureNotes: 'Ảnh GIF.',
      };
    }

    if (head.length >= 2 && head[0] === 0x42 && head[1] === 0x4d && extLower === '.bmp') {
      return {
        ...baseRecord,
        category: 'image',
        format: 'bmp',
        encoding: 'binary',
        hasTextPotential: false,
        signatureNotes: 'Ảnh BMP.',
      };
    }

    if (head.length >= 4 && head.subarray(0, 4).toString('ascii') === 'DDS ') {
      return {
        ...baseRecord,
        category: 'image',
        format: 'dds',
        encoding: 'binary',
        hasTextPotential: false,
        signatureNotes: 'Texture DDS.',
      };
    }

    if (head.length >= 12 && head.subarray(0, 4).toString('ascii') === 'RIFF') {
      const tag = head.subarray(8, 12).toString('ascii');
      if (tag === 'WEBP') {
        return {
          ...baseRecord,
          category: 'image',
          format: 'webp',
          encoding: 'binary',
          hasTextPotential: false,
          signatureNotes: 'Ảnh WebP.',
        };
      }
      return {
        ...baseRecord,
        category: 'audio',
        format: 'audio',
        encoding: 'binary',
        hasTextPotential: false,
        signatureNotes: `Âm thanh RIFF/${tag}.`,
      };
    }

    if (
      (head.length >= 4 &&
        (['OggS', 'fLaC', 'BKHD', 'FSB5'].includes(head.subarray(0, 4).toString('ascii')) ||
          head.subarray(0, 3).toString('ascii') === 'ID3')) ||
      (head.length >= 2 && head[0] === 0xff && (head[1]! & 0xe0) === 0xe0 && extLower === '.mp3')
    ) {
      return {
        ...baseRecord,
        category: 'audio',
        format: 'audio',
        encoding: 'binary',
        hasTextPotential: false,
        signatureNotes: 'Tệp âm thanh nhận diện qua chữ ký nhị phân.',
      };
    }

    if (
      head.length >= 4 &&
      ((head[0] === 0x00 && head[1] === 0x01 && head[2] === 0x00 && head[3] === 0x00 && (extLower === '.ttf' || extLower === '.ttc')) ||
        ['OTTO', 'wOFF', 'wOF2', 'ttcf'].includes(head.subarray(0, 4).toString('ascii')))
    ) {
      const fmt: DetectedDataFormat =
        head.subarray(0, 4).toString('ascii') === 'OTTO'
          ? 'otf'
          : head.subarray(0, 4).toString('ascii').startsWith('wOF')
            ? 'woff'
            : 'ttf';
      return {
        ...baseRecord,
        category: 'font',
        format: fmt,
        encoding: 'binary',
        hasTextPotential: false,
        signatureNotes: `Font ${fmt.toUpperCase()} hợp lệ.`,
      };
    }

    if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05)) {
      return {
        ...baseRecord,
        category: 'archive',
        format: 'zip',
        encoding: 'binary',
        hasTextPotential: extLower === '.nw' || extLower === '.love' || extLower === '.zip',
        signatureNotes: `Gói ZIP container (${extLower || 'archive'}).`,
      };
    }

    if (head.length >= 7 && /^RPA-[234]\./.test(head.subarray(0, 12).toString('ascii'))) {
      return {
        ...baseRecord,
        category: 'archive',
        format: 'rpa',
        encoding: 'binary',
        hasTextPotential: true,
        signatureNotes: 'Ren’Py Archive (.rpa) — có thể giải nén kịch bản.',
      };
    }

    if (head.length >= 4 && head.subarray(0, 4).toString('ascii') === 'GDPC') {
      return {
        ...baseRecord,
        category: 'archive',
        format: 'pck',
        encoding: 'binary',
        hasTextPotential: true,
        signatureNotes: 'Godot Pack Archive (GDPC).',
      };
    }

    if (head.length >= 7 && head.subarray(0, 7).toString('ascii') === 'UnityFS') {
      return {
        ...baseRecord,
        category: 'archive',
        format: 'unity-fs',
        encoding: 'binary',
        hasTextPotential: true,
        signatureNotes: 'UnityFS AssetBundle.',
      };
    }

    if (head.length >= 6 && head.subarray(0, 6).toString('ascii') === 'RGSSAD') {
      return {
        ...baseRecord,
        category: 'archive',
        format: 'rgss',
        encoding: 'binary',
        hasTextPotential: false,
        signatureNotes: 'RPG Maker XP/VX/Ace RGSSAD archive.',
      };
    }

    if (head.length >= 16 && head.subarray(0, 16).equals(LOCRES_MAGIC)) {
      return {
        ...baseRecord,
        category: 'binary',
        format: 'locres',
        encoding: 'utf-16le',
        hasTextPotential: true,
        signatureNotes: 'Unreal Engine Localization Resource (.locres).',
      };
    }

    if (head.length >= 16 && head.subarray(0, 16).toString('ascii') === '-==--==--==--==-') {
      return {
        ...baseRecord,
        category: 'archive',
        format: 'utoc',
        encoding: 'binary',
        hasTextPotential: true,
        signatureNotes: 'UE5 IoStore Table of Contents (.utoc).',
      };
    }

    if (head.length >= 4 && head.readUInt32LE(0) === 0x9e2a83c1) {
      return {
        ...baseRecord,
        category: 'binary',
        format: 'uasset',
        encoding: 'binary',
        hasTextPotential: true,
        signatureNotes: 'Unreal Engine Asset (.uasset/.umap).',
      };
    }

    if (head.length >= 16 && head.readUInt32LE(0) === 4 && head.subarray(16, 26).toString('utf8').includes('"files"')) {
      return {
        ...baseRecord,
        category: 'archive',
        format: 'asar',
        encoding: 'binary',
        hasTextPotential: true,
        signatureNotes: 'Electron ASAR archive.',
      };
    }

    // Kiểm tra FPakInfo footer cho .pak (Unreal Engine)
    if (fileSize >= 64 && extLower === '.pak') {
      const tailLen = Math.min(512, fileSize);
      const tailBuf = Buffer.alloc(tailLen);
      await handle.read(tailBuf, 0, tailLen, fileSize - tailLen);
      for (let i = tailLen - 44; i >= 0; i -= 1) {
        if (tailBuf.readUInt32LE(i) === 0x5a6f12e1) {
          return {
            ...baseRecord,
            category: 'archive',
            format: 'pak',
            encoding: 'binary',
            hasTextPotential: true,
            signatureNotes: `Unreal Engine .pak v${tailBuf.readInt32LE(i + 4)}.`,
          };
        }
      }
    }

    // Kiểm tra Unity SerializedFile (.assets / level*)
    if (head.length >= 20 && (extLower === '.assets' || /^level\d+(?:\.split\d+)?$/i.test(relativePath.split('/').pop() ?? ''))) {
      const metaSize = head.readUInt32BE(0);
      const assetSize = head.readUInt32BE(4);
      const ver = head.readUInt32BE(8);
      if (ver >= 9 && ver <= 30 && metaSize > 0 && metaSize < 64 * 1024 * 1024 && assetSize > 0) {
        return {
          ...baseRecord,
          category: 'archive',
          format: 'unity-assets',
          encoding: 'binary',
          hasTextPotential: true,
          signatureNotes: `Unity SerializedFile v${ver}.`,
        };
      }
    }

    // Bỏ qua sớm các tệp tài nguyên nhị phân thuần túy để tránh nhận diện nhầm thành UTF-16
    if (
      ['.ress', '.resource', '.bank', '.ucas', '.ubulk', '.wem', '.bnk'].includes(extLower)
    ) {
      return {
        ...baseRecord,
        category: extLower === '.bank' || extLower === '.wem' || extLower === '.bnk' ? 'audio' : 'binary',
        format: extLower === '.bank' || extLower === '.wem' || extLower === '.bnk' ? 'audio' : 'unknown',
        encoding: 'binary',
        hasTextPotential: false,
        signatureNotes: `Tệp tài nguyên nhị phân (${extLower}).`,
      };
    }

    // 2. Encoding & Text structure detection (không phụ thuộc extension)
    const { text, encoding } = decodeTextBuffer(head);
    if (encoding !== 'binary') {
      const structured = inferStructuredTextFormat(text, extLower);
      const looksCode = ['.ts', '.css', '.py', '.cs', '.cpp', '.h', '.shader', '.cginc', '.hlsl'].includes(extLower);
      const isCodeButLocHint =
        (extLower === '.js' || extLower === '.mjs' || extLower === '.cjs' || extLower === '.html' || extLower === '.htm') &&
        !/(?:locale|lang|i18n|l10n|strings|dialog|dialogue|story|tw-passagedata|text|translation)/i.test(
          `${relativePath}\n${text.slice(0, 1024)}`,
        );
      return {
        ...baseRecord,
        category: 'text',
        format: structured.format,
        encoding,
        hasTextPotential: !looksCode && !isCodeButLocHint,
        signatureNotes: `${structured.note} (Mã hóa: ${encoding})`,
      };
    }

    // .uexp hoặc .assets split nhị phân có khả năng chứa text
    if (extLower === '.uexp') {
      return {
        ...baseRecord,
        category: 'binary',
        format: 'uasset',
        encoding: 'binary',
        hasTextPotential: true,
        signatureNotes: 'Unreal Engine Export (.uexp) — có thể chứa FText.',
      };
    }

    return {
      ...baseRecord,
      category: 'binary',
      format: 'unknown',
      encoding: 'binary',
      hasTextPotential: false,
      signatureNotes: 'Dữ liệu nhị phân / chưa xác định cấu trúc.',
    };
  } catch (err) {
    return {
      ...baseRecord,
      category: 'binary',
      format: 'unknown',
      encoding: 'binary',
      hasTextPotential: false,
      signatureNotes: err instanceof Error ? err.message : 'Lỗi đọc tệp.',
    };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function analyzeGameDirectory(
  gamePath: string,
  options?: { maxDepth?: number; useCache?: boolean },
  signal?: AbortSignal,
): Promise<GameAnalysisSummary> {
  const startMs = Date.now();
  const maxDepth = options?.maxDepth ?? 8;
  const useCache = options?.useCache !== false;

  const prevCache = useCache ? (analysisCache.get(gamePath) ?? new Map<string, AnalyzedFileRecord>()) : new Map();
  const nextCache = new Map<string, AnalyzedFileRecord>();

  const files: AnalyzedFileRecord[] = [];
  const errors: Array<{ file: string; error: string }> = [];
  const categoryCounts: Record<FileCategory, number> = {
    text: 0,
    image: 0,
    audio: 0,
    font: 0,
    archive: 0,
    binary: 0,
  };
  const encodingCounts: Record<string, number> = {};

  let totalBytes = 0;
  let cacheHits = 0;
  let cancelled = false;
  let processed = 0;

  const walk = async (dir: string, depth: number) => {
    if (signal?.aborted) {
      cancelled = true;
      return;
    }
    if (depth > maxDepth) return;

    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      errors.push({
        file: relative(gamePath, dir).replace(/\\/g, '/') || '.',
        error: err instanceof Error ? err.message : 'Không đọc được thư mục.',
      });
      return;
    }

    for (const entry of entries) {
      if (signal?.aborted) {
        cancelled = true;
        return;
      }
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_SCAN_DIRS.has(entry.name.toLowerCase())) continue;
        await walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        const rel = relative(gamePath, fullPath).replace(/\\/g, '/');
        try {
          const st = await stat(fullPath);
          totalBytes += st.size;

          const cached = prevCache.get(rel);
          let analyzed: AnalyzedFileRecord;
          if (cached && cached.size === st.size && Math.abs(cached.mtimeMs - st.mtimeMs) < 2) {
            analyzed = cached;
            cacheHits += 1;
          } else {
            analyzed = await inspectSingleFile(fullPath, rel, st.size, st.mtimeMs);
          }

          nextCache.set(rel, analyzed);
          files.push(analyzed);
          categoryCounts[analyzed.category] += 1;
          encodingCounts[analyzed.encoding] = (encodingCounts[analyzed.encoding] ?? 0) + 1;
        } catch (err) {
          errors.push({
            file: rel,
            error: err instanceof Error ? err.message : 'Không phân tích được tệp.',
          });
        }

        processed += 1;
        if (processed % 64 === 0) {
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      }
    }
  };

  await walk(gamePath, 0);
  if (useCache && !cancelled) {
    analysisCache.set(gamePath, nextCache);
  }

  return {
    gamePath,
    totalFiles: files.length,
    totalBytes,
    cacheHits,
    cancelled,
    durationMs: Date.now() - startMs,
    categoryCounts,
    encodingCounts,
    files,
    textCandidates: files.filter((f) => f.category === 'text' && f.hasTextPotential),
    imageTextCandidates: files.filter((f) => f.category === 'image' && f.hasTextPotential),
    archives: files.filter((f) => f.category === 'archive'),
    errors,
  };
}

export async function readTextFileWithEncoding(
  filePath: string,
  encodingOverride?: DetectedEncoding | 'auto',
): Promise<{ text: string; encoding: DetectedEncoding }> {
  const buf = await readFile(filePath);
  return decodeTextBuffer(buf, encodingOverride);
}
