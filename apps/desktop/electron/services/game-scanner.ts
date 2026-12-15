import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { detectGame } from './game-detection';
import type { DetectGameOptions, GameDetectionResult } from './game-detection';

export type ScannedGameEntry = GameDetectionResult & {
  platform: 'Steam' | 'Epic Games' | 'Xbox / PC Game Pass';
};

async function scanSteamGames(): Promise<Array<{ path: string; platform: 'Steam' }>> {
  const steamRoots = [
    'C:\\Program Files (x86)\\Steam',
    'C:\\Program Files\\Steam',
    'D:\\Steam',
    'D:\\SteamLibrary',
    'E:\\Steam',
    'E:\\SteamLibrary',
  ];

  const libraryPaths = new Set<string>();

  for (const root of steamRoots) {
    const steamApps = join(root, 'steamapps');
    if (existsSync(steamApps)) {
      libraryPaths.add(steamApps);
    }

    const vdfPath = join(root, 'steamapps', 'libraryfolders.vdf');
    if (!existsSync(vdfPath)) continue;

    try {
      const vdfContent = await readFile(vdfPath, 'utf8');
      const matches = vdfContent.matchAll(/"path"\s+"([^"]+)"/g);
      for (const match of matches) {
        if (match[1]) {
          const libPath = join(match[1].replace(/\\\\/g, '\\'), 'steamapps');
          if (existsSync(libPath)) {
            libraryPaths.add(libPath);
          }
        }
      }
    } catch {
      continue;
    }
  }

  const found: Array<{ path: string; platform: 'Steam' }> = [];

  for (const libDir of libraryPaths) {
    try {
      const files = await readdir(libDir);
      for (const file of files) {
        if (!/^appmanifest_\d+\.acf$/i.test(file)) continue;
        // Bỏ qua Steamworks Common Redistributables (228980)
        if (file === 'appmanifest_228980.acf') continue;

        const content = await readFile(join(libDir, file), 'utf8');
        const installDirMatch = content.match(/"installdir"\s+"([^"]+)"/i);
        if (!installDirMatch?.[1]) continue;

        const gamePath = join(libDir, 'common', installDirMatch[1]);
        if (existsSync(gamePath)) {
          found.push({ path: gamePath, platform: 'Steam' });
        }
      }
    } catch {
      continue;
    }
  }

  return found;
}

async function scanEpicGames(): Promise<Array<{ path: string; platform: 'Epic Games' }>> {
  const manifestsDir = 'C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests';
  if (!existsSync(manifestsDir)) return [];

  const found: Array<{ path: string; platform: 'Epic Games' }> = [];
  try {
    const files = await readdir(manifestsDir);
    for (const file of files) {
      if (!file.toLowerCase().endsWith('.item')) continue;
      try {
        const content = await readFile(join(manifestsDir, file), 'utf8');
        const parsed = JSON.parse(content) as { InstallLocation?: string };
        if (parsed.InstallLocation && existsSync(parsed.InstallLocation)) {
          found.push({ path: parsed.InstallLocation, platform: 'Epic Games' });
        }
      } catch {
        continue;
      }
    }
  } catch {
    return [];
  }

  return found;
}

async function scanXboxGames(): Promise<Array<{ path: string; platform: 'Xbox / PC Game Pass' }>> {
  const roots = ['C:\\XboxGames', 'D:\\XboxGames', 'E:\\XboxGames', 'F:\\XboxGames'];
  const found: Array<{ path: string; platform: 'Xbox / PC Game Pass' }> = [];

  for (const root of roots) {
    if (!existsSync(root)) continue;
    try {
      const entries = await readdir(root, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const contentDir = join(root, entry.name, 'Content');
        const candidatePath = existsSync(contentDir) ? contentDir : join(root, entry.name);
        found.push({ path: candidatePath, platform: 'Xbox / PC Game Pass' });
      }
    } catch {
      continue;
    }
  }

  return found;
}

export async function scanInstalledGames(
  limit = 30,
  detectOptions?: DetectGameOptions,
): Promise<ScannedGameEntry[]> {
  const [steam, epic, xbox] = await Promise.all([
    scanSteamGames(),
    scanEpicGames(),
    scanXboxGames(),
  ]);

  const seen = new Set<string>();
  const combined = [...steam, ...epic, ...xbox];
  const results: ScannedGameEntry[] = [];

  for (const item of combined) {
    if (results.length >= limit) break;
    const normalized = item.path.replace(/[\\/]+$/, '').toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);

    try {
      const detected = await detectGame(item.path, detectOptions);
      results.push({
        ...detected,
        platform: item.platform,
      });
    } catch {
      continue;
    }
  }

  return results;
}
