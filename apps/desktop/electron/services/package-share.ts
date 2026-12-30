import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { resolveProjectsRoot } from './game-patcher';
import type { PackageManifest } from './game-patcher';
import {
  createZipFromDirectory,
  extractZipWithPassword,
  inspectZipEncryption,
} from './zip-archive';

const execFileAsync = promisify(execFile);

export type ShareZipExportResult = {
  zipPath: string;
  fileName: string;
  includesBatchInstaller: boolean;
  containsProxyDll: boolean;
  isPasswordProtected: boolean;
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
  needsPassword?: boolean;
  wrongPassword?: boolean;
  usesAes?: boolean;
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

function buildShareBatchGuiScript(mode: 'install' | 'uninstall'): string {
  const isInstall = mode === 'install';
  const titleBarLabel = isInstall ? 'Cài đặt bản Việt hóa' : 'Gỡ bản Việt hóa';
  const primaryBtnLabel = isInstall ? 'Cài đặt' : 'Gỡ Việt hóa';

  const psScript = String.raw`$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$scriptPath = [Environment]::GetEnvironmentVariable('HOKAVH_BAT_PATH')
$rawPkg = [Environment]::GetEnvironmentVariable('HOKAVH_PKG_DIR')
$pkg = if ($rawPkg) { $rawPkg.TrimEnd('\') } elseif ($scriptPath) { Split-Path -Parent $scriptPath } else { (Get-Location).Path }
$rawArg = [Environment]::GetEnvironmentVariable('HOKAVH_ARG_DIR')
$argGame = if ($rawArg) { $rawArg.Trim([char]34).Trim() } else { '' }
$modeName = '${mode}'

$manifestPath = Join-Path $pkg 'hokapack-manifest.json'
$payloadDir = Join-Path $pkg 'payload'
$manifest = $null

if ($modeName -eq 'install') {
  if (!(Test-Path -LiteralPath $manifestPath) -or !(Test-Path -LiteralPath $payloadDir)) {
    [System.Windows.Forms.MessageBox]::Show(
      "Không tìm thấy hokapack-manifest.json hoặc thư mục payload.$([Environment]::NewLine)Vui lòng giải nén TOÀN BỘ file .zip ra một thư mục trước khi mở Cai_Viet_Hoa.bat.",
      'HOKAVH - Thiếu dữ liệu gói',
      [System.Windows.Forms.MessageBoxButtons]::OK,
      [System.Windows.Forms.MessageBoxIcon]::Error
    ) | Out-Null
    exit 1
  }
  $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
} elseif (Test-Path -LiteralPath $manifestPath) {
  try { $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch {}
}

$gameTitle = if ($manifest -and $manifest.gameName) { [string]$manifest.gameName } else { 'Trò chơi PC' }
$metaSummary = if ($manifest) {
  "Phiên bản v$($manifest.version) · $($manifest.engine) · $($manifest.files.Count) tệp tài nguyên"
} else {
  'Khôi phục nguyên bản tệp gốc từ bản sao lưu .hokavh_manual_backup'
}

# --- Palette màu giao diện tối HOKAVH ---
$bgForm = [System.Drawing.Color]::FromArgb(19, 22, 30)
$bgHeader = [System.Drawing.Color]::FromArgb(24, 28, 38)
$bgInput = [System.Drawing.Color]::FromArgb(13, 16, 23)
$borderCol = [System.Drawing.Color]::FromArgb(47, 54, 72)
$accentRed = [System.Drawing.Color]::FromArgb(229, 72, 77)
$textMain = [System.Drawing.Color]::FromArgb(243, 244, 246)
$textMuted = [System.Drawing.Color]::FromArgb(156, 163, 175)
$btnGray = [System.Drawing.Color]::FromArgb(39, 45, 61)
$btnGrayHover = [System.Drawing.Color]::FromArgb(54, 62, 84)
$btnCancel = [System.Drawing.Color]::FromArgb(220, 38, 38)
$btnCancelHover = [System.Drawing.Color]::FromArgb(239, 68, 68)
$btnBlue = [System.Drawing.Color]::FromArgb(37, 99, 235)
$btnBlueHover = [System.Drawing.Color]::FromArgb(59, 130, 246)
$btnGreen = [System.Drawing.Color]::FromArgb(22, 163, 74)

$form = New-Object System.Windows.Forms.Form
$form.Text = "HOKAVH — ${titleBarLabel}"
$form.Size = New-Object System.Drawing.Size(560, 272)
$form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
$form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
$form.BackColor = $bgForm
$form.ForeColor = $textMain
$form.Font = New-Object System.Drawing.Font('Segoe UI', 9.5)
$form.TopMost = $false

$form.Add_Paint({
  param($s, $e)
  $g = $e.Graphics
  $pen = New-Object System.Drawing.Pen($borderCol, 1)
  $g.DrawRectangle($pen, 0, 0, $s.Width - 1, $s.Height - 1)
  $pen.Dispose()
  $brush = New-Object System.Drawing.SolidBrush($accentRed)
  $g.FillRectangle($brush, 1, 1, $s.Width - 2, 3)
  $brush.Dispose()
})

# Header kéo thả cửa sổ
$headerPanel = New-Object System.Windows.Forms.Panel
$headerPanel.Location = New-Object System.Drawing.Point(1, 4)
$headerPanel.Size = New-Object System.Drawing.Size(558, 56)
$headerPanel.BackColor = $bgHeader
$form.Controls.Add($headerPanel)

$script:dragging = $false
$script:dragStart = [System.Drawing.Point]::Empty
$onMouseDown = {
  param($s, $e)
  if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {
    $script:dragging = $true
    $script:dragStart = $e.Location
  }
}
$onMouseMove = {
  param($s, $e)
  if ($script:dragging) {
    $p = $form.PointToScreen($e.Location)
    $form.Location = New-Object System.Drawing.Point(($p.X - $script:dragStart.X), ($p.Y - $script:dragStart.Y))
  }
}
$onMouseUp = { $script:dragging = $false }
$headerPanel.Add_MouseDown($onMouseDown)
$headerPanel.Add_MouseMove($onMouseMove)
$headerPanel.Add_MouseUp($onMouseUp)

$badgeLbl = New-Object System.Windows.Forms.Label
$badgeLbl.Text = 'HOKAVH'
$badgeLbl.Location = New-Object System.Drawing.Point(18, 12)
$badgeLbl.Size = New-Object System.Drawing.Size(66, 20)
$badgeLbl.TextAlign = [System.Drawing.ContentAlignment]::MiddleCenter
$badgeLbl.BackColor = $accentRed
$badgeLbl.ForeColor = [System.Drawing.Color]::White
$badgeLbl.Font = New-Object System.Drawing.Font('Segoe UI', 8, [System.Drawing.FontStyle]::Bold)
$headerPanel.Controls.Add($badgeLbl)

$titleLbl = New-Object System.Windows.Forms.Label
$titleLbl.Text = "${titleBarLabel}: $gameTitle"
$titleLbl.Location = New-Object System.Drawing.Point(94, 10)
$titleLbl.Size = New-Object System.Drawing.Size(418, 22)
$titleLbl.ForeColor = $textMain
$titleLbl.Font = New-Object System.Drawing.Font('Segoe UI', 10.5, [System.Drawing.FontStyle]::Bold)
$titleLbl.Add_MouseDown($onMouseDown)
$titleLbl.Add_MouseMove($onMouseMove)
$titleLbl.Add_MouseUp($onMouseUp)
$headerPanel.Controls.Add($titleLbl)

$subLbl = New-Object System.Windows.Forms.Label
$subLbl.Text = $metaSummary
$subLbl.Location = New-Object System.Drawing.Point(18, 35)
$subLbl.Size = New-Object System.Drawing.Size(496, 17)
$subLbl.ForeColor = $textMuted
$subLbl.Font = New-Object System.Drawing.Font('Segoe UI', 8.5)
$subLbl.Add_MouseDown($onMouseDown)
$subLbl.Add_MouseMove($onMouseMove)
$subLbl.Add_MouseUp($onMouseUp)
$headerPanel.Controls.Add($subLbl)

$closeBtn = New-Object System.Windows.Forms.Button
$closeBtn.Text = '✕'
$closeBtn.Location = New-Object System.Drawing.Point(520, 10)
$closeBtn.Size = New-Object System.Drawing.Size(28, 26)
$closeBtn.FlatStyle = [System.Windows.Forms.FlatStyle]::Flat
$closeBtn.FlatAppearance.BorderSize = 0
$closeBtn.BackColor = $bgHeader
$closeBtn.ForeColor = $textMuted
$closeBtn.Cursor = [System.Windows.Forms.Cursors]::Hand
$closeBtn.Add_MouseEnter({ $closeBtn.ForeColor = [System.Drawing.Color]::White; $closeBtn.BackColor = $btnCancel })
$closeBtn.Add_MouseLeave({ $closeBtn.ForeColor = $textMuted; $closeBtn.BackColor = $bgHeader })
$closeBtn.Add_Click({ $script:cancelRequested = $true; $form.Close() })
$headerPanel.Controls.Add($closeBtn)

# Khối chọn đường dẫn thư mục game
$pathLbl = New-Object System.Windows.Forms.Label
$pathLbl.Text = 'Đường dẫn thư mục gốc của game (chứa tệp .exe):'
$pathLbl.Location = New-Object System.Drawing.Point(20, 74)
$pathLbl.Size = New-Object System.Drawing.Size(520, 19)
$pathLbl.ForeColor = $textMuted
$pathLbl.Font = New-Object System.Drawing.Font('Segoe UI', 8.8)
$form.Controls.Add($pathLbl)

$inputWrap = New-Object System.Windows.Forms.Panel
$inputWrap.Location = New-Object System.Drawing.Point(20, 97)
$inputWrap.Size = New-Object System.Drawing.Size(422, 34)
$inputWrap.BackColor = $bgInput
$inputWrap.Add_Paint({
  param($s, $e)
  $p = New-Object System.Drawing.Pen($borderCol, 1)
  $e.Graphics.DrawRectangle($p, 0, 0, $s.Width - 1, $s.Height - 1)
  $p.Dispose()
})
$form.Controls.Add($inputWrap)

$txtPath = New-Object System.Windows.Forms.TextBox
$txtPath.Location = New-Object System.Drawing.Point(10, 8)
$txtPath.Size = New-Object System.Drawing.Size(402, 20)
$txtPath.BorderStyle = [System.Windows.Forms.BorderStyle]::None
$txtPath.BackColor = $bgInput
$txtPath.ForeColor = $textMain
$txtPath.Font = New-Object System.Drawing.Font('Segoe UI', 9.5)
if ($argGame) {
  $txtPath.Text = $argGame
} elseif ($modeName -eq 'uninstall' -and (Test-Path -LiteralPath (Join-Path $pkg '.hokavh-installed.json'))) {
  $txtPath.Text = $pkg
}
$inputWrap.Controls.Add($txtPath)

$btnBrowse = New-Object System.Windows.Forms.Button
$btnBrowse.Text = 'Browse...'
$btnBrowse.Location = New-Object System.Drawing.Point(450, 97)
$btnBrowse.Size = New-Object System.Drawing.Size(90, 34)
$btnBrowse.FlatStyle = [System.Windows.Forms.FlatStyle]::Flat
$btnBrowse.FlatAppearance.BorderColor = $borderCol
$btnBrowse.FlatAppearance.BorderSize = 1
$btnBrowse.BackColor = $btnGray
$btnBrowse.ForeColor = $textMain
$btnBrowse.Font = New-Object System.Drawing.Font('Segoe UI', 9, [System.Drawing.FontStyle]::Bold)
$btnBrowse.Cursor = [System.Windows.Forms.Cursors]::Hand
$btnBrowse.Add_MouseEnter({ $btnBrowse.BackColor = $btnGrayHover })
$btnBrowse.Add_MouseLeave({ $btnBrowse.BackColor = $btnGray })
$form.Controls.Add($btnBrowse)

# Thanh tiến trình tự vẽ (bo sắc nét theo theme tối)
$script:progressPct = 0
$script:progressColor = $btnBlue
$progressBox = New-Object System.Windows.Forms.Panel
$progressBox.Location = New-Object System.Drawing.Point(20, 152)
$progressBox.Size = New-Object System.Drawing.Size(520, 26)
$progressBox.BackColor = $bgInput
$progressBox.Add_Paint({
  param($s, $e)
  $g = $e.Graphics
  $p = New-Object System.Drawing.Pen($borderCol, 1)
  $g.DrawRectangle($p, 0, 0, $s.Width - 1, $s.Height - 1)
  $p.Dispose()
  $pct = [Math]::Max(0, [Math]::Min(100, $script:progressPct))
  if ($pct -gt 0) {
    $fillW = [int][Math]::Round((($s.Width - 4) * $pct) / 100.0)
    if ($fillW -gt 0) {
      $b = New-Object System.Drawing.SolidBrush($script:progressColor)
      $g.FillRectangle($b, 2, 2, $fillW, $s.Height - 4)
      $b.Dispose()
    }
  }
})
$form.Controls.Add($progressBox)

$pctLbl = New-Object System.Windows.Forms.Label
$pctLbl.Text = '0%'
$pctLbl.Location = New-Object System.Drawing.Point(20, 184)
$pctLbl.Size = New-Object System.Drawing.Size(52, 20)
$pctLbl.ForeColor = $textMain
$pctLbl.Font = New-Object System.Drawing.Font('Segoe UI', 9.5, [System.Drawing.FontStyle]::Bold)
$form.Controls.Add($pctLbl)

$statusLbl = New-Object System.Windows.Forms.Label
$statusLbl.Text = if ($modeName -eq 'install') { 'Chọn thư mục game rồi bấm Cài đặt.' } else { 'Chọn thư mục đã cài Việt hóa rồi bấm Gỡ Việt hóa.' }
$statusLbl.Location = New-Object System.Drawing.Point(74, 185)
$statusLbl.Size = New-Object System.Drawing.Size(466, 19)
$statusLbl.ForeColor = $textMuted
$statusLbl.Font = New-Object System.Drawing.Font('Segoe UI', 8.8)
$form.Controls.Add($statusLbl)

# Hai nút hành động Huỷ / Cài đặt (hoặc Gỡ Việt hóa)
$btnCancelUI = New-Object System.Windows.Forms.Button
$btnCancelUI.Text = 'Huỷ'
$btnCancelUI.Location = New-Object System.Drawing.Point(344, 218)
$btnCancelUI.Size = New-Object System.Drawing.Size(92, 36)
$btnCancelUI.FlatStyle = [System.Windows.Forms.FlatStyle]::Flat
$btnCancelUI.FlatAppearance.BorderSize = 0
$btnCancelUI.BackColor = $btnCancel
$btnCancelUI.ForeColor = [System.Drawing.Color]::White
$btnCancelUI.Font = New-Object System.Drawing.Font('Segoe UI', 9.5, [System.Drawing.FontStyle]::Bold)
$btnCancelUI.Cursor = [System.Windows.Forms.Cursors]::Hand
$btnCancelUI.Add_MouseEnter({ $btnCancelUI.BackColor = $btnCancelHover })
$btnCancelUI.Add_MouseLeave({ $btnCancelUI.BackColor = $btnCancel })
$form.Controls.Add($btnCancelUI)

$btnStart = New-Object System.Windows.Forms.Button
$btnStart.Text = "${primaryBtnLabel}"
$btnStart.Location = New-Object System.Drawing.Point(444, 218)
$btnStart.Size = New-Object System.Drawing.Size(96, 36)
$btnStart.FlatStyle = [System.Windows.Forms.FlatStyle]::Flat
$btnStart.FlatAppearance.BorderSize = 0
$btnStart.BackColor = $btnBlue
$btnStart.ForeColor = [System.Drawing.Color]::White
$btnStart.Font = New-Object System.Drawing.Font('Segoe UI', 9.5, [System.Drawing.FontStyle]::Bold)
$btnStart.Cursor = [System.Windows.Forms.Cursors]::Hand
$btnStart.Add_MouseEnter({ if (-not $script:finishedOk) { $btnStart.BackColor = $btnBlueHover } })
$btnStart.Add_MouseLeave({ if (-not $script:finishedOk) { $btnStart.BackColor = $btnBlue } })
$form.Controls.Add($btnStart)

$script:cancelRequested = $false
$script:isRunning = $false
$script:finishedOk = $false

$setProgress = {
  param([int]$pct, [string]$msg, $col)
  $script:progressPct = $pct
  if ($col) { $script:progressColor = $col }
  $pctLbl.Text = "$pct%"
  if ($msg) { $statusLbl.Text = $msg }
  $progressBox.Invalidate()
  [System.Windows.Forms.Application]::DoEvents()
}

$btnBrowse.Add_Click({
  if ($script:isRunning) { return }
  $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
  $dlg.Description = if ($modeName -eq 'install') {
    "Chọn thư mục cài đặt gốc của game: $gameTitle"
  } else {
    "Chọn thư mục game cần gỡ bản Việt hóa: $gameTitle"
  }
  $dlg.ShowNewFolderButton = $false
  if ($txtPath.Text -and (Test-Path -LiteralPath $txtPath.Text)) {
    $dlg.SelectedPath = $txtPath.Text
  }
  if ($dlg.ShowDialog($form) -eq [System.Windows.Forms.DialogResult]::OK) {
    $txtPath.Text = $dlg.SelectedPath
    $statusLbl.ForeColor = $textMuted
    $statusLbl.Text = 'Thư mục hợp lệ. Sẵn sàng thực hiện.'
  }
  $dlg.Dispose()
})

$btnCancelUI.Add_Click({
  if ($script:isRunning) {
    $script:cancelRequested = $true
    $statusLbl.Text = 'Đang dừng lại...'
  } else {
    $form.Close()
  }
})

$btnStart.Add_Click({
  if ($script:finishedOk) {
    $form.Close()
    return
  }
  if ($script:isRunning) { return }

  $gameDir = $txtPath.Text.Trim().Trim([char]34)
  if ([string]::IsNullOrWhiteSpace($gameDir) -or !(Test-Path -LiteralPath $gameDir -PathType Container)) {
    $statusLbl.ForeColor = $accentRed
    $statusLbl.Text = 'Đường dẫn thư mục game chưa hợp lệ hoặc không tồn tại.'
    return
  }

  $script:isRunning = $true
  $script:cancelRequested = $false
  $btnBrowse.Enabled = $false
  $txtPath.ReadOnly = $true
  $btnStart.Enabled = $false
  $statusLbl.ForeColor = $textMuted

  try {
    if ($modeName -eq 'install') {
      $hasProxy = $false
      foreach ($f in $manifest.files) {
        if ($f.gameRelative -match '(^|[\\/])(version|dxgi)\.dll$') { $hasProxy = $true }
      }
      if ($hasProxy) {
        & $setProgress 4 'Đang kiểm tra Anti-Cheat để bảo vệ tài khoản...' $btnBlue
        $acFound = Get-ChildItem -LiteralPath $gameDir -Recurse -Depth 2 -ErrorAction SilentlyContinue | Where-Object {
          $_.Name -match '^(EasyAntiCheat|BattlEye|Start_Protected_Game\.exe|vgc\.exe|GameGuard|mhyprot)'
        } | Select-Object -First 1
        if ($acFound) {
          & $setProgress 0 "Bị chặn bởi Anti-Cheat ($($acFound.Name)) để tránh khóa tài khoản!" $accentRed
          $statusLbl.ForeColor = $accentRed
          $script:isRunning = $false
          $btnBrowse.Enabled = $true
          $txtPath.ReadOnly = $false
          $btnStart.Enabled = $true
          return
        }
      }

      $backupRoot = Join-Path $gameDir '.hokavh_manual_backup'
      $backupFilesDir = Join-Path $backupRoot 'files'
      $receiptItems = @()
      $totalFiles = [Math]::Max(1, $manifest.files.Count)
      $idx = 0

      foreach ($f in $manifest.files) {
        if ($script:cancelRequested) { break }
        $idx++
        $pct = [Math]::Min(96, [int][Math]::Round(($idx * 94.0) / $totalFiles))
        $rel = ($f.gameRelative -replace '/', '\')
        $pkgRel = ($f.packageRelative -replace '/', '\')
        $src = Join-Path $payloadDir $pkgRel
        $dst = Join-Path $gameDir $rel

        & $setProgress $pct "Đang cài ($idx/$totalFiles): $($f.gameRelative)" $btnBlue
        if (!(Test-Path -LiteralPath $src)) { continue }

        if ($f.mode -eq 'replace' -and (Test-Path -LiteralPath $dst)) {
          $bk = Join-Path $backupFilesDir $rel
          $bkParent = Split-Path -Parent $bk
          if (!(Test-Path -LiteralPath $bkParent)) { New-Item -ItemType Directory -Force -Path $bkParent | Out-Null }
          if (!(Test-Path -LiteralPath $bk)) { Copy-Item -LiteralPath $dst -Destination $bk -Force }
        }

        $dstParent = Split-Path -Parent $dst
        if (!(Test-Path -LiteralPath $dstParent)) { New-Item -ItemType Directory -Force -Path $dstParent | Out-Null }
        Copy-Item -LiteralPath $src -Destination $dst -Force
        $receiptItems += [ordered]@{ gameRelative = $f.gameRelative; mode = $f.mode }
      }

      if ($script:cancelRequested) {
        & $setProgress 0 'Đã huỷ cài đặt theo yêu cầu.' $accentRed
        $statusLbl.ForeColor = $accentRed
      } else {
        $receipt = [ordered]@{
          installedAt = (Get-Date).ToString('o')
          packageId = $manifest.packageId
          packageName = $manifest.packageName
          backupFolderPath = $backupRoot
          installedFiles = $receiptItems
        }
        $receiptPath = Join-Path $gameDir '.hokavh-installed.json'
        ($receipt | ConvertTo-Json -Depth 6) | Set-Content -LiteralPath $receiptPath -Encoding UTF8
        & $setProgress 100 "Hoàn tất! Đã cài $($receiptItems.Count) tệp Việt hóa (đã sao lưu file gốc)." $btnGreen
        $statusLbl.ForeColor = [System.Drawing.Color]::FromArgb(74, 222, 128)
        $script:finishedOk = $true
        $btnStart.Text = 'Đóng'
        $btnStart.BackColor = $btnGreen
        $btnCancelUI.Visible = $false
      }
    } else {
      $receiptPath = Join-Path $gameDir '.hokavh-installed.json'
      if (!(Test-Path -LiteralPath $receiptPath)) {
        & $setProgress 0 'Thư mục này chưa có dấu vết cài đặt từ HOKAVH.' $accentRed
        $statusLbl.ForeColor = $accentRed
        return
      }

      $receipt = Get-Content -LiteralPath $receiptPath -Raw -Encoding UTF8 | ConvertFrom-Json
      $items = @($receipt.installedFiles)
      $total = [Math]::Max(1, $items.Count)
      $idx = 0
      $count = 0

      foreach ($item in $items) {
        if ($script:cancelRequested) { break }
        $idx++
        $pct = [Math]::Min(92, [int][Math]::Round(($idx * 90.0) / $total))
        $rel = ($item.gameRelative -replace '/', '\')
        $target = Join-Path $gameDir $rel
        & $setProgress $pct "Đang dọn ($idx/$total): $($item.gameRelative)" $btnBlue

        if ($item.mode -eq 'add' -and (Test-Path -LiteralPath $target)) {
          Remove-Item -LiteralPath $target -Force
          $count++
        } elseif ($item.mode -eq 'replace' -and $receipt.backupFolderPath) {
          $bkFile = Join-Path (Join-Path $receipt.backupFolderPath 'files') $rel
          if (Test-Path -LiteralPath $bkFile) {
            Copy-Item -LiteralPath $bkFile -Destination $target -Force
            $count++
          }
        }
      }

      $renpyTl = Join-Path $gameDir 'game\tl\vietnamese'
      if (Test-Path -LiteralPath $renpyTl) {
        $left = Get-ChildItem -LiteralPath $renpyTl -Recurse -File -ErrorAction SilentlyContinue
        if (!$left) { Remove-Item -LiteralPath $renpyTl -Recurse -Force -ErrorAction SilentlyContinue }
      }
      Remove-Item -LiteralPath $receiptPath -Force -ErrorAction SilentlyContinue
      if ($receipt.backupFolderPath -and ($receipt.backupFolderPath -like '*.hokavh_manual_backup') -and (Test-Path -LiteralPath $receipt.backupFolderPath)) {
        Remove-Item -LiteralPath $receipt.backupFolderPath -Recurse -Force -ErrorAction SilentlyContinue
      }

      & $setProgress 100 "Đã gỡ sạch $count tệp Việt hóa. Game đã về nguyên bản!" $btnGreen
      $statusLbl.ForeColor = [System.Drawing.Color]::FromArgb(74, 222, 128)
      $script:finishedOk = $true
      $btnStart.Text = 'Đóng'
      $btnStart.BackColor = $btnGreen
      $btnCancelUI.Visible = $false
    }
  } catch {
    & $setProgress 0 "Lỗi: $($_.Exception.Message)" $accentRed
    $statusLbl.ForeColor = $accentRed
  } finally {
    $script:isRunning = $false
    $btnStart.Enabled = $true
    if (-not $script:finishedOk) {
      $btnBrowse.Enabled = $true
      $txtPath.ReadOnly = $false
    }
  }
})

$form.Add_Shown({ $form.Activate() })
[void]$form.ShowDialog()`;

  return [
    '@echo off',
    'setlocal',
    'set "HOKAVH_PKG_DIR=%~dp0"',
    'set "HOKAVH_ARG_DIR=%~1"',
    'set "HOKAVH_BAT_PATH=%~f0"',
    `start "" powershell -STA -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "$s = [Environment]::GetEnvironmentVariable('HOKAVH_BAT_PATH'); $m = '#' + 'HOKAVH_PS_START\\r?\\n'; $c = ((Get-Content -LiteralPath $s -Raw -Encoding UTF8) -split $m, 2)[1]; & ([scriptblock]::Create($c))"`,
    'exit /b',
    '#HOKAVH_PS_START',
    psScript,
    '',
  ].join('\r\n');
}

export function buildInstallBatchScript(): string {
  return buildShareBatchGuiScript('install');
}

export function buildUninstallBatchScript(): string {
  return buildShareBatchGuiScript('uninstall');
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
  password?: string;
}): Promise<ShareZipExportResult> {
  const manifestPath = join(params.packageDir, 'hokapack-manifest.json');
  const payloadDir = join(params.packageDir, 'payload');

  if (!existsSync(manifestPath) || !existsSync(payloadDir)) {
    throw new Error('Không tìm thấy gói Việt hóa đã đóng gói để nén chia sẻ.');
  }

  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as PackageManifest;
  const containsProxyDll = hasProxyDllInManifest(manifest);
  const password = params.password?.trim() ? params.password : '';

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

    if (password) {
      await createZipFromDirectory({
        sourceDir: stageDir,
        targetZipPath: params.targetZipPath,
        password,
      });
    } else {
      const ps = [
        'Add-Type -AssemblyName System.IO.Compression.FileSystem',
        `[System.IO.Compression.ZipFile]::CreateFromDirectory('${escapePsSingleQuoted(stageDir)}', '${escapePsSingleQuoted(params.targetZipPath)}', [System.IO.Compression.CompressionLevel]::Optimal, $false)`,
      ].join('; ');

      await runPowerShellEncoded(ps);
    }

    return {
      zipPath: params.targetZipPath,
      fileName: basename(params.targetZipPath),
      includesBatchInstaller: true,
      containsProxyDll,
      isPasswordProtected: Boolean(password),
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
  password?: string;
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

      const encInfo = await inspectZipEncryption(params.sourceFilePath);
      if (encInfo.isEncrypted || params.password) {
        const extractRes = await extractZipWithPassword({
          zipPath: params.sourceFilePath,
          destDir: tempExtractDir,
          password: params.password,
        });
        if (extractRes.usesAes) {
          throw new Error(
            'Tệp .zip đang dùng mã hóa WinZip AES. Hãy giải nén bằng WinRAR / 7-Zip rồi chọn tệp hokapack-manifest.json.',
          );
        }
        if (extractRes.needsPassword || extractRes.wrongPassword) {
          return {
            packageId: '',
            packageName: basename(params.sourceFilePath),
            packageDir: '',
            projectId: '',
            gameName: '',
            engine: '',
            version: '',
            filesWritten: [],
            translatedCount: 0,
            builtAt: '',
            containsProxyDll: false,
            importedFrom: params.sourceFilePath,
            needsPassword: true,
            wrongPassword: Boolean(extractRes.wrongPassword),
            usesAes: extractRes.usesAes,
          };
        }
      } else {
        const ps = [
          'Add-Type -AssemblyName System.IO.Compression.FileSystem',
          `[System.IO.Compression.ZipFile]::ExtractToDirectory('${escapePsSingleQuoted(params.sourceFilePath)}', '${escapePsSingleQuoted(tempExtractDir)}')`,
        ].join('; ');
        await runPowerShellEncoded(ps);
      }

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
