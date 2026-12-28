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
    signatures: 'game/ + renpy/ · RPA-2.0 / RPA-3.0 / RPA-3.2',
    supportedFormats: ['.rpy', '.rpa (đọc & giải nén)', 'Font .ttf/.otf', 'OCR ảnh UI'],
    patchMode: 'Mod tách rời (game/tl/vietnamese/) — không ghi đè tệp gốc',
    multiplayerPolicy: 'An toàn cho Offline & Visual Novel.',
    limitations: 'Tệp .rpyc nhị phân đã biên dịch chưa dịch ngược trực tiếp nếu không có .rpy nguồn.',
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
      '.assets & level* (I2 LanguageSourceAsset, StringTable, TextAsset JSON/XML/PO/CSV/TXT, MonoBehaviour UI)',
      'Tệp ghép .split0/.split1 & UnityFS không nén/LZ4 (đọc chọn lọc SerializedFile)',
      'StreamingAssets & tệp mở (.json, .csv, .xml, .po, .yaml, .xliff, .resx, .strings, .srt)',
      'BepInEx / XUnity.AutoTranslator (nếu có sẵn)',
    ],
    patchMode: 'Vá tệp mở / .assets (kèm sao lưu đầy đủ nguyên bản trước khi ghi)',
    multiplayerPolicy: 'Khóa Overlay DLL và cảnh báo khi phát hiện EasyAntiCheat / BattlEye / Vanguard.',
    limitations: 'Tài nguyên nén LZMA trong UnityFS hoặc font TextMeshPro Atlas dựng sẵn cần thay thế từ ngoài.',
  },
  {
    id: 'godot',
    engine: 'Godot',
    supportTier: 'extended',
    supportLabel: 'Mở rộng (.pck / .tscn)',
    badgeVariant: 'info',
    signatures: 'project.godot · GDPC magic (*.pck)',
    supportedFormats: [
      '.pck (đọc GDPC archive)',
      '.tscn / .tres (chuỗi UI & hội thoại)',
      '.po / .csv / .tsv / .json',
    ],
    patchMode: 'Vá tệp dịch hoặc xuất gói override; không phá tệp gốc',
    multiplayerPolicy: 'An toàn cho Offline & Co-op.',
    limitations: 'Tệp .translation nhị phân (PHashTranslation) đã biên dịch chưa dịch ngược trực tiếp.',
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
      '.strings, .properties, .vdf, .toml, .ini, .cfg, .lang/.loc, .txt',
      'Phụ đề .srt, .vtt, .ass/.ssa',
      'Gói .nw, .love, .asar & OCR ảnh UI có chữ (tùy chọn)',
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
