import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';

export type AntiCheatRiskLevel = 'safe' | 'caution' | 'blocked';

export type AntiCheatScanResult = {
  detected: boolean;
  systems: string[];
  evidence: string[];
  riskLevel: AntiCheatRiskLevel;
  summary: string;
};

type SignatureRule = {
  system: string;
  patterns: RegExp[];
};

const ANTI_CHEAT_RULES: SignatureRule[] = [
  {
    system: 'Easy Anti-Cheat (EAC)',
    patterns: [
      /^easyanticheat/i,
      /^start_protected_game\.exe$/i,
      /^eac_launcher/i,
      /^easyanticheat_x64\.dll$/i,
      /^easyanticheat_x86\.dll$/i,
      /^easyanticheat_eos_setup\.exe$/i,
    ],
  },
  {
    system: 'BattlEye',
    patterns: [
      /^battleye$/i,
      /^beclient_x64\.dll$/i,
      /^beclient\.dll$/i,
      /^beservice/i,
      /_be\.exe$/i,
    ],
  },
  {
    system: 'Riot Vanguard',
    patterns: [/^vanguard$/i, /^vgc\.exe$/i, /^vgk\.sys$/i],
  },
  {
    system: 'nProtect GameGuard',
    patterns: [/^gameguard$/i, /^npggnt\.des$/i, /^gameguard\.des$/i, /^gamemon\.des$/i],
  },
  {
    system: 'XIGNCODE3 / Wellbia',
    patterns: [/^xigncode$/i, /^x3\.xem$/i, /^xxd-0\.xem$/i, /^uncheater/i],
  },
  {
    system: 'Anti-Cheat Expert (ACE)',
    patterns: [/^ace-base\.sys$/i, /^sguard64\.exe$/i, /^anti-cheat expert$/i],
  },
  {
    system: 'Denuvo Anti-Cheat',
    patterns: [/^denuvo-anti-cheat/i, /^denuvo_anti_cheat/i],
  },
  {
    system: 'HoYoProtect',
    patterns: [/^mhyprot/i, /^hoyoprotect/i],
  },
  {
    system: 'RICOCHET Anti-Cheat',
    patterns: [/^randgrid\.sys$/i, /ricochet/i],
  },
  {
    system: 'EQU8 / PunkBuster',
    patterns: [/^equ8/i, /^pbsvc\.exe$/i, /^pbcl\.dll$/i],
  },
];

const SKIP_DIRS = new Set([
  'content',
  'paks',
  'assets',
  'streamingassets',
  'movies',
  'videos',
  'audio',
  'sound',
  'sounds',
  'music',
  'textures',
  'saves',
  'save',
  'logs',
  '.git',
  'node_modules',
]);

export async function scanAntiCheat(gamePath: string): Promise<AntiCheatScanResult> {
  if (!gamePath || !existsSync(gamePath)) {
    return {
      detected: false,
      systems: [],
      evidence: [],
      riskLevel: 'safe',
      summary: 'Chưa thể kiểm tra do thư mục game không tồn tại trên máy.',
    };
  }

  const foundSystems = new Set<string>();
  const evidence: string[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: gamePath, depth: 0 }];
  const maxDepth = 3;
  let scannedDirs = 0;

  while (queue.length > 0 && scannedDirs < 180) {
    const current = queue.shift();
    if (!current) break;
    scannedDirs += 1;

    let entries;
    try {
      entries = await readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const lower = entry.name.toLowerCase();
      const fullPath = join(current.dir, entry.name);
      const relPath = relative(gamePath, fullPath) || entry.name;

      for (const rule of ANTI_CHEAT_RULES) {
        if (rule.patterns.some((pattern) => pattern.test(lower))) {
          foundSystems.add(rule.system);
          if (evidence.length < 8 && !evidence.includes(relPath)) {
            evidence.push(relPath);
          }
        }
      }

      if (entry.isDirectory() && current.depth < maxDepth && !SKIP_DIRS.has(lower)) {
        queue.push({ dir: fullPath, depth: current.depth + 1 });
      }
    }
  }

  const systems = Array.from(foundSystems);
  if (systems.length > 0) {
    return {
      detected: true,
      systems,
      evidence,
      riskLevel: 'blocked',
      summary: `Phát hiện ${systems.join(', ')}. TUYỆT ĐỐI KHÔNG chép Proxy DLL (version.dll / dxgi.dll) và cần gỡ sạch bản Việt hóa trước khi vào chế độ Multiplayer để tránh bị chặn hoặc khóa tài khoản.`,
    };
  }

  return {
    detected: false,
    systems: [],
    evidence: [],
    riskLevel: 'safe',
    summary:
      'Không phát hiện tệp Anti-Cheat phổ biến (EAC, BattlEye, Vanguard...). Nếu game có chế độ Multiplayer kiểm tra toàn vẹn tệp, vẫn nên tắt Proxy DLL và gỡ Việt hóa khi đá Online.',
  };
}
