import { app } from 'electron';
import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type OcrTextLine = {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type ImageOcrResult = {
  imagePath: string;
  lines: OcrTextLine[];
  error?: string;
};

export type ImageTextPatchBox = {
  x: number;
  y: number;
  width: number;
  height: number;
  targetText: string;
};

function getTempDir(): string {
  try {
    return join(app.getPath('temp'), 'hokavh-ocr');
  } catch {
    return join(process.env.TEMP || 'C:\\Temp', 'hokavh-ocr');
  }
}

/**
 * Quét chữ trong ảnh UI (.png, .jpg, .bmp) hoàn toàn offline bằng Windows.Media.Ocr tích hợp sẵn trên Windows 10/11.
 */
export async function ocrImagesOfflineWindows(
  imagePaths: string[],
  signal?: AbortSignal,
): Promise<ImageOcrResult[]> {
  if (process.platform !== 'win32' || imagePaths.length === 0) {
    return [];
  }

  const workDir = getTempDir();
  await mkdir(workDir, { recursive: true });
  const jobId = `${Date.now()}-${process.pid}`;
  const inputJsonPath = join(workDir, `ocr-in-${jobId}.json`);
  const scriptPath = join(workDir, `ocr-run-${jobId}.ps1`);

  const psScript = `
param([string]$InputJson)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
[void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
[void][Windows.Globalization.Language, Windows.Foundation, ContentType=WindowsRuntime]

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]

function Await-WinRT($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}

$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US'))
if ($null -eq $engine) {
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
}

$paths = Get-Content -LiteralPath $InputJson -Raw -Encoding UTF8 | ConvertFrom-Json
if ($paths -is [string]) { $paths = @($paths) }
$results = @()

foreach ($imgPath in $paths) {
  try {
    if (-not (Test-Path -LiteralPath $imgPath)) {
      $results += @{ imagePath = $imgPath; lines = @(); error = 'Tệp ảnh không tồn tại.' }
      continue
    }
    if ($null -eq $engine) {
      $results += @{ imagePath = $imgPath; lines = @(); error = 'Windows OCR chưa sẵn sàng.' }
      continue
    }
    $file = Await-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($imgPath)) ([Windows.Storage.StorageFile])
    $stream = Await-WinRT ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $ocrRes = Await-WinRT ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $lines = @()
    foreach ($line in $ocrRes.Lines) {
      $words = @($line.Words)
      if ($words.Count -eq 0) { continue }
      $minX = [double]::MaxValue; $minY = [double]::MaxValue
      $maxX = 0.0; $maxY = 0.0
      foreach ($w in $words) {
        $r = $w.BoundingRect
        if ($r.X -lt $minX) { $minX = $r.X }
        if ($r.Y -lt $minY) { $minY = $r.Y }
        if (($r.X + $r.Width) -gt $maxX) { $maxX = $r.X + $r.Width }
        if (($r.Y + $r.Height) -gt $maxY) { $maxY = $r.Y + $r.Height }
      }
      $lines += @{
        text = [string]$line.Text
        x = [int][Math]::Round($minX)
        y = [int][Math]::Round($minY)
        width = [int][Math]::Max(8, [Math]::Round($maxX - $minX))
        height = [int][Math]::Max(8, [Math]::Round($maxY - $minY))
      }
    }
    $results += @{ imagePath = $imgPath; lines = $lines }
    $stream.Dispose()
  } catch {
    $results += @{ imagePath = $imgPath; lines = @(); error = $_.Exception.Message }
  }
}

$results | ConvertTo-Json -Depth 5 -Compress
`.trim();

  await writeFile(inputJsonPath, JSON.stringify(imagePaths), 'utf8');
  await writeFile(scriptPath, psScript, 'utf8');

  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-InputJson', inputJsonPath],
      {
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
        signal,
      },
    );
    const trimmed = stdout.trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed) as ImageOcrResult | ImageOcrResult[];
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch (err) {
    if (signal?.aborted) {
      return [];
    }
    return imagePaths.map((p) => ({
      imagePath: p,
      lines: [],
      error: err instanceof Error ? err.message : 'Không chạy được Windows OCR.',
    }));
  } finally {
    await rm(inputJsonPath, { force: true }).catch(() => undefined);
    await rm(scriptPath, { force: true }).catch(() => undefined);
  }
}

export async function renderTranslatedTextOnImage(
  srcImagePath: string,
  destImagePath: string,
  boxes: ImageTextPatchBox[],
  fontPath?: string,
): Promise<boolean> {
  if (process.platform !== 'win32' || boxes.length === 0) {
    return false;
  }

  const workDir = getTempDir();
  await mkdir(workDir, { recursive: true });
  const jobId = `${Date.now()}-${process.pid}`;
  const boxesJsonPath = join(workDir, `ocr-patch-${jobId}.json`);
  const scriptPath = join(workDir, `ocr-draw-${jobId}.ps1`);

  const psScript = `
param([string]$Src, [string]$Dst, [string]$BoxesJson, [string]$FontPath)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$boxes = Get-Content -LiteralPath $BoxesJson -Raw -Encoding UTF8 | ConvertFrom-Json
if ($boxes -isnot [System.Array]) { $boxes = @($boxes) }

$srcBmp = [System.Drawing.Bitmap]::new($Src)
$outBmp = [System.Drawing.Bitmap]::new($srcBmp.Width, $srcBmp.Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($outBmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$g.DrawImage($srcBmp, 0, 0, $srcBmp.Width, $srcBmp.Height)

$fontCollection = $null
$fontFamily = [System.Drawing.FontFamily]::GenericSansSerif
if ($FontPath -and (Test-Path -LiteralPath $FontPath)) {
  $fontCollection = [System.Drawing.Text.PrivateFontCollection]::new()
  $fontCollection.AddFontFile($FontPath)
  if ($fontCollection.Families.Count -gt 0) {
    $fontFamily = $fontCollection.Families[0]
  }
}

foreach ($b in $boxes) {
  $x = [Math]::Max(0, [int]$b.x - 2)
  $y = [Math]::Max(0, [int]$b.y - 2)
  $w = [Math]::Min($srcBmp.Width - $x, [int]$b.width + 6)
  $h = [Math]::Min($srcBmp.Height - $y, [int]$b.height + 4)
  if ($w -le 4 -or $h -le 4) { continue }

  $bg = $srcBmp.GetPixel($x, $y)
  $bgBrush = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(245, $bg.R, $bg.G, $bg.B))
  $g.FillRectangle($bgBrush, $x, $y, $w, $h)
  $bgBrush.Dispose()

  $lum = (0.299 * $bg.R) + (0.587 * $bg.G) + (0.114 * $bg.B)
  $fgColor = if ($lum -gt 135) { [System.Drawing.Color]::FromArgb(255, 22, 24, 30) } else { [System.Drawing.Color]::FromArgb(255, 245, 247, 250) }
  $fgBrush = [System.Drawing.SolidBrush]::new($fgColor)

  $fontSize = [Math]::Max(9.0, [Math]::Min(42.0, $h * 0.68))
  $font = [System.Drawing.Font]::new($fontFamily, $fontSize, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $rect = [System.Drawing.RectangleF]::new($x, $y, $w, $h)
  $sf = [System.Drawing.StringFormat]::new()
  $sf.Alignment = [System.Drawing.StringAlignment]::Center
  $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
  $g.DrawString([string]$b.targetText, $font, $fgBrush, $rect, $sf)
  $font.Dispose()
  $fgBrush.Dispose()
  $sf.Dispose()
}

$g.Dispose()
$srcBmp.Dispose()
$ext = [System.IO.Path]::GetExtension($Dst).ToLowerInvariant()
$fmt = if ($ext -eq '.jpg' -or $ext -eq '.jpeg') { [System.Drawing.Imaging.ImageFormat]::Jpeg } elseif ($ext -eq '.bmp') { [System.Drawing.Imaging.ImageFormat]::Bmp } else { [System.Drawing.Imaging.ImageFormat]::Png }
$dir = [System.IO.Path]::GetDirectoryName($Dst)
if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
$outBmp.Save($Dst, $fmt)
$outBmp.Dispose()
if ($null -ne $fontCollection) { $fontCollection.Dispose() }
`.trim();

  await writeFile(boxesJsonPath, JSON.stringify(boxes), 'utf8');
  await writeFile(scriptPath, psScript, 'utf8');

  try {
    await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptPath,
        '-Src',
        srcImagePath,
        '-Dst',
        destImagePath,
        '-BoxesJson',
        boxesJsonPath,
        '-FontPath',
        fontPath ?? '',
      ],
      { windowsHide: true },
    );
    return true;
  } catch {
    return false;
  } finally {
    await rm(boxesJsonPath, { force: true }).catch(() => undefined);
    await rm(scriptPath, { force: true }).catch(() => undefined);
  }
}
