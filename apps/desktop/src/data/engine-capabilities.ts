export type EngineSupportTier = 'full' | 'extended' | 'basic';

export type EngineCapabilityEntry = {
  id: string;
  engine: string;
  supportTier: EngineSupportTier;
  supportLabel: string;
  badgeVariant: 'success' | 'info' | 'warning';
  signatures: string;
  supportedFormats: string[];
  patchMode: string;
  multiplayerPolicy: string;
  limitations: string;
};

export const ENGINE_CAPABILITIES: EngineCapabilityEntry[] = [
  {
    id: 'renpy',
    engine: 'Ren’Py',
    supportTier: 'full',
    supportLabel: 'Hỗ trợ sâu',
    badgeVariant: 'success',
    signatures: 'game/ + renpy/ · RPA-2.0 / RPA-3.0 / RPA-3.2 / .rpyc AST',
    supportedFormats: ['.rpy (mở rộng đầy đủ)', '.rpyc / .rpymc (đọc chuỗi biên dịch zlib/pickle)', '.rpa (đọc & giải nén)', 'Font .ttf/.otf', 'OCR ảnh UI'],
    patchMode: 'Mod tách rời (game/tl/vietnamese/) — không ghi đè tệp gốc',
    multiplayerPolicy: 'An toàn cho Offline & Visual Novel.',
    limitations: 'Tệp .rpyc đã mã hóa tùy biến ngoài pickle chuẩn có thể cần công cụ unrpyc bổ trợ.',
  },
  {
    id: 'rpgmaker',
    engine: 'RPG Maker',
    supportTier: 'full',
    supportLabel: 'Hỗ trợ sâu',
    badgeVariant: 'success',
    signatures: 'www/data/System.json · data/System.json · Game.ini',
    supportedFormats: [
      'System.json, Map*.json, CommonEvents.json, Troops.json',
      'Actors/Classes/Items/Skills/Weapons/Armors/Enemies/States.json',
      'plugins.js ($plugins)',
      'Font .ttf/.otf & phụ đề .srt/.vtt',
    ],
    patchMode: 'Vá JSON theo cấu trúc + sao lưu nguyên bản từng tệp',
    multiplayerPolicy: 'An toàn cho Single-player & Co-op cục bộ.',
    limitations: 'RPG Maker XP/VX/VX Ace (.rxdata/.rvdata/.rvdata2) mới hỗ trợ nhận diện và đọc văn bản mở.',
  },
  {
    id: 'unreal',
    engine: 'Unreal Engine',
    supportTier: 'extended',
    supportLabel: 'Mở rộng (.pak + Oodle)',
    badgeVariant: 'info',
    signatures: 'Content/Paks (*.pak FPakInfo v3–v12, .utoc/.ucas) · *.uproject',
    supportedFormats: [
      '.locres (v0–v3)',
      '.pak (None, Zlib, Gzip, Oodle Kraken/Mermaid/Selkie/Leviathan)',
      'FText & StringTable trong .uexp/.uasset',
      '.po / .json / .csv / .srt',
    ],
    patchMode: 'Tạo gói mod ~mods/HOKAVH_Vi_P.pak — không sửa tệp gốc',
    multiplayerPolicy: 'An toàn cho Offline/Co-op; tránh dùng trên game Multiplayer có Anti-Cheat kiểm tra chữ ký .pak.',
    limitations: 'Chưa giải mã .pak khóa AES và chưa bung trực tiếp payload UE5 IoStore (.utoc/.ucas) nếu không có .locres/.uasset trong .pak.',
  },
  {
    id: 'unity',
    engine: 'Unity',
    supportTier: 'extended',
    supportLabel: 'Mở rộng (.assets / UnityFS)',
    badgeVariant: 'info',
    signatures: 'UnityPlayer.dll · *_Data/ · SerializedFile / UnityFS magic',
    supportedFormats: [
      '.assets & level* (I2 LanguageSourceAsset, StringTable, TextAsset JSON/XML/PO/CSV/YAML/TXT, MonoBehaviour UI)',
      'Tệp ghép .split0/.split1 & UnityFS không nén / LZ4 / LZMA (đọc & đóng gói chọn lọc SerializedFile)',
      'StreamingAssets & tệp mở (.json, .csv, .xml, .po, .yaml, .xliff, .resx, .strings, .srt)',
      'BepInEx / XUnity.AutoTranslator (nếu có sẵn)',
    ],
    patchMode: 'Vá tệp mở / .assets / UnityFS bundle (kèm sao lưu đầy đủ nguyên bản trước khi ghi)',
    multiplayerPolicy: 'Khóa Overlay DLL và cảnh báo khi phát hiện EasyAntiCheat / BattlEye / Vanguard.',
    limitations: 'Font TextMeshPro Atlas dựng sẵn hoặc chuỗi biên dịch cứng trong GameAssembly.dll (IL2CPP) có thể cần mod font/BepInEx.',
  },
  {
    id: 'godot',
    engine: 'Godot',
    supportTier: 'extended',
    supportLabel: 'Mở rộng (.pck / .tscn)',
    badgeVariant: 'info',
    signatures: 'project.godot · GDPC magic (*.pck)',
    supportedFormats: [
      '.pck (đọc & đóng gói GDPC archive)',
      '.tscn / .tres / .gd (chuỗi UI, tr() & hội thoại)',
      '.translation (RSRC nhị phân) · .po / .csv / .tsv / .json',
    ],
    patchMode: 'Vá tệp dịch hoặc đóng gói lại .pck; không phá tệp gốc',
    multiplayerPolicy: 'An toàn cho Offline & Co-op.',
    limitations: 'Tệp .translation nén dạng PHashTranslation băm chặt có thể chỉ đọc được phần chuỗi không băm.',
  },
  {
    id: 'generic',
    engine: 'NW.js / Electron / HTML5 / Generic',
    supportTier: 'basic',
    supportLabel: 'Cốt lõi (Đa định dạng)',
    badgeVariant: 'warning',
    signatures: 'PK (ZIP/.nw/.love), ASAR, BOM/UTF-8/UTF-16/Shift-JIS, PNG/JPG OCR',
    supportedFormats: [
      '.json (kể cả Construct c2array, .arb), .po/.pot, .csv/.tsv/SSV (;), .yaml/.yml, .xml/.xliff/.resx',
      '.strings, .properties, .vdf, .toml, .ini, .cfg, .lua, .js/.mjs (i18n), .html (Twine), .md, .lang/.loc, .txt',
      'Phụ đề .srt, .vtt, .ass/.ssa',
      'Gói .nw, .love, .zip, .pk3, .asar (đọc & đóng gói lại) & OCR ảnh UI có chữ',
    ],
    patchMode: 'Ghi đè theo cấu trúc gốc + sao lưu bản gốc trước khi cài',
    multiplayerPolicy: 'Cảnh báo nếu game online có kiểm tra toàn vẹn tệp.',
    limitations: 'Chuỗi nhúng cứng trực tiếp trong mã máy thực thi (.exe/.dll) hoặc mã hóa riêng chưa thể sửa an toàn.',
  },
];

export function getEngineCapability(engine: string): EngineCapabilityEntry {
  const lower = engine.toLowerCase();
  if (lower.includes('ren')) return ENGINE_CAPABILITIES[0]!;
  if (lower.includes('rpg')) return ENGINE_CAPABILITIES[1]!;
  if (lower.includes('unreal')) return ENGINE_CAPABILITIES[2]!;
  if (lower.includes('unity')) return ENGINE_CAPABILITIES[3]!;
  if (lower.includes('godot')) return ENGINE_CAPABILITIES[4]!;
  return ENGINE_CAPABILITIES[5]!;
}
