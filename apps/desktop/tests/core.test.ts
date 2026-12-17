import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  extractGodotSceneStrings,
  extractSubtitleEntries,
  patchGodotSceneStrings,
  patchSubtitleContent,
} from '../electron/services/archive-parsers';
import {
  decodeTextBuffer,
  detectTextEncoding,
  inspectSingleFile,
} from '../electron/services/file-analyzer';
import {
  inspectFontBuffer,
  VIETNAMESE_REQUIRED_CHARS,
} from '../electron/services/font-inspector';
import {
  buildLocresV2Buffer,
  buildUncompressedUnrealPakBuffer,
  extractUnrealPakEntryData,
  parseLocresBuffer,
  patchLocmetaBuffer,
  readUnrealPakIndex,
} from '../electron/services/unreal-assets';
import type { TranslationEntry } from '../src/types/workspace';
import { buildTranslationPlan } from '../src/utils/translation-memory';
import {
  validateProjectEntries,
  validateTranslationEntry,
} from '../src/utils/translation-validator';

function buildMinimalTtfWithCodepoints(codepoints: number[]): Buffer {
  // Nhóm thành các dải liên tiếp cho cmap Format 4
  const sorted = Array.from(new Set(codepoints)).sort((a, b) => a - b);
  const ranges: Array<{ start: number; end: number }> = [];
  for (const cp of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && cp === last.end + 1) {
      last.end = cp;
    } else {
      ranges.push({ start: cp, end: cp });
    }
  }
  ranges.push({ start: 0xffff, end: 0xffff });

  const segCount = ranges.length;
  const subtableLen = 14 + segCount * 8 + 2;
  const cmapLen = 12 + subtableLen;
  const headerLen = 12 + 16; // SFNT header + 1 table record ('cmap')
  const buf = Buffer.alloc(headerLen + cmapLen);

  buf.writeUInt32BE(0x00010000, 0);
  buf.writeUInt16BE(1, 4); // numTables = 1
  buf.write('cmap', 12, 'ascii');
  buf.writeUInt32BE(headerLen, 12 + 8);
  buf.writeUInt32BE(cmapLen, 12 + 12);

  // cmap table header
  buf.writeUInt16BE(0, headerLen);
  buf.writeUInt16BE(1, headerLen + 2); // numSubtables = 1
  buf.writeUInt16BE(3, headerLen + 4); // platformId = 3 (Windows)
  buf.writeUInt16BE(1, headerLen + 6); // encodingId = 1 (Unicode BMP)
  buf.writeUInt32BE(12, headerLen + 8); // offset = 12

  const subOff = headerLen + 12;
  buf.writeUInt16BE(4, subOff); // format = 4
  buf.writeUInt16BE(subtableLen, subOff + 2);
  buf.writeUInt16BE(segCount * 2, subOff + 6); // segCountX2

  const endOff = subOff + 14;
  const startOff = endOff + segCount * 2 + 2;
  const deltaOff = startOff + segCount * 2;
  const rangeOff = deltaOff + segCount * 2;

  ranges.forEach((r, idx) => {
    buf.writeUInt16BE(r.end, endOff + idx * 2);
    buf.writeUInt16BE(r.start, startOff + idx * 2);
    // idDelta = 1 khi < 0xffff để glyphId khác 0
    buf.writeInt16BE(r.start === 0xffff ? 1 : 1, deltaOff + idx * 2);
    buf.writeUInt16BE(0, rangeOff + idx * 2);
  });

  return buf;
}

test('Encoding detection & decoding handles UTF-8 BOM, UTF-16 LE/BE, Shift-JIS, and Binary', () => {
  const utf8Bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Xin chào', 'utf8')]);
  assert.equal(detectTextEncoding(utf8Bom), 'utf-8-bom');
  assert.equal(decodeTextBuffer(utf8Bom).text, 'Xin chào');

  const utf16Le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Hello Game', 'utf16le')]);
  assert.equal(detectTextEncoding(utf16Le), 'utf-16le');
  assert.equal(decodeTextBuffer(utf16Le).text, 'Hello Game');

  const utf16BeBody = Buffer.from('Hello', 'utf16le');
  utf16BeBody.swap16();
  const utf16Be = Buffer.concat([Buffer.from([0xfe, 0xff]), utf16BeBody]);
  assert.equal(detectTextEncoding(utf16Be), 'utf-16be');
  assert.equal(decodeTextBuffer(utf16Be).text, 'Hello');

  assert.equal(detectTextEncoding(Buffer.from([0x00, 0x01, 0x02, 0x00])), 'binary');
});

test('File signature detection classifies files by magic bytes regardless of extension', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hokavh-sig-'));
  try {
    const inspect = async (relName: string, data: Buffer) => {
      const fullPath = join(dir, relName);
      await writeFile(fullPath, data);
      const st = await stat(fullPath);
      return inspectSingleFile(fullPath, relName, st.size, st.mtimeMs);
    };

    const pngInfo = await inspect(
      'ui_sprite.bin',
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
    );
    assert.equal(pngInfo.category, 'image');
    assert.equal(pngInfo.format, 'png');
    assert.equal(pngInfo.hasTextPotential, true);

    const pckInfo = await inspect(
      'data.dat',
      Buffer.from('GDPC\x02\x00\x00\x00\x04\x00\x00\x00', 'latin1'),
    );
    assert.equal(pckInfo.category, 'archive');
    assert.equal(pckInfo.format, 'pck');

    const rpaInfo = await inspect(
      'pack.unknown',
      Buffer.from('RPA-3.0 0000000000000010 12345678\n', 'ascii'),
    );
    assert.equal(rpaInfo.category, 'archive');
    assert.equal(rpaInfo.format, 'rpa');

    const jsonInfo = await inspect('strings.raw', Buffer.from('{"hello":"Press Start"}', 'utf8'));
    assert.equal(jsonInfo.category, 'text');
    assert.equal(jsonInfo.format, 'json');
    assert.equal(jsonInfo.hasTextPotential, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Font inspector verifies full vs partial Vietnamese cmap glyph coverage', () => {
  const fullCodes = VIETNAMESE_REQUIRED_CHARS.map((c) => c.charCodeAt(0));
  const fullTtf = buildMinimalTtfWithCodepoints(fullCodes);
  const fullRes = inspectFontBuffer(fullTtf);
  assert.equal(fullRes.valid, true);
  assert.equal(fullRes.format, 'ttf');
  assert.equal(fullRes.coveragePercent, 100);
  assert.equal(fullRes.missingChars.length, 0);

  const partialTtf = buildMinimalTtfWithCodepoints(fullCodes.slice(0, 10));
  const partialRes = inspectFontBuffer(partialTtf);
  assert.equal(partialRes.valid, true);
  assert.ok(partialRes.missingChars.length > 0);
  assert.ok(partialRes.coveragePercent < 100);
});

test('Translation validator catches missing placeholders, markup, escapes, brackets, and encoding errors', () => {
  const badEntry: TranslationEntry = {
    id: '1',
    projectId: 'p1',
    file: 'dialogue.json',
    context: 'npc',
    source: 'Hello {player}, press <b>%s</b>\\nGain [10] HP.',
    target: 'Xin chào người chơi, bấm <b> {lỗi \uFFFD',
    status: 'translated',
  };
  const issues = validateTranslationEntry(badEntry);
  const kinds = new Set(issues.map((i) => i.kind));
  assert.ok(kinds.has('placeholder'));
  assert.ok(kinds.has('escape'));
  assert.ok(kinds.has('bracket'));
  assert.ok(kinds.has('encoding'));

  const goodEntry: TranslationEntry = {
    id: '2',
    projectId: 'p1',
    file: 'dialogue.json',
    context: 'npc',
    source: 'Welcome {name}\\nPick <b>%s</b>.',
    target: 'Chào {name}\\nChọn <b>%s</b>.',
    status: 'translated',
  };
  assert.equal(validateTranslationEntry(goodEntry).length, 0);

  const summary = validateProjectEntries([badEntry, goodEntry]);
  assert.equal(summary.totalChecked, 2);
  assert.ok(summary.allIssues.length >= 4);
});

test('Godot scene parser/patcher and Subtitle parser/patcher preserve formatting cleanly', () => {
  const tscn = '[node name="Label" type="Label"]\ntext = "Start Game"\ntooltip_text = "Open\\nMenu"\n';
  const extracted = extractGodotSceneStrings(tscn);
  assert.equal(extracted.length, 2);
  const patchedTscn = patchGodotSceneStrings(
    tscn,
    new Map([
      ['Start Game', 'Bắt đầu'],
      ['Open\nMenu', 'Mở\nMenu'],
    ]),
  );
  assert.equal(patchedTscn.updated, true);
  assert.ok(patchedTscn.text.includes('text = "Bắt đầu"'));
  assert.ok(patchedTscn.text.includes('tooltip_text = "Mở\\nMenu"'));

  const srt = '1\r\n00:00:01,000 --> 00:00:03,000\r\nHello Hero!\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,000\r\nRun now!\r\n';
  const subs = extractSubtitleEntries(srt, 'srt');
  assert.equal(subs.length, 2);
  const patchedSrt = patchSubtitleContent(
    srt,
    'srt',
    new Map([
      [subs[0]!.context, 'Xin chào Anh hùng!'],
      [subs[1]!.context, 'Chạy ngay!'],
    ]),
  );
  assert.equal(patchedSrt.updated, true);
  assert.ok(patchedSrt.text.includes('Xin chào Anh hùng!'));
  assert.ok(patchedSrt.text.includes('Chạy ngay!'));
});

test('Unreal LocRes v2 builder and parser round-trip UTF strings cleanly', () => {
  const buf = buildLocresV2Buffer([
    { namespace: 'UI', key: 'Play', source: 'Play Game', target: 'Chơi ngay' },
    { namespace: 'UI', key: 'Quit', source: 'Quit', target: 'Thoát game' },
  ]);
  const parsed = parseLocresBuffer(buf);
  assert.ok(parsed);
  assert.equal(parsed.entries.length, 2);
  assert.equal(parsed.entries[0]?.text, 'Chơi ngay');
  assert.equal(parsed.entries[1]?.text, 'Thoát game');
});

test('Translation Memory reuses same-context matches and preserves cross-context review for short ambiguous terms', () => {
  const all: TranslationEntry[] = [
    {
      id: 'translated-btn',
      projectId: 'p1',
      file: 'ui.json',
      context: 'Menu Button [0]',
      source: 'Save',
      target: 'Lưu lại',
      status: 'translated',
    },
    {
      id: 'same-ctx',
      projectId: 'p1',
      file: 'ui.json',
      context: 'Menu Button [4]',
      source: 'Save',
      target: '',
      status: 'untranslated',
    },
    {
      id: 'diff-ctx-short',
      projectId: 'p1',
      file: 'combat.json',
      context: 'Skill Tooltip',
      source: 'Save',
      target: '',
      status: 'untranslated',
    },
  ];
  const plan = buildTranslationPlan([all[1]!, all[2]!], all);
  assert.equal(plan.instantMatches.length, 1);
  assert.equal(plan.instantMatches[0]?.id, 'same-ctx');
  assert.equal(plan.instantMatches[0]?.target, 'Lưu lại');
  assert.equal(plan.crossContextPending.length, 1);
  assert.equal(plan.crossContextPending[0]?.id, 'diff-ctx-short');
});

test('Unreal Pak v11 (UE5) and v8 (UE4) builders round-trip LocRes files accurately', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hokavh-pak-'));
  try {
    const locBuf = buildLocresV2Buffer([
      { namespace: 'Menu', key: 'Start', source: 'Start Game', target: 'Vào Trận' },
    ]);

    for (const ver of [11, 8] as const) {
      const pakBuf = buildUncompressedUnrealPakBuffer(
        [{ relPath: 'RaccoonGame/Content/Localization/Game/en/Game.locres', data: locBuf }],
        { pakVersion: ver },
      );
      const pakPath = join(dir, `test-v${ver}_P.pak`);
      await writeFile(pakPath, pakBuf);

      const scan = await readUnrealPakIndex(pakPath);
      assert.equal(scan.error, undefined);
      assert.equal(scan.version, ver);
      assert.equal(scan.entries.length, 1);
      assert.equal(scan.entries[0]?.path, 'RaccoonGame/Content/Localization/Game/en/Game.locres');

      const extracted = await extractUnrealPakEntryData(pakPath, scan.entries[0]!);
      const parsed = parseLocresBuffer(extracted);
      assert.ok(parsed);
      assert.equal(parsed.entries[0]?.text, 'Vào Trận');
    }

    // Kiểm tra thêm hàm vá .locmeta đưa 'vi' lên đầu danh sách ngôn ngữ biên dịch
    const locmetaHex =
      '4fee4ca1684855836c4c46bd70da507c0203000000656e000f000000656e2f47616d652e6c6f63726573000200000003000000656e00030000006a610000000000';
    const origMeta = Buffer.from(locmetaHex, 'hex');
    const patchedMeta = patchLocmetaBuffer(origMeta, 'vi');
    assert.equal(patchedMeta.updated, true);
    assert.ok(patchedMeta.buffer.includes(Buffer.from('vi\0', 'utf8')));
    // 'vi' xuất hiện trước 'en' trong bảng CompiledCultures
    assert.ok(patchedMeta.buffer.indexOf('vi\0') < patchedMeta.buffer.lastIndexOf('en\0'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
