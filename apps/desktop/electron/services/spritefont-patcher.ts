import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { VIETNAMESE_REQUIRED_CHARS } from './font-inspector';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 4, 'ascii');
  data.copy(chunk, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  chunk.writeUInt32BE(crc, 8 + data.length);
  return chunk;
}

export type DecodedPng = {
  width: number;
  height: number;
  rgba: Buffer;
};

export function decodePngRgba(pngBuf: Buffer): DecodedPng | null {
  if (pngBuf.length < 33 || !pngBuf.subarray(0, 8).equals(PNG_SIG)) {
    return null;
  }

  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatParts: Buffer[] = [];

  while (pos + 12 <= pngBuf.length) {
    const len = pngBuf.readUInt32BE(pos);
    const type = pngBuf.subarray(pos + 4, pos + 8).toString('ascii');
    const dataEnd = pos + 8 + len;
    if (dataEnd + 4 > pngBuf.length) break;

    if (type === 'IHDR' && len >= 13) {
      width = pngBuf.readUInt32BE(pos + 8);
      height = pngBuf.readUInt32BE(pos + 12);
      bitDepth = pngBuf[pos + 16]!;
      colorType = pngBuf[pos + 17]!;
      interlace = pngBuf[pos + 20]!;
    } else if (type === 'IDAT') {
      idatParts.push(pngBuf.subarray(pos + 8, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    pos = dataEnd + 4;
  }

  if (
    width <= 0 ||
    height <= 0 ||
    bitDepth !== 8 ||
    interlace !== 0 ||
    (colorType !== 6 && colorType !== 2 && colorType !== 4) ||
    idatParts.length === 0
  ) {
    return null;
  }

  const raw = inflateSync(Buffer.concat(idatParts));
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 2;
  const stride = width * bpp;
  if (raw.length < height * (stride + 1)) {
    return null;
  }

  const recon = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]!;
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const cur = raw[srcRow + x]!;
      const a = x >= bpp ? recon[dstRow + x - bpp]! : 0;
      const b = y > 0 ? recon[dstRow - stride + x]! : 0;
      const c = x >= bpp && y > 0 ? recon[dstRow - stride + x - bpp]! : 0;
      let val = cur;
      if (filter === 1) val = (cur + a) & 0xff;
      else if (filter === 2) val = (cur + b) & 0xff;
      else if (filter === 3) val = (cur + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const pa = Math.abs(b - c);
        const pb = Math.abs(a - c);
        const pc = Math.abs(a + b - 2 * c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        val = (cur + pr) & 0xff;
      }
      recon[dstRow + x] = val;
    }
  }

  if (colorType === 6) {
    return { width, height, rgba: recon };
  }

  const rgba = Buffer.alloc(width * height * 4);
  const pixelCount = width * height;
  if (colorType === 2) {
    for (let i = 0; i < pixelCount; i += 1) {
      rgba[i * 4] = recon[i * 3]!;
      rgba[i * 4 + 1] = recon[i * 3 + 1]!;
      rgba[i * 4 + 2] = recon[i * 3 + 2]!;
      rgba[i * 4 + 3] = 255;
    }
  } else {
    for (let i = 0; i < pixelCount; i += 1) {
      const g = recon[i * 2]!;
      rgba[i * 4] = g;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = recon[i * 2 + 1]!;
    }
  }
  return { width, height, rgba };
}

export function encodePngRgba(width: number, height: number, rgba: Buffer): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA

  const stride = width * 4;
  const filtered = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    filtered[y * (stride + 1)] = 0;
    rgba.copy(filtered, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = deflateSync(filtered, { level: 6 });

  return Buffer.concat([
    PNG_SIG,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export type SheetGlyphStyle = {
  capTop: number;
  baselineY: number;
  capHeight: number;
  leftMargin: number;
  color: [number, number, number];
  crispPixel: boolean;
  advanceRatio: number;
};

function medianNumber(nums: number[], fallback: number): number {
  if (nums.length === 0) return fallback;
  const sorted = [...nums].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function parseSpacingWidthsMap(spacingJsonText: string): Map<string, number> {
  const map = new Map<string, number>();
  if (!spacingJsonText.trim()) return map;
  try {
    const parsed = JSON.parse(spacingJsonText) as unknown;
    if (!Array.isArray(parsed)) return map;
    for (const entry of parsed) {
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const w = entry[0];
      const str = entry[1];
      if (typeof w !== 'number' || !Number.isFinite(w) || typeof str !== 'string') continue;
      for (const ch of Array.from(str)) {
        map.set(ch, w);
      }
    }
  } catch {
    // Bỏ qua nếu spacing JSON lỗi
  }
  return map;
}

export function measureSheetGlyphStyle(
  rgba: Buffer,
  imgWidth: number,
  sx: number,
  sy: number,
  cw: number,
  ch: number,
  cols: number,
  charSet: string,
  spacingJsonText: string,
): SheetGlyphStyle {
  const charList = Array.from(charSet);
  const widthMap = parseSpacingWidthsMap(spacingJsonText);
  const sampleChars = ['A', 'H', 'E', 'a', 'e', 'o', 'n'];

  const capTops: number[] = [];
  const capBottoms: number[] = [];
  const allBottoms: number[] = [];
  const leftMargins: number[] = [];
  const advRatios: number[] = [];
  const colorR: number[] = [];
  const colorG: number[] = [];
  const colorB: number[] = [];
  let hardPixels = 0;
  let totalVisiblePixels = 0;

  for (const sample of sampleChars) {
    const idx = charList.indexOf(sample);
    if (idx < 0) continue;
    const gx = sx + (idx % cols) * cw;
    const gy = sy + Math.floor(idx / cols) * ch;

    let minX = cw;
    let maxX = -1;
    let minY = ch;
    let maxY = -1;

    for (let y = 0; y < ch; y += 1) {
      for (let x = 0; x < cw; x += 1) {
        const off = ((gy + y) * imgWidth + (gx + x)) * 4;
        if (off < 0 || off + 3 >= rgba.length) continue;
        const alpha = rgba[off + 3]!;
        if (alpha > 12) {
          totalVisiblePixels += 1;
          if (alpha >= 210) hardPixels += 1;
          if (alpha > 120) {
            colorR.push(rgba[off]!);
            colorG.push(rgba[off + 1]!);
            colorB.push(rgba[off + 2]!);
          }
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (maxX >= minX && maxY >= minY) {
      if (sample === sample.toUpperCase()) {
        capTops.push(minY);
        capBottoms.push(maxY);
      }
      allBottoms.push(maxY);
      leftMargins.push(minX);
      const dispW = widthMap.get(sample);
      const pxW = maxX - minX + 1;
      if (dispW !== undefined && dispW > 0 && pxW > 0) {
        advRatios.push(dispW / pxW);
      }
    }
  }

  const capTop = medianNumber(capTops, Math.max(2, Math.floor(ch * 0.22)));
  const baselineY = medianNumber(
    capBottoms.length > 0 ? capBottoms : allBottoms,
    Math.min(ch - 3, Math.floor(ch * 0.78)),
  );
  const capHeight = Math.max(7, baselineY - capTop + 1);
  const leftMargin = Math.max(0, Math.min(Math.floor(cw * 0.35), medianNumber(leftMargins, 1)));
  const advanceRatio = Math.max(
    0.35,
    Math.min(1.35, medianNumber(advRatios, 1.0)),
  );

  return {
    capTop,
    baselineY,
    capHeight,
    leftMargin,
    color: [
      medianNumber(colorR, 255),
      medianNumber(colorG, 255),
      medianNumber(colorB, 255),
    ],
    crispPixel: totalVisiblePixels > 0 ? hardPixels / totalVisiblePixels >= 0.7 : false,
    advanceRatio,
  };
}

export type SpriteFontRasterizeTask = {
  id: string;
  cw: number;
  ch: number;
  cols: number;
  extraRows: number;
  chars: string[];
  style: SheetGlyphStyle;
};

export type SpriteFontRasterizedStrip = {
  rgba: Buffer;
  width: number;
  height: number;
  widthsByChar: Record<string, number>;
};

export type SpriteFontRasterizerFn = (
  fontPath: string,
  tasks: SpriteFontRasterizeTask[],
) => Promise<Map<string, SpriteFontRasterizedStrip>>;

/**
 * Dùng System.Drawing (GDI+) có sẵn trên Windows để vẽ các ký tự tiếng Việt còn thiếu
 * theo đúng chiều cao, đường baseline, màu sắc và lề trái của từng SpriteFont sheet.
 */
export async function rasterizeSpriteFontStripsWindows(
  fontPath: string,
  tasks: SpriteFontRasterizeTask[],
): Promise<Map<string, SpriteFontRasterizedStrip>> {
  const results = new Map<string, SpriteFontRasterizedStrip>();
  if (process.platform !== 'win32' || tasks.length === 0 || !existsSync(fontPath)) {
    return results;
  }

  const workDir = await mkdtemp(join(tmpdir(), 'hokavh-sf-raster-'));
  try {
    const jobPath = join(workDir, 'job.json');
    const psPath = join(workDir, 'render.ps1');
    const jobPayload = {
      fontPath,
      outDir: workDir,
      tasks: tasks.map((t) => ({
        id: t.id,
        cw: t.cw,
        ch: t.ch,
        cols: t.cols,
        extraRows: t.extraRows,
        chars: t.chars,
        capHeight: t.style.capHeight,
        baselineY: t.style.baselineY,
        leftMargin: t.style.leftMargin,
        colorR: t.style.color[0],
        colorG: t.style.color[1],
        colorB: t.style.color[2],
        crispPixel: t.style.crispPixel,
        advanceRatio: t.style.advanceRatio,
      })),
    };
    await writeFile(jobPath, JSON.stringify(jobPayload), 'utf8');

    const csharp = `
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;

public static class HokaSfRaster {
  public static void Render(
    string fontPath, string outPng, string outWidthsJson,
    int cw, int ch, int cols, int extraRows, string[] chars,
    int capHeight, int baselineY, int leftMargin,
    int colorR, int colorG, int colorB, bool crispPixel, double advanceRatio
  ) {
    using (var pfc = new PrivateFontCollection()) {
      pfc.AddFontFile(fontPath);
      var ff = pfc.Families[0];

      // Hiệu chỉnh cỡ chữ theo đúng chiều cao chữ cái 'H' của bảng font gốc
      float targetH = Math.Max(7f, Math.Min((float)ch * 0.62f, (float)capHeight));
      float fontPx = Math.Max(8f, targetH * 1.32f);
      using (var probeBmp = new Bitmap(cw * 2, ch * 2, PixelFormat.Format32bppArgb))
      using (var probeG = Graphics.FromImage(probeBmp)) {
        probeG.TextRenderingHint = crispPixel
          ? TextRenderingHint.SingleBitPerPixelGridFit
          : TextRenderingHint.AntiAliasGridFit;
        using (var probeFont = new Font(ff, fontPx, FontStyle.Regular, GraphicsUnit.Pixel))
        using (var sf = StringFormat.GenericTypographic) {
          probeG.Clear(Color.Transparent);
          probeG.DrawString("H", probeFont, Brushes.White, 4f, 4f, sf);
          int hMinY = ch * 2, hMaxY = -1;
          for (int y = 0; y < probeBmp.Height; y++) {
            for (int x = 0; x < probeBmp.Width; x++) {
              if (probeBmp.GetPixel(x, y).A > 64) {
                if (y < hMinY) hMinY = y;
                if (y > hMaxY) hMaxY = y;
              }
            }
          }
          if (hMaxY >= hMinY) {
            int measuredH = hMaxY - hMinY + 1;
            if (measuredH > 0) fontPx = Math.Max(7f, fontPx * (targetH / (float)measuredH));
          }
        }
      }

      // Đo baseline chuẩn của ký tự 'H' ở kích thước đã hiệu chỉnh
      int refBottom = (int)Math.Round(baselineY + 0.0);
      using (var refBmp = new Bitmap(cw * 2, ch * 2, PixelFormat.Format32bppArgb))
      using (var refG = Graphics.FromImage(refBmp)) {
        refG.TextRenderingHint = crispPixel
          ? TextRenderingHint.SingleBitPerPixelGridFit
          : TextRenderingHint.AntiAliasGridFit;
        using (var font = new Font(ff, fontPx, FontStyle.Regular, GraphicsUnit.Pixel))
        using (var sf = StringFormat.GenericTypographic) {
          refG.Clear(Color.Transparent);
          refG.DrawString("H", font, Brushes.White, 4f, 4f, sf);
          int bMax = -1;
          for (int y = 0; y < refBmp.Height; y++) {
            for (int x = 0; x < refBmp.Width; x++) {
              if (refBmp.GetPixel(x, y).A > 40 && y > bMax) bMax = y;
            }
          }
          if (bMax >= 0) refBottom = bMax;
        }
      }

      int outW = cols * cw;
      int outH = extraRows * ch;
      var widths = new Dictionary<string, int>();

      using (var sheet = new Bitmap(outW, outH, PixelFormat.Format32bppArgb))
      using (var font = new Font(ff, fontPx, FontStyle.Regular, GraphicsUnit.Pixel))
      using (var sf = StringFormat.GenericTypographic)
      using (var tmp = new Bitmap(cw * 2, ch * 2, PixelFormat.Format32bppArgb))
      using (var tg = Graphics.FromImage(tmp)) {
        tg.TextRenderingHint = crispPixel
          ? TextRenderingHint.SingleBitPerPixelGridFit
          : TextRenderingHint.AntiAliasGridFit;
        tg.SmoothingMode = crispPixel ? SmoothingMode.None : SmoothingMode.AntiAlias;

        for (int idx = 0; idx < chars.Length; idx++) {
          string chStr = chars[idx];
          tg.Clear(Color.Transparent);
          tg.DrawString(chStr, font, Brushes.White, 4f, 4f, sf);

          int minX = tmp.Width, maxX = -1, minY = tmp.Height, maxY = -1;
          for (int y = 0; y < tmp.Height; y++) {
            for (int x = 0; x < tmp.Width; x++) {
              if (tmp.GetPixel(x, y).A > 14) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
              }
            }
          }

          int cellX = (idx % cols) * cw;
          int cellY = (idx / cols) * ch;
          int glyphPxW = 3;

          if (maxX >= minX && maxY >= minY) {
            glyphPxW = Math.Max(2, maxX - minX + 1);
            int dy = baselineY - refBottom;
            // Đẩy nhẹ xuống nếu dấu mũ/sắc bị chạm viền trên của ô lưới
            if (minY + dy < 1) dy = 1 - minY;
            if (maxY + dy >= ch - 1) dy = (ch - 2) - maxY;

            int dx = leftMargin - minX;
            if (maxX + dx >= cw) dx = (cw - 1) - maxX;
            if (minX + dx < 0) dx = -minX;

            for (int y = minY; y <= maxY; y++) {
              int dstY = cellY + y + dy;
              if (dstY < cellY || dstY >= cellY + ch) continue;
              for (int x = minX; x <= maxX; x++) {
                int dstX = cellX + x + dx;
                if (dstX < cellX || dstX >= cellX + cw) continue;
                var px = tmp.GetPixel(x, y);
                if (px.A > 14) {
                  int alphaOut = crispPixel ? (px.A >= 110 ? 255 : 0) : px.A;
                  if (alphaOut > 0) {
                    sheet.SetPixel(dstX, dstY, Color.FromArgb(alphaOut, colorR, colorG, colorB));
                  }
                }
              }
            }
          }

          int adv = (int)Math.Round((glyphPxW + 1) * advanceRatio);
          if (adv < 2) adv = 2;
          if (adv >= cw) adv = cw - 1;
          widths[chStr] = adv;
        }

        sheet.Save(outPng, ImageFormat.Png);
      }

      var jsonParts = new List<string>();
      foreach (var kv in widths) {
        string esc = kv.Key.Replace("\\\\", "\\\\\\\\").Replace("\\"", "\\\\\\"");
        jsonParts.Add("\\"" + esc + "\\":" + kv.Value);
      }
      File.WriteAllText(outWidthsJson, "{" + string.Join(",", jsonParts) + "}", System.Text.Encoding.UTF8);
    }
  }
}
`;

    const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
${csharp}
'@
$job = Get-Content -Raw -Encoding UTF8 '${jobPath.replace(/'/g, "''")}' | ConvertFrom-Json
foreach ($t in $job.tasks) {
  $outPng = Join-Path $job.outDir ($t.id + '.png')
  $outJson = Join-Path $job.outDir ($t.id + '.json')
  [HokaSfRaster]::Render(
    $job.fontPath, $outPng, $outJson,
    [int]$t.cw, [int]$t.ch, [int]$t.cols, [int]$t.extraRows, [string[]]$t.chars,
    [int]$t.capHeight, [int]$t.baselineY, [int]$t.leftMargin,
    [int]$t.colorR, [int]$t.colorG, [int]$t.colorB, [bool]$t.crispPixel, [double]$t.advanceRatio
  )
}
`;
    await writeFile(psPath, psScript, 'utf8');

    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psPath],
        { windowsHide: true },
      );
      const stderrChunks: Buffer[] = [];
      child.stderr.on('data', (c: Buffer) => stderrChunks.push(c));
      child.on('error', reject);
      child.on('close', (code) => {
        if (code !== 0) {
          reject(new Error(Buffer.concat(stderrChunks).toString('utf8') || `exit ${code}`));
          return;
        }
        resolve();
      });
    });

    for (const task of tasks) {
      const pngPath = join(workDir, `${task.id}.png`);
      const widthsPath = join(workDir, `${task.id}.json`);
      if (!existsSync(pngPath) || !existsSync(widthsPath)) continue;
      const decoded = decodePngRgba(await readFile(pngPath));
      if (!decoded) continue;
      const widthsByChar = JSON.parse(await readFile(widthsPath, 'utf8')) as Record<string, number>;
      results.set(task.id, {
        rgba: decoded.rgba,
        width: decoded.width,
        height: decoded.height,
        widthsByChar,
      });
    }
  } catch {
    return results;
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }

  return results;
}

function appendSpacingWidths(existingSpacingText: string, widthsByChar: Record<string, number>): string {
  let rows: unknown[] = [];
  if (existingSpacingText.trim()) {
    try {
      const parsed = JSON.parse(existingSpacingText) as unknown;
      if (Array.isArray(parsed)) rows = [...parsed];
    } catch {
      rows = [];
    }
  }

  const byWidth = new Map<number, string>();
  for (const [ch, w] of Object.entries(widthsByChar)) {
    byWidth.set(w, (byWidth.get(w) ?? '') + ch);
  }
  for (const [w, chars] of byWidth.entries()) {
    rows.push([w, chars]);
  }
  return JSON.stringify(rows);
}

export type ExtendSpriteFontsResult = {
  patchedDataJsonText: string | null;
  imageReplacements: Map<string, Buffer>;
  extendedSheetCount: number;
  addedGlyphCount: number;
  remainingLimitedCharsets: string[];
};

/**
 * Quét toàn bộ Spritefont2 trong `data.json` của Construct 3, tự động tách & mở rộng ảnh lưới PNG
 * để bổ sung đầy đủ các ký tự tiếng Việt còn thiếu, giúp chữ hiển thị có dấu sắc nét.
 */
export async function extendConstruct3SpriteFonts(params: {
  dataJsonText: string;
  readImageEntry: (url: string) => Buffer | undefined;
  ttfFontPath: string | null;
  neededTexts: string[];
  rasterizer?: SpriteFontRasterizerFn;
}): Promise<ExtendSpriteFontsResult> {
  const result: ExtendSpriteFontsResult = {
    patchedDataJsonText: null,
    imageReplacements: new Map(),
    extendedSheetCount: 0,
    addedGlyphCount: 0,
    remainingLimitedCharsets: [],
  };

  let dataObj: { project?: unknown[] };
  try {
    dataObj = JSON.parse(params.dataJsonText) as { project?: unknown[] };
  } catch {
    return result;
  }

  const objectTypes = Array.isArray(dataObj.project?.[3]) ? (dataObj.project![3] as unknown[]) : [];
  if (objectTypes.length === 0) return result;

  type SfDef = {
    arrIdx: number;
    tex: unknown[];
    url: string;
    sx: number;
    sy: number;
    sw: number;
    sh: number;
  };
  const sfDefsByArrIdx = new Map<number, SfDef>();

  objectTypes.forEach((rawDef, arrIdx) => {
    if (!Array.isArray(rawDef) || rawDef[1] !== 31) return;
    const tex = rawDef[6];
    if (
      !Array.isArray(tex) ||
      typeof tex[0] !== 'string' ||
      typeof tex[2] !== 'number' ||
      typeof tex[3] !== 'number' ||
      typeof tex[4] !== 'number' ||
      typeof tex[5] !== 'number' ||
      tex[6] === true
    ) {
      return;
    }
    sfDefsByArrIdx.set(arrIdx, {
      arrIdx,
      tex,
      url: tex[0],
      sx: tex[2],
      sy: tex[3],
      sw: tex[4],
      sh: tex[5],
    });
  });

  if (sfDefsByArrIdx.size === 0) return result;

  const extraTextChars = new Set<string>(VIETNAMESE_REQUIRED_CHARS);
  for (const txt of params.neededTexts) {
    for (const ch of Array.from(txt)) {
      if (ch.charCodeAt(0) > 127) {
        extraTextChars.add(ch);
      }
    }
  }
  const allTargetChars = Array.from(extraTextChars);

  type SfInstanceProps = [string, boolean, number, number, string, string, ...unknown[]];
  const instancesByArrIdx = new Map<number, SfInstanceProps[]>();

  const collectInstances = (node: unknown) => {
    if (!Array.isArray(node)) return;
    if (
      node.length >= 6 &&
      typeof node[1] === 'number' &&
      sfDefsByArrIdx.has(node[1]) &&
      Array.isArray(node[5]) &&
      typeof node[5][2] === 'number' &&
      typeof node[5][3] === 'number' &&
      typeof node[5][4] === 'string' &&
      typeof node[5][5] === 'string'
    ) {
      const list = instancesByArrIdx.get(node[1]) ?? [];
      list.push(node[5] as SfInstanceProps);
      instancesByArrIdx.set(node[1], list);
      return;
    }
    for (const child of node) {
      collectInstances(child);
    }
  };
  collectInstances(dataObj.project);

  type SheetGroup = {
    key: string;
    id: string;
    url: string;
    sx: number;
    sy: number;
    sw: number;
    sh: number;
    cw: number;
    ch: number;
    cols: number;
    baseSlots: number;
    charSet: string;
    spacingData: string;
    arrIndices: Set<number>;
    instances: SfInstanceProps[];
    decodedPng: DecodedPng;
    missingChars: string[];
  };

  const decodedCache = new Map<string, DecodedPng | null>();
  const getDecodedPng = (url: string): DecodedPng | null => {
    if (decodedCache.has(url)) return decodedCache.get(url) ?? null;
    const raw = params.readImageEntry(url);
    const decoded = raw ? decodePngRgba(raw) : null;
    decodedCache.set(url, decoded);
    return decoded;
  };

  const sheetGroups = new Map<string, SheetGroup>();
  let groupSeq = 0;

  for (const [arrIdx, sfDef] of sfDefsByArrIdx.entries()) {
    const insts = instancesByArrIdx.get(arrIdx);
    if (!insts || insts.length === 0) continue;
    const sample = insts[0]!;
    const cw = sample[2];
    const ch = sample[3];
    const charSet = sample[4];
    const spacingData = sample[5];
    if (cw <= 0 || ch <= 0 || sfDef.sw < cw || sfDef.sh < ch) continue;

    const existingSet = new Set(Array.from(charSet));
    const missingChars = allTargetChars.filter((c) => !existingSet.has(c));
    if (missingChars.length === 0) continue;

    const decodedPng = getDecodedPng(sfDef.url);
    if (
      !decodedPng ||
      sfDef.sx + sfDef.sw > decodedPng.width ||
      sfDef.sy + sfDef.sh > decodedPng.height
    ) {
      result.remainingLimitedCharsets.push(charSet);
      continue;
    }

    const key = `${sfDef.url}|${sfDef.sx}|${sfDef.sy}|${sfDef.sw}|${sfDef.sh}|${cw}|${ch}|${charSet}`;
    let grp = sheetGroups.get(key);
    if (!grp) {
      const cols = Math.floor(sfDef.sw / cw);
      const baseRows = Math.floor(sfDef.sh / ch);
      if (cols <= 0 || baseRows <= 0) continue;
      grp = {
        key,
        id: `sf_${groupSeq}`,
        url: sfDef.url,
        sx: sfDef.sx,
        sy: sfDef.sy,
        sw: sfDef.sw,
        sh: sfDef.sh,
        cw,
        ch,
        cols,
        baseSlots: cols * baseRows,
        charSet,
        spacingData,
        arrIndices: new Set(),
        instances: [],
        decodedPng,
        missingChars,
      };
      groupSeq += 1;
      sheetGroups.set(key, grp);
    }
    grp.arrIndices.add(arrIdx);
    grp.instances.push(...insts);
  }

  if (sheetGroups.size === 0 || !params.ttfFontPath) {
    for (const grp of sheetGroups.values()) {
      result.remainingLimitedCharsets.push(grp.charSet);
    }
    return result;
  }

  const tasks: SpriteFontRasterizeTask[] = [];
  for (const grp of sheetGroups.values()) {
    const style = measureSheetGlyphStyle(
      grp.decodedPng.rgba,
      grp.decodedPng.width,
      grp.sx,
      grp.sy,
      grp.cw,
      grp.ch,
      grp.cols,
      grp.charSet,
      grp.spacingData,
    );
    tasks.push({
      id: grp.id,
      cw: grp.cw,
      ch: grp.ch,
      cols: grp.cols,
      extraRows: Math.ceil(grp.missingChars.length / grp.cols),
      chars: grp.missingChars,
      style,
    });
  }

  const rasterizer = params.rasterizer ?? rasterizeSpriteFontStripsWindows;
  const strips = await rasterizer(params.ttfFontPath, tasks);
  let modifiedAny = false;

  for (const grp of sheetGroups.values()) {
    const strip = strips.get(grp.id);
    if (!strip || strip.width !== grp.sw) {
      result.remainingLimitedCharsets.push(grp.charSet);
      continue;
    }

    const newH = grp.sh + strip.height;
    const outRgba = Buffer.alloc(grp.sw * newH * 4, 0);

    // Chép nguyên vẹn vùng ảnh SpriteFont gốc (0..sh-1) giữ đúng 100% pixel các chữ gốc
    const srcStride = grp.decodedPng.width * 4;
    const dstStride = grp.sw * 4;
    for (let y = 0; y < grp.sh; y += 1) {
      const srcOff = (grp.sy + y) * srcStride + grp.sx * 4;
      const dstOff = y * dstStride;
      grp.decodedPng.rgba.copy(outRgba, dstOff, srcOff, srcOff + dstStride);
    }

    // Dán hàng chữ tiếng Việt mới vẽ vào phần mở rộng bên dưới (sh..newH-1)
    strip.rgba.copy(outRgba, grp.sh * dstStride, 0, Math.min(strip.rgba.length, strip.height * dstStride));

    const newPngBuf = encodePngRgba(grp.sw, newH, outRgba);
    const newImgPath = `images/hokavh_${grp.id}.png`;
    result.imageReplacements.set(newImgPath, newPngBuf);

    // Cập nhật ImageInfo trong project[3] trỏ về ảnh SpriteFont riêng đã mở rộng
    for (const arrIdx of grp.arrIndices) {
      const def = sfDefsByArrIdx.get(arrIdx);
      if (!def) continue;
      def.tex[0] = newImgPath;
      def.tex[1] = newPngBuf.length;
      def.tex[2] = 0;
      def.tex[3] = 0;
      def.tex[4] = grp.sw;
      def.tex[5] = newH;
      def.tex[6] = false;
    }

    // Đệm các ô trống còn lại của bảng gốc bằng mã PUA chưa dùng để các ký tự mới khớp đúng dòng mới
    const origArr = Array.from(grp.charSet);
    const trimmedOrig = origArr.length > grp.baseSlots ? origArr.slice(0, grp.baseSlots) : origArr;
    let puaCode = 0xe000;
    while (trimmedOrig.length < grp.baseSlots) {
      trimmedOrig.push(String.fromCharCode(puaCode));
      puaCode += 1;
    }
    const nextCharSet = `${trimmedOrig.join('')}${grp.missingChars.join('')}`;
    const nextSpacingData = appendSpacingWidths(grp.spacingData, strip.widthsByChar);

    for (const inst of grp.instances) {
      inst[4] = nextCharSet;
      inst[5] = nextSpacingData;
    }

    modifiedAny = true;
    result.extendedSheetCount += 1;
    result.addedGlyphCount += grp.missingChars.length;
  }

  if (modifiedAny) {
    result.patchedDataJsonText = JSON.stringify(dataObj);
  }

  return result;
}
