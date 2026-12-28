import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { detectTextEncoding } from '../electron/services/file-analyzer';
import { extractGameText } from '../electron/services/game-extraction';
import { buildLocalizationPackage } from '../electron/services/game-patcher';
import {
  extractStructuredUnityLocalizationObjects,
  parseUnityAssetsFile,
} from '../electron/services/unity-assets';

const pad4 = (n: number): number => (n + 3) & ~3;

function encodeUnityStr(str: string): Buffer {
  const b = Buffer.from(str, 'utf8');
  const out = Buffer.alloc(4 + pad4(b.length), 0);
  out.writeInt32LE(b.length, 0);
  b.copy(out, 4);
  return out;
}

function buildSyntheticUnityAssetsV22(objects: Array<{ pathId: bigint; classId: number; data: Buffer }>): Buffer {
  const typesBufParts: Buffer[] = [];
  const uniqueClasses = Array.from(new Set(objects.map((o) => o.classId)));
  const tc = Buffer.alloc(4);
  tc.writeInt32LE(uniqueClasses.length, 0);
  typesBufParts.push(tc);
  for (const cid of uniqueClasses) {
    const rec = Buffer.alloc(7 + (cid === 114 ? 16 : 0) + 16, 0);
    rec.writeInt32LE(cid, 0);
    rec.writeInt16LE(-1, 5);
    typesBufParts.push(rec);
  }

  const verStr = Buffer.from('2022.3.10f1\0', 'utf8');
  const platAndTree = Buffer.alloc(5, 0);
  platAndTree.writeUInt32LE(19, 0); // Win64
  const typesBuf = Buffer.concat(typesBufParts);

  const objCountBuf = Buffer.alloc(4);
  objCountBuf.writeInt32LE(objects.length, 0);
  const objMetaStart = 48 + verStr.length + platAndTree.length + typesBuf.length + 4;
  const objTablePad = pad4(objMetaStart) - objMetaStart;
  const objTableLen = objects.length * 24;
  const rawMetaEnd = objMetaStart + objTablePad + objTableLen;
  const dataOffset = (rawMetaEnd + 15) & ~15;

  const dataChunks: Buffer[] = [];
  const objTableParts: Buffer[] = [Buffer.alloc(objTablePad, 0)];
  let relOff = 0;

  for (const obj of objects) {
    const aligned = (relOff + 7) & ~7;
    if (aligned > relOff) {
      dataChunks.push(Buffer.alloc(aligned - relOff, 0));
      relOff = aligned;
    }
    const row = Buffer.alloc(24, 0);
    row.writeBigInt64LE(obj.pathId, 0);
    row.writeBigUInt64LE(BigInt(relOff), 8);
    row.writeUInt32LE(obj.data.length, 16);
    row.writeInt32LE(uniqueClasses.indexOf(obj.classId), 20);
    objTableParts.push(row);

    dataChunks.push(obj.data);
    relOff += obj.data.length;
  }

  const dataBuf = Buffer.concat(dataChunks);
  const totalFileSize = dataOffset + dataBuf.length;

  const hdr = Buffer.alloc(48, 0);
  hdr.writeUInt32BE(22, 8);
  hdr.writeBigUInt64BE(BigInt(totalFileSize), 24);
  hdr.writeBigUInt64BE(BigInt(dataOffset), 32);

  const metaPre = Buffer.concat([hdr, verStr, platAndTree, typesBuf, objCountBuf, ...objTableParts]);
  const prePad = Buffer.alloc(dataOffset - metaPre.length, 0);
  return Buffer.concat([metaPre, prePad, dataBuf]);
}

function buildI2LanguageSourceObject(
  terms: Array<{ term: string; en: string; fr: string }>,
  withDescription = false,
): Buffer {
  const parts: Buffer[] = [];
  // MonoBehaviour header (28 bytes) + m_Name + 12 bytes flags
  parts.push(Buffer.alloc(28, 0));
  parts.push(encodeUnityStr('I2Languages'));
  parts.push(Buffer.alloc(12, 0));

  const termCountBuf = Buffer.alloc(4);
  termCountBuf.writeInt32LE(terms.length, 0);
  parts.push(termCountBuf);

  for (const t of terms) {
    parts.push(encodeUnityStr(t.term));
    const typeBuf = Buffer.alloc(4);
    typeBuf.writeInt32LE(0, 0); // TermType.Text
    parts.push(typeBuf);
    if (withDescription) {
      parts.push(encodeUnityStr(''));
    }
    const lc = Buffer.alloc(4);
    lc.writeInt32LE(2, 0);
    parts.push(lc, encodeUnityStr(t.en), encodeUnityStr(t.fr));

    const fc = Buffer.alloc(4);
    fc.writeInt32LE(2, 0);
    parts.push(fc, Buffer.alloc(4, 0)); // 2 flag bytes + 2 pad bytes

    const tc = Buffer.alloc(4);
    tc.writeInt32LE(0, 0);
    parts.push(tc);
  }

  parts.push(Buffer.alloc(12, 0)); // CaseInsensitiveTerms / OnMissingTranslation / etc.
  const mLangCount = Buffer.alloc(4);
  mLangCount.writeInt32LE(2, 0);
  parts.push(
    mLangCount,
    encodeUnityStr('English'),
    encodeUnityStr('en'),
    Buffer.alloc(4, 0),
    encodeUnityStr('French'),
    encodeUnityStr('fr'),
    Buffer.alloc(4, 0),
  );
  return Buffer.concat(parts);
}

test('Unity I2 LanguageSourceAsset extracts English terms cleanly and patches via MonoBehaviour edits', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hokavh-i2-'));
  try {
    const dataDir = join(dir, 'MyGame_Data');
    const projectsDir = join(dir, 'projects');
    await mkdir(dataDir, { recursive: true });
    await mkdir(projectsDir, { recursive: true });

    // Thêm cả settings.ini để kiểm tra I2 vẫn chạy dù có file text khác
    await writeFile(join(dataDir, 'settings.ini'), '[Debug]\ndebug1 = test_val\n', 'utf8');

    const i2Obj = buildI2LanguageSourceObject([
      { term: 'UI/menu/play', en: 'Play Game', fr: 'Jouer' },
      { term: 'Dialogue/intro', en: 'Welcome to the haunted manor.', fr: 'Bienvenue dans le manoir.' },
    ]);
    const assetsBuf = buildSyntheticUnityAssetsV22([{ pathId: 1506n, classId: 114, data: i2Obj }]);
    await writeFile(join(dataDir, 'resources.assets'), assetsBuf);

    const extracted = await extractGameText({
      gamePath: dir,
      engine: 'Unity',
      scope: { dialogue: true, uiAndMenu: true, itemsAndSkills: true, systemNotes: false },
      skipEmptyOrNumeric: true,
    });

    const sources = extracted.entries.map((e) => e.source);
    assert.ok(sources.includes('Play Game'));
    assert.ok(sources.includes('Welcome to the haunted manor.'));
    assert.ok(!sources.includes('Jouer'), 'Must not extract French column when English is present');
    assert.ok(!sources.includes('test_val'), 'Must exclude *_Data/settings.ini');

    const pkg = await buildLocalizationPackage({
      projectId: 'p-i2',
      projectName: 'I2 Test',
      gameName: 'MyGame',
      gamePath: dir,
      engine: 'Unity',
      platform: 'Bản rời (DRM-Free)',
      version: '1.0.0',
      releaseNotes: 'test',
      preferSafeMod: true,
      useDirectXOverlay: false,
      projectsDir,
      fontName: 'Segoe UI',
      entries: extracted.entries.map((e) => ({
        ...e,
        target: e.source === 'Play Game' ? 'Chơi Ngay' : 'Chào mừng đến với trang viên ma ám.',
      })),
    });

    const patchedAssets = await readFile(join(pkg.packageDir, 'payload', 'MyGame_Data', 'resources.assets'));
    const reparsed = parseUnityAssetsFile(patchedAssets);
    assert.ok(reparsed);
    const reExtracted = extractStructuredUnityLocalizationObjects(patchedAssets, reparsed);
    assert.deepEqual(
      reExtracted.entries.map((e) => e.text),
      ['Chơi Ngay', 'Chào mừng đến với trang viên ma ám.'],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('detectTextEncoding does not misclassify binary buffers with many zero bytes as UTF-16LE', () => {
  const binaryInts = Buffer.alloc(256);
  for (let i = 0; i < 64; i += 1) {
    binaryInts.writeUInt32LE((i % 20) + 1, i * 4);
  }
  assert.equal(detectTextEncoding(binaryInts), 'binary');
});

test('extractGameText & buildLocalizationPackage support YAML, XLIFF, RESX, .strings, .vdf, semicolon CSV, and long XML', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hokavh-formats-'));
  try {
    const locDir = join(dir, 'locales');
    const projectsDir = join(dir, 'projects');
    await mkdir(locDir, { recursive: true });
    await mkdir(projectsDir, { recursive: true });

    await writeFile(
      join(locDir, 'ui.yaml'),
      'en:\n  menu:\n    start: "Start Adventure"\nfr:\n  menu:\n    start: "Commencer"\n',
      'utf8',
    );
    await writeFile(
      join(locDir, 'dialog.xliff'),
      '<?xml version="1.0"?><xliff><body><trans-unit id="1"><source>Hello Traveler</source></trans-unit></body></xliff>',
      'utf8',
    );
    await writeFile(
      join(locDir, 'strings.resx'),
      '<root><data name="Greeting"><value>Good Morning</value></data></root>',
      'utf8',
    );
    await writeFile(join(locDir, 'Localizable.strings'), '"BTN_OK" = "Confirm Action";\n', 'utf8');
    await writeFile(join(locDir, 'game_english.vdf'), '"lang"\n{\n"Tokens"\n{\n"K1" "Open Door"\n}\n}\n', 'utf8');
    await writeFile(join(locDir, 'table.csv'), 'Key;English;French\nK1;Iron Sword;Épée de fer\n', 'utf8');

    const longText = 'A'.repeat(450) + ' long story paragraph.';
    await writeFile(join(locDir, 'lore.xml'), `<book><chapter>${longText}</chapter></book>`, 'utf8');

    const extracted = await extractGameText({
      gamePath: dir,
      engine: 'Khác',
      scope: { dialogue: true, uiAndMenu: true, itemsAndSkills: true, systemNotes: false },
      skipEmptyOrNumeric: true,
    });

    const sources = extracted.entries.map((e) => e.source);
    assert.ok(sources.includes('Start Adventure'));
    assert.ok(!sources.includes('Commencer'), 'Should skip French YAML branch when English is present');
    assert.ok(sources.includes('Hello Traveler'));
    assert.ok(sources.includes('Good Morning'));
    assert.ok(sources.includes('Confirm Action'));
    assert.ok(sources.includes('Open Door'));
    assert.ok(sources.includes('Iron Sword'));
    assert.ok(sources.includes(longText), 'Should extract XML text longer than 400 chars');

    const mapTarget = (s: string): string => {
      if (s === 'Start Adventure') return 'Bắt Đầu Phiêu Lưu';
      if (s === 'Hello Traveler') return 'Xin chào lữ khách';
      if (s === 'Good Morning') return 'Chào buổi sáng';
      if (s === 'Confirm Action') return 'Xác nhận hành động';
      if (s === 'Open Door') return 'Mở Cửa';
      if (s === 'Iron Sword') return 'Kiếm Sắt';
      if (s === longText) return 'Đoạn cốt truyện dài tiếng Việt.';
      return s;
    };

    const pkg = await buildLocalizationPackage({
      projectId: 'p-fmt',
      projectName: 'Formats Test',
      gameName: 'FmtGame',
      gamePath: dir,
      engine: 'Khác',
      platform: 'Bản rời (DRM-Free)',
      version: '1.0.0',
      releaseNotes: 'test',
      preferSafeMod: true,
      useDirectXOverlay: false,
      projectsDir,
      fontName: 'Segoe UI',
      entries: extracted.entries.map((e) => ({ ...e, target: mapTarget(e.source) })),
    });

    const payloadLoc = join(pkg.packageDir, 'payload', 'locales');
    assert.match(await readFile(join(payloadLoc, 'ui.yaml'), 'utf8'), /Bắt Đầu Phiêu Lưu/);
    assert.match(await readFile(join(payloadLoc, 'dialog.xliff'), 'utf8'), /Xin chào lữ khách/);
    assert.match(await readFile(join(payloadLoc, 'strings.resx'), 'utf8'), /Chào buổi sáng/);
    assert.match(await readFile(join(payloadLoc, 'Localizable.strings'), 'utf8'), /Xác nhận hành động/);
    assert.match(await readFile(join(payloadLoc, 'game_english.vdf'), 'utf8'), /Mở Cửa/);
    assert.match(await readFile(join(payloadLoc, 'table.csv'), 'utf8'), /K1;Kiếm Sắt;Épée de fer/);
    assert.match(await readFile(join(payloadLoc, 'lore.xml'), 'utf8'), /Đoạn cốt truyện dài tiếng Việt\./);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
