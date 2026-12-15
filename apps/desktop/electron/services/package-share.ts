import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { resolveProjectsRoot } from './game-patcher';
import type { PackageManifest } from './game-patcher';

const execFileAsync = promisify(execFile);

export type ShareZipExportResult = {
  zipPath: string;
  fileName: string;
  includesBatchInstaller: boolean;
  containsProxyDll: boolean;
};

export type ImportedPackageResult = {
  packageId: string;
  packageName: string;
  packageDir: string;
  projectId: string;
  gameName: string;
  engine: string;
  version: string;
  filesWritten: string[];
  translatedCount: number;
  builtAt: string;
  containsProxyDll: boolean;
  importedFrom: string;
};

function escapePsSingleQuoted(value: string): string {
  return value.replace(/'/g, "''");
}

async function runPowerShellEncoded(script: string): Promise<string> {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    {
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    },
  );
  return stdout;
}

function hasProxyDllInManifest(manifest: PackageManifest): boolean {
  return manifest.files.some((f) => /(^|[\\/])(version|dxgi)\.dll$/i.test(f.gameRelative));
}

function buildReadmeTxt(manifest: PackageManifest, containsProxyDll: boolean): string {
  const lines = [
    '============================================================',
    `  GOI VIET HOA GAME: ${manifest.gameName}`,
    `  Phien ban: v${manifest.version} | Engine: ${manifest.engine}`,
    `  So dong da dich: ${manifest.translatedCount}`,
    '============================================================',
    '',
    'CACH 1: CAI DAT 1 CHAM (KHUYEN DUNG - KHONG CAN APP HOKAVH)',
    '1. Giai nen TOAN BO file .zip nay ra mot thu muc rieng (vi du Desktop).',
    '2. Bam dup chuot vao file "Cai_Viet_Hoa.bat".',
    '3. Chon thu muc cai dat game cua ban (vi du thu muc chua file .exe cua game).',
    '4. Script tu dong sao luu file goc vao ".hokavh_manual_backup" va chep ban Viet hoa vao game.',
    '5. Khi muon choi Multiplayer / Online hoac tra ve nguyen ban:',
    '   Bam dup "Go_Viet_Hoa.bat" -> chon lai thu muc game de go sach 100%.',
    '',
    'CACH 2: DUNG PHAN MEM HOKAVH (NEU BAN CUNG CAI HOKAVH)',
    '1. Mo HOKAVH -> vao muc "Cai dat ban Viet hoa".',
    '2. Bam "Nhap goi chia se (.zip)" va chon truc tiep file .zip nay.',
    '3. Bam "Cai ban Viet hoa vao game" hoac "Go ban Viet hoa" chi voi 1 nut bam.',
    '',
    'CACH 3: CHEN THU CONG',
    'Copy toan bo thu muc va tep BEN TRONG thu muc "payload\\" dan de vao thu muc goc cai game.',
    '',
  ];

  if (containsProxyDll) {
    lines.push(
      '!!! CANH BAO QUAN TRONG VE MULTIPLAYER / ANTI-CHEAT !!!',
      'Goi nay co chua Proxy DLL DirectX (version.dll / dxgi.dll).',
      'TUYET DOI KHONG cai vao game Multiplayer co Anti-Cheat (EAC, BattlEye, Vanguard...).',
      'Hay go ban Viet hoa bang Go_Viet_Hoa.bat truoc khi vao che do choi mang!',
      '',
    );
  } else {
    lines.push(
      'LUU Y MULTIPLAYER / CAP NHAT GAME:',
      'Neu game co che do Multiplayer kiem tra toan ven file, hay bam Go_Viet_Hoa.bat',
      'de tra ve nguyen ban truoc khi vao choi Online.',
      '',
    );
  }

  if (manifest.releaseNotes?.trim()) {
    lines.push('Ghi chu tu nguoi dich:', manifest.releaseNotes.trim(), '');
  }

  return '\uFEFF' + lines.join('\r\n');
}

function buildInstallBatchScript(): string {
  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    "$pkg = ([Environment]::GetEnvironmentVariable('HOKAVH_PKG_DIR')).TrimEnd('\\')",
    "$argGame = ([Environment]::GetEnvironmentVariable('HOKAVH_ARG_DIR')).Trim([char]34)",
    "$manifestPath = Join-Path $pkg 'hokapack-manifest.json'",
    "$payloadDir = Join-Path $pkg 'payload'",
    "if (!(Test-Path -LiteralPath $manifestPath) -or !(Test-Path -LiteralPath $payloadDir)) { Write-Host '[LOI] Khong tim thay payload hoac hokapack-manifest.json. Hay giai nen het file zip truoc khi chay!' -ForegroundColor Red; exit 1 }",
    "$manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json",
    "Write-Host ('=== HOKAVH: Cai dat Viet hoa cho ' + $manifest.gameName + ' (v' + $manifest.version + ') ===') -ForegroundColor Cyan",
    '$gameDir = $argGame',
    "if ([string]::IsNullOrWhiteSpace($gameDir) -or !(Test-Path -LiteralPath $gameDir)) {",
    '  try {',
    '    Add-Type -AssemblyName System.Windows.Forms',
    '    $dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
    "    $dlg.Description = 'Chon thu muc cai dat goc cua game: ' + $manifest.gameName",
    '    $dlg.ShowNewFolderButton = $false',
    "    if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $gameDir = $dlg.SelectedPath }",
    '  } catch {}',
    '}',
    "if ([string]::IsNullOrWhiteSpace($gameDir)) { $gameDir = Read-Host 'Nhap duong dan thu muc cai dat game' }",
    "if ([string]::IsNullOrWhiteSpace($gameDir) -or !(Test-Path -LiteralPath $gameDir)) { Write-Host 'Da huy hoac thu muc khong ton tai.' -ForegroundColor Yellow; exit 1 }",
    "$hasProxy = $false",
    "foreach ($f in $manifest.files) { if ($f.gameRelative -match '(^|[\\\\/])(version|dxgi)\\.dll$') { $hasProxy = $true } }",
    'if ($hasProxy) {',
    "  $acFound = Get-ChildItem -LiteralPath $gameDir -Recurse -Depth 2 -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^(EasyAntiCheat|BattlEye|Start_Protected_Game\\.exe|vgc\\.exe|GameGuard|mhyprot)' } | Select-Object -First 1",
    '  if ($acFound) {',
    "    Write-Host ('[CHAN AN TOAN] Phat hien Anti-Cheat (' + $acFound.Name + ')! Khong the cai Proxy DLL DirectX de tranh bi khoa tai khoan.') -ForegroundColor Red",
    '    exit 1',
    '  }',
    '}',
    "$backupRoot = Join-Path $gameDir '.hokavh_manual_backup'",
    "$backupFilesDir = Join-Path $backupRoot 'files'",
    '$receiptItems = @()',
    'foreach ($f in $manifest.files) {',
    "  $rel = ($f.gameRelative -replace '/', '\\')",
    "  $pkgRel = ($f.packageRelative -replace '/', '\\')",
    '  $src = Join-Path $payloadDir $pkgRel',
    '  $dst = Join-Path $gameDir $rel',
    '  if (!(Test-Path -LiteralPath $src)) { continue }',
    "  if ($f.mode -eq 'replace' -and (Test-Path -LiteralPath $dst)) {",
    '    $bk = Join-Path $backupFilesDir $rel',
    '    $bkParent = Split-Path -Parent $bk',
    '    if (!(Test-Path -LiteralPath $bkParent)) { New-Item -ItemType Directory -Force -Path $bkParent | Out-Null }',
    '    if (!(Test-Path -LiteralPath $bk)) { Copy-Item -LiteralPath $dst -Destination $bk -Force }',
    '  }',
    '  $dstParent = Split-Path -Parent $dst',
    '  if (!(Test-Path -LiteralPath $dstParent)) { New-Item -ItemType Directory -Force -Path $dstParent | Out-Null }',
    '  Copy-Item -LiteralPath $src -Destination $dst -Force',
    '  $receiptItems += [ordered]@{ gameRelative = $f.gameRelative; mode = $f.mode }',
    '}',
    "$receipt = [ordered]@{ installedAt = (Get-Date).ToString('o'); packageId = $manifest.packageId; packageName = $manifest.packageName; backupFolderPath = $backupRoot; installedFiles = $receiptItems }",
    "$receiptPath = Join-Path $gameDir '.hokavh-installed.json'",
    '($receipt | ConvertTo-Json -Depth 6) | Set-Content -LiteralPath $receiptPath -Encoding UTF8',
    "Write-Host ('[THANH CONG] Da cai ' + $receiptItems.Count + ' tep Viet hoa vao: ' + $gameDir) -ForegroundColor Green",
    "Write-Host 'Khi can choi Multiplayer, hay chay Go_Viet_Hoa.bat de tra game ve nguyen ban.' -ForegroundColor Cyan",
  ].join('; ');

  return [
    '@echo off',
    'chcp 65001 >nul',
    'title HOKAVH - Cai dat ban Viet hoa',
    'set "HOKAVH_PKG_DIR=%~dp0"',
    'set "HOKAVH_ARG_DIR=%~1"',
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "${psScript}"`,
    'echo.',
    'pause',
    '',
  ].join('\r\n');
}

function buildUninstallBatchScript(): string {
  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    "$pkg = ([Environment]::GetEnvironmentVariable('HOKAVH_PKG_DIR')).TrimEnd('\\')",
    "$argGame = ([Environment]::GetEnvironmentVariable('HOKAVH_ARG_DIR')).Trim([char]34)",
    '$gameDir = $argGame',
    "if ([string]::IsNullOrWhiteSpace($gameDir) -and (Test-Path -LiteralPath (Join-Path $pkg '.hokavh-installed.json'))) { $gameDir = $pkg }",
    "if ([string]::IsNullOrWhiteSpace($gameDir) -or !(Test-Path -LiteralPath $gameDir)) {",
    '  try {',
    '    Add-Type -AssemblyName System.Windows.Forms',
    '    $dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
    "    $dlg.Description = 'Chon thu muc cai dat game can GO ban Viet hoa'",
    '    $dlg.ShowNewFolderButton = $false',
    "    if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $gameDir = $dlg.SelectedPath }",
    '  } catch {}',
    '}',
    "if ([string]::IsNullOrWhiteSpace($gameDir)) { $gameDir = Read-Host 'Nhap duong dan thu muc cai dat game' }",
    "$receiptPath = Join-Path $gameDir '.hokavh-installed.json'",
    "if (!(Test-Path -LiteralPath $receiptPath)) { Write-Host '[THONG BAO] Thu muc nay chua co dau vet cai dat tu HOKAVH (.hokavh-installed.json).' -ForegroundColor Yellow; exit 0 }",
    '$receipt = Get-Content -LiteralPath $receiptPath -Raw -Encoding UTF8 | ConvertFrom-Json',
    '$count = 0',
    'foreach ($item in $receipt.installedFiles) {',
    "  $rel = ($item.gameRelative -replace '/', '\\')",
    '  $target = Join-Path $gameDir $rel',
    "  if ($item.mode -eq 'add' -and (Test-Path -LiteralPath $target)) { Remove-Item -LiteralPath $target -Force; $count++ }",
    '}',
    "if ($receipt.backupFolderPath -and (Test-Path -LiteralPath (Join-Path $receipt.backupFolderPath 'files'))) {",
    "  $bkRoot = Join-Path $receipt.backupFolderPath 'files'",
    '  foreach ($item in $receipt.installedFiles) {',
    "    if ($item.mode -eq 'replace') {",
    "      $rel = ($item.gameRelative -replace '/', '\\')",
    '      $bkFile = Join-Path $bkRoot $rel',
    '      $target = Join-Path $gameDir $rel',
    '      if (Test-Path -LiteralPath $bkFile) { Copy-Item -LiteralPath $bkFile -Destination $target -Force; $count++ }',
    '    }',
    '  }',
    '}',
    "$renpyTl = Join-Path $gameDir 'game\\tl\\vietnamese'",
    'if (Test-Path -LiteralPath $renpyTl) {',
    "  $left = Get-ChildItem -LiteralPath $renpyTl -Recurse -File -ErrorAction SilentlyContinue",
    '  if (!$left) { Remove-Item -LiteralPath $renpyTl -Recurse -Force -ErrorAction SilentlyContinue }',
    '}',
    'Remove-Item -LiteralPath $receiptPath -Force -ErrorAction SilentlyContinue',
    "if ($receipt.backupFolderPath -and ($receipt.backupFolderPath -like '*.hokavh_manual_backup') -and (Test-Path -LiteralPath $receipt.backupFolderPath)) { Remove-Item -LiteralPath $receipt.backupFolderPath -Recurse -Force -ErrorAction SilentlyContinue }",
    "Write-Host ('[THANH CONG] Da go sach ' + $count + ' tep Viet hoa. Game da ve nguyen ban de choi Multiplayer!') -ForegroundColor Green",
  ].join('; ');

  return [
    '@echo off',
    'chcp 65001 >nul',
    'title HOKAVH - Go ban Viet hoa',
    'set "HOKAVH_PKG_DIR=%~dp0"',
    'set "HOKAVH_ARG_DIR=%~1"',
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "${psScript}"`,
    'echo.',
    'pause',
    '',
  ].join('\r\n');
}

async function copyRecursive(srcDir: string, destDir: string): Promise<void> {
  await mkdir(destDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const src = join(srcDir, entry.name);
    const dest = join(destDir, entry.name);
    if (entry.isDirectory()) {
      await copyRecursive(src, dest);
    } else if (entry.isFile()) {
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(src, dest);
    }
  }
}

export async function exportShareableZip(params: {
  packageDir: string;
  targetZipPath: string;
}): Promise<ShareZipExportResult> {
  const manifestPath = join(params.packageDir, 'hokapack-manifest.json');
  const payloadDir = join(params.packageDir, 'payload');

  if (!existsSync(manifestPath) || !existsSync(payloadDir)) {
    throw new Error('Không tìm thấy gói Việt hóa đã đóng gói để nén chia sẻ.');
  }

  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as PackageManifest;
  const containsProxyDll = hasProxyDllInManifest(manifest);

  const stageDir = join(dirname(params.packageDir), `_share_stage_${manifest.packageId}`);
  await rm(stageDir, { recursive: true, force: true });
  await mkdir(stageDir, { recursive: true });

  try {
    await copyFile(manifestPath, join(stageDir, 'hokapack-manifest.json'));
    await copyRecursive(payloadDir, join(stageDir, 'payload'));
    await writeFile(
      join(stageDir, 'HUONG_DAN_CAI_DAT.txt'),
      buildReadmeTxt(manifest, containsProxyDll),
      'utf8',
    );
    await writeFile(join(stageDir, 'Cai_Viet_Hoa.bat'), buildInstallBatchScript(), 'utf8');
    await writeFile(join(stageDir, 'Go_Viet_Hoa.bat'), buildUninstallBatchScript(), 'utf8');

    await mkdir(dirname(params.targetZipPath), { recursive: true });
    if (existsSync(params.targetZipPath)) {
      await rm(params.targetZipPath, { force: true });
    }

    const ps = [
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      `[System.IO.Compression.ZipFile]::CreateFromDirectory('${escapePsSingleQuoted(stageDir)}', '${escapePsSingleQuoted(params.targetZipPath)}', [System.IO.Compression.CompressionLevel]::Optimal, $false)`,
    ].join('; ');

    await runPowerShellEncoded(ps);

    return {
      zipPath: params.targetZipPath,
      fileName: basename(params.targetZipPath),
      includesBatchInstaller: true,
      containsProxyDll,
    };
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function locatePackageRoot(extractedDir: string): Promise<string | null> {
  if (
    existsSync(join(extractedDir, 'hokapack-manifest.json')) &&
    existsSync(join(extractedDir, 'payload'))
  ) {
    return extractedDir;
  }

  const children = await readdir(extractedDir, { withFileTypes: true });
  for (const child of children) {
    if (!child.isDirectory()) continue;
    const candidate = join(extractedDir, child.name);
    if (
      existsSync(join(candidate, 'hokapack-manifest.json')) &&
      existsSync(join(candidate, 'payload'))
    ) {
      return candidate;
    }
  }

  return null;
}

export async function importShareablePackage(params: {
  sourceFilePath: string;
  projectsDir: string;
}): Promise<ImportedPackageResult> {
  if (!existsSync(params.sourceFilePath)) {
    throw new Error('Tệp gói Việt hóa đã chọn không tồn tại.');
  }

  const rootDir = resolveProjectsRoot(params.projectsDir);
  const importedRoot = join(rootDir, 'imported-packages');
  await mkdir(importedRoot, { recursive: true });

  const lower = params.sourceFilePath.toLowerCase();
  let manifestSourceRoot: string;
  let tempExtractDir: string | null = null;

  try {
    if (lower.endsWith('.zip') || lower.endsWith('.hokapack')) {
      tempExtractDir = join(importedRoot, `_tmp_extract_${Date.now()}`);
      await mkdir(tempExtractDir, { recursive: true });
      const ps = [
        'Add-Type -AssemblyName System.IO.Compression.FileSystem',
        `[System.IO.Compression.ZipFile]::ExtractToDirectory('${escapePsSingleQuoted(params.sourceFilePath)}', '${escapePsSingleQuoted(tempExtractDir)}')`,
      ].join('; ');
      await runPowerShellEncoded(ps);

      const located = await locatePackageRoot(tempExtractDir);
      if (!located) {
        throw new Error(
          'File nén không đúng chuẩn gói HOKAVH (thiếu hokapack-manifest.json hoặc thư mục payload).',
        );
      }
      manifestSourceRoot = located;
    } else if (basename(lower) === 'hokapack-manifest.json') {
      manifestSourceRoot = dirname(params.sourceFilePath);
      if (!existsSync(join(manifestSourceRoot, 'payload'))) {
        throw new Error('Thư mục chứa hokapack-manifest.json đang thiếu thư mục payload/.');
      }
    } else {
      throw new Error('Hãy chọn tệp gói chia sẻ .zip (hoặc tệp hokapack-manifest.json).');
    }

    const manifest = JSON.parse(
      await readFile(join(manifestSourceRoot, 'hokapack-manifest.json'), 'utf8'),
    ) as PackageManifest;

    const safePkgId =
      (manifest.packageId || `imported-${Date.now()}`).replace(/[^a-zA-Z0-9._-]+/g, '-') ||
      `imported-${Date.now()}`;
    const finalPackageDir = join(importedRoot, safePkgId);
    await rm(finalPackageDir, { recursive: true, force: true });
    await copyRecursive(manifestSourceRoot, finalPackageDir);

    return {
      packageId: manifest.packageId || safePkgId,
      packageName: manifest.packageName || `${safePkgId}.hokapack`,
      packageDir: finalPackageDir,
      projectId: manifest.projectId || 'imported',
      gameName: manifest.gameName || 'Game chưa rõ tên',
      engine: manifest.engine || 'Khác',
      version: manifest.version || '1.0.0',
      filesWritten: (manifest.files ?? []).map((f) => f.gameRelative),
      translatedCount: manifest.translatedCount ?? 0,
      builtAt: manifest.builtAt || new Date().toISOString(),
      containsProxyDll: hasProxyDllInManifest(manifest),
      importedFrom: params.sourceFilePath,
    };
  } finally {
    if (tempExtractDir) {
      await rm(tempExtractDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
