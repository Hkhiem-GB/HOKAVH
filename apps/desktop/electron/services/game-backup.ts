import { app } from 'electron';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';

export type RealBackupResult = {
  backupFolderPath: string;
  copiedFilesCount: number;
  sizeLabel: string;
};

type BackupManifest = {
  gameName: string;
  gamePath: string;
  createdAt: string;
  files: Array<{ relativePath: string }>;
};

const MAX_TOTAL_BACKUP_BYTES = 150 * 1024 * 1024;
const TARGET_EXTENSIONS = new Set([
  '.rpy',
  '.json',
  '.po',
  '.ini',
  '.txt',
  '.csv',
  '.ttf',
  '.otf',
  '.locres',
]);

function resolveBackupsRoot(backupsDir: string): string {
  const trimmed = backupsDir.trim();
  if (trimmed && isAbsolute(trimmed)) {
    return trimmed;
  }
  if (trimmed.toLowerCase().startsWith('documents\\') || trimmed.toLowerCase().startsWith('documents/')) {
    const rest = trimmed.slice('documents/'.length);
    return join(app.getPath('documents'), rest);
  }
  return join(app.getPath('documents'), 'HOKAVH', 'Backups');
}

async function collectBackupCandidates(
  dir: string,
  depth = 0,
): Promise<Array<{ fullPath: string; size: number }>> {
  if (depth > 3) return [];
  let items;
  try {
    items = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const collected: Array<{ fullPath: string; size: number }> = [];
  for (const item of items) {
    const fullPath = join(dir, item.name);
    if (item.isDirectory()) {
      const lower = item.name.toLowerCase();
      if (lower === 'node_modules' || lower === '.git' || lower === 'saves') continue;
      collected.push(...(await collectBackupCandidates(fullPath, depth + 1)));
    } else if (item.isFile()) {
      const dotIdx = item.name.lastIndexOf('.');
      const ext = dotIdx >= 0 ? item.name.slice(dotIdx).toLowerCase() : '';
      if (!TARGET_EXTENSIONS.has(ext)) continue;
      try {
        const info = await stat(fullPath);
        if (info.size > 0 && info.size <= 25 * 1024 * 1024) {
          collected.push({ fullPath, size: info.size });
        }
      } catch {
        continue;
      }
    }
    if (collected.length >= 400) break;
  }
  return collected;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function createGameBackup(params: {
  gameName: string;
  gamePath: string;
  backupsDir: string;
}): Promise<RealBackupResult> {
  if (!existsSync(params.gamePath)) {
    throw new Error('Thư mục cài đặt game không tồn tại trên máy.');
  }

  const backupsRoot = resolveBackupsRoot(params.backupsDir);
  const safeName =
    params.gameName
      .toLowerCase()
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-|-$/g, '') || basename(params.gamePath);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFolderPath = join(backupsRoot, `${safeName}-${stamp}`);

  await mkdir(backupFolderPath, { recursive: true });

  const candidates = await collectBackupCandidates(params.gamePath);
  const manifestFiles: Array<{ relativePath: string }> = [];
  let totalBytes = 0;

  for (const candidate of candidates) {
    if (totalBytes + candidate.size > MAX_TOTAL_BACKUP_BYTES) break;
    const rel = relative(params.gamePath, candidate.fullPath);
    const dest = join(backupFolderPath, 'files', rel);
    await mkdir(dirname(dest), { recursive: true });
    await copyFile(candidate.fullPath, dest);
    manifestFiles.push({ relativePath: rel });
    totalBytes += candidate.size;
  }

  const manifest: BackupManifest = {
    gameName: params.gameName,
    gamePath: params.gamePath,
    createdAt: new Date().toISOString(),
    files: manifestFiles,
  };

  await writeFile(join(backupFolderPath, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

  return {
    backupFolderPath,
    copiedFilesCount: manifestFiles.length,
    sizeLabel:
      manifestFiles.length > 0
        ? `${manifestFiles.length} tệp (${formatBytes(totalBytes)})`
        : 'Đã lưu điểm khôi phục (0 tệp văn bản rời)',
  };
}

/**
 * Sao lưu chính xác danh sách tệp sẽ bị thay thế (mode === 'replace') trước khi cài đặt,
 * bất kể phần mở rộng hoặc dung lượng (không bị bỏ sót .pak/.assets/.pck/.nw/.png).
 */
export async function backupExactFiles(params: {
  gameName: string;
  gamePath: string;
  relativeFiles: string[];
  backupsDir: string;
}): Promise<RealBackupResult> {
  if (!existsSync(params.gamePath)) {
    throw new Error('Thư mục cài đặt game không tồn tại trên máy.');
  }

  const backupsRoot = resolveBackupsRoot(params.backupsDir);
  const safeName =
    params.gameName
      .toLowerCase()
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-|-$/g, '') || basename(params.gamePath);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFolderPath = join(backupsRoot, `${safeName}-${stamp}`);

  await mkdir(backupFolderPath, { recursive: true });

  const uniqueRel = Array.from(
    new Set(params.relativeFiles.map((f) => f.replace(/\\/g, '/').replace(/^\/+/, ''))),
  );
  const manifestFiles: Array<{ relativePath: string }> = [];
  let totalBytes = 0;

  for (const rel of uniqueRel) {
    if (!rel) continue;
    const src = join(params.gamePath, rel);
    if (!existsSync(src)) continue;
    try {
      const info = await stat(src);
      if (!info.isFile()) continue;
      const dest = join(backupFolderPath, 'files', rel);
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(src, dest);
      manifestFiles.push({ relativePath: rel });
      totalBytes += info.size;
    } catch {
      continue;
    }
  }

  const manifest: BackupManifest = {
    gameName: params.gameName,
    gamePath: params.gamePath,
    createdAt: new Date().toISOString(),
    files: manifestFiles,
  };

  await writeFile(join(backupFolderPath, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

  return {
    backupFolderPath,
    copiedFilesCount: manifestFiles.length,
    sizeLabel:
      manifestFiles.length > 0
        ? `${manifestFiles.length} tệp gốc được thay thế (${formatBytes(totalBytes)})`
        : 'Điểm khôi phục chế độ thêm mới (không ghi đè tệp gốc)',
  };
}

export async function restoreGameBackup(params: {
  backupFolderPath: string;
}): Promise<{ restoredFilesCount: number }> {
  const manifestPath = join(params.backupFolderPath, 'manifest.json');
  if (!existsSync(manifestPath)) {
    throw new Error('Không tìm thấy tệp manifest.json trong thư mục sao lưu.');
  }

  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as BackupManifest;
  let restoredFilesCount = 0;

  for (const fileItem of manifest.files) {
    const src = join(params.backupFolderPath, 'files', fileItem.relativePath);
    const dest = join(manifest.gamePath, fileItem.relativePath);
    if (!existsSync(src)) continue;
    await mkdir(dirname(dest), { recursive: true });
    await copyFile(src, dest);
    restoredFilesCount += 1;
  }

  return { restoredFilesCount };
}
