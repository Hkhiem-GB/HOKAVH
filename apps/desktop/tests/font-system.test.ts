import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  inferFontStyleHint,
  resolveBestVietnameseFontFile,
} from '../electron/services/font-inspector.ts';
import {
  decodePngRgba,
  encodePngRgba,
  extendConstruct3SpriteFonts,
  type SpriteFontRasterizerFn,
} from '../electron/services/spritefont-patcher.ts';

test('inferFontStyleHint classifies pixel, mono, serif, and sans font names', () => {
  assert.equal(inferFontStyleHint(['fonts/04b_03__.ttf']), 'pixel');
  assert.equal(inferFontStyleHint(['PixelGame-Regular']), 'pixel');
  assert.equal(inferFontStyleHint(['Consolas', 'Courier New']), 'mono');
  assert.equal(inferFontStyleHint(['Georgia', 'Times.ttf']), 'serif');
  assert.equal(inferFontStyleHint(['Inter-Regular.ttf']), 'sans');
});

test('resolveBestVietnameseFontFile selects a 100% Vietnamese font and handles empty dirs', async () => {
  const emptyDir = mkdtempSync(join(tmpdir(), 'hokavh-empty-fonts-'));
  try {
    const missing = await resolveBestVietnameseFontFile({
      preferredPath: join(emptyDir, 'missing.ttf'),
      styleHint: 'pixel',
      fontsDirs: [emptyDir],
    });
    assert.equal(missing, null);
  } finally {
    rmSync(emptyDir, { recursive: true, force: true });
  }

  const winFonts = join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
  if (existsSync(winFonts)) {
    const resolvedPixel = await resolveBestVietnameseFontFile({
      styleHint: 'pixel',
      fontsDirs: [winFonts],
    });
    assert.ok(resolvedPixel);
    assert.equal(resolvedPixel.inspection.valid, true);
    assert.equal(resolvedPixel.inspection.coveragePercent, 100);
    assert.equal(resolvedPixel.source, 'auto-system');
  }
});

test('decodePngRgba and encodePngRgba preserve RGBA pixels across round-trip', () => {
  const width = 4;
  const height = 2;
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = (i * 31) & 0xff;
    rgba[i * 4 + 1] = (i * 57) & 0xff;
    rgba[i * 4 + 2] = (i * 83) & 0xff;
    rgba[i * 4 + 3] = i % 2 === 0 ? 255 : 140;
  }

  const encoded = encodePngRgba(width, height, rgba);
  const decoded = decodePngRgba(encoded);
  assert.ok(decoded);
  assert.equal(decoded.width, width);
  assert.equal(decoded.height, height);
  assert.deepEqual(decoded.rgba, rgba);
});

test('extendConstruct3SpriteFonts extends PNG atlas, updates tex metadata, charSet, and spacingData', async () => {
  const atlasWidth = 64;
  const atlasHeight = 32;
  const cw = 32;
  const ch = 16;
  // Base 2x2 grid = 4 slots; "ABC" fills 3 slots, slot 4 is empty
  const srcRgba = Buffer.alloc(atlasWidth * atlasHeight * 4, 0);
  // Paint bright white glyph pixels inside cell 0 (A) so style measurement inspects it
  for (let y = 3; y <= 11; y += 1) {
    for (let x = 2; x <= 9; x += 1) {
      const off = (y * atlasWidth + x) * 4;
      srcRgba[off] = 240;
      srcRgba[off + 1] = 245;
      srcRgba[off + 2] = 250;
      srcRgba[off + 3] = 255;
    }
  }
  const srcPng = encodePngRgba(atlasWidth, atlasHeight, srcRgba);

  const initialSpacing = JSON.stringify([[10, 'ABC']]);
  const sampleData = {
    project: [
      'TestGame',
      null,
      null,
      [
        [
          'font_UI',
          31,
          false,
          [],
          [],
          [],
          ['images/shared-0-sheet0.png', srcPng.length, 0, 0, atlasWidth, atlasHeight, false],
        ],
      ],
      [],
      [
        [
          'Layout 1',
          [
            [
              'Layer 1',
              [
                [
                  0,
                  0,
                  0,
                  [],
                  [],
                  ['SpriteFont', true, cw, ch, 'ABC', initialSpacing, 1],
                ],
              ],
            ],
          ],
        ],
      ],
    ],
  };

  let capturedTaskCount = 0;
  const mockRasterizer: SpriteFontRasterizerFn = async (_fontPath, tasks) => {
    capturedTaskCount = tasks.length;
    const out = new Map<
      string,
      { rgba: Buffer; width: number; height: number; widthsByChar: Record<string, number> }
    >();
    for (const task of tasks) {
      const w = task.cw * task.cols;
      const h = task.ch * task.extraRows;
      const rgba = Buffer.alloc(w * h * 4, 0);
      const widthsByChar: Record<string, number> = {};
      for (const chItem of task.chars) {
        widthsByChar[chItem] = 11;
      }
      // Mark first pixel of extension strip so we can assert strip placement
      rgba[0] = 240;
      rgba[1] = 245;
      rgba[2] = 250;
      rgba[3] = 255;
      out.set(task.id, { rgba, width: w, height: h, widthsByChar });
    }
    return out;
  };

  const extended = await extendConstruct3SpriteFonts({
    dataJsonText: JSON.stringify(sampleData),
    readImageEntry: (url) => (url === 'images/shared-0-sheet0.png' ? srcPng : undefined),
    ttfFontPath: 'C:\\Windows\\Fonts\\tahoma.ttf',
    neededTexts: ['Tiếp tục', 'Bắt đầu'],
    rasterizer: mockRasterizer,
  });

  assert.equal(capturedTaskCount, 1);
  assert.equal(extended.extendedSheetCount, 1);
  assert.ok(extended.addedGlyphCount > 100);
  assert.equal(extended.remainingLimitedCharsets.length, 0);
  assert.ok(extended.patchedDataJsonText);

  const newImgBuf = extended.imageReplacements.get('images/hokavh_sf_0.png');
  assert.ok(newImgBuf);
  const decodedOut = decodePngRgba(newImgBuf);
  assert.ok(decodedOut);
  assert.equal(decodedOut.width, atlasWidth);
  assert.ok(decodedOut.height > atlasHeight);

  // Original top pixels preserved untouched
  assert.deepEqual(decodedOut.rgba.subarray(0, srcRgba.length), srcRgba);
  // Newly appended strip begins immediately at row atlasHeight
  const stripStart = atlasHeight * atlasWidth * 4;
  assert.equal(decodedOut.rgba[stripStart], 240);
  assert.equal(decodedOut.rgba[stripStart + 3], 255);

  const patched = JSON.parse(extended.patchedDataJsonText) as typeof sampleData;
  const tex = patched.project[3][0][6] as unknown[];
  assert.equal(tex[0], 'images/hokavh_sf_0.png');
  assert.equal(tex[1], newImgBuf.length);
  assert.equal(tex[2], 0);
  assert.equal(tex[3], 0);
  assert.equal(tex[4], atlasWidth);
  assert.equal(tex[5], decodedOut.height);

  const instProps = ((patched.project[5][0][1][0][1][0] as unknown[])[5]) as unknown[];
  const nextCharSet = String(instProps[4]);
  assert.equal(nextCharSet.slice(0, 3), 'ABC');
  // Slot 3 padded with PUA U+E000 so new glyphs start cleanly on row 2
  assert.equal(nextCharSet.charCodeAt(3), 0xe000);
  assert.ok(nextCharSet.includes('ế'));
  assert.ok(nextCharSet.includes('ụ'));
  assert.ok(nextCharSet.includes('ắ'));

  const spacingArr = JSON.parse(String(instProps[5])) as Array<[number, string]>;
  assert.ok(spacingArr.some(([w, chars]) => w === 11 && chars.includes('ế')));

  // Fallback check when ttfFontPath is missing
  const fallback = await extendConstruct3SpriteFonts({
    dataJsonText: JSON.stringify(sampleData),
    readImageEntry: () => srcPng,
    ttfFontPath: null,
    neededTexts: ['Tiếp tục'],
  });
  assert.equal(fallback.extendedSheetCount, 0);
  assert.deepEqual(fallback.remainingLimitedCharsets, ['ABC']);
});
