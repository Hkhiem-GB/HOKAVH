import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { deflateSync } from 'node:zlib';
import {
  extractElectronAsarEntry,
  extractGodotBinaryTranslationStrings,
  extractGodotGdScriptStrings,
  extractRenPyRpycStrings,
  readElectronAsarIndex,
} from '../electron/services/archive-parsers';
import { detectTextEncoding } from '../electron/services/file-analyzer';
import { extractGameText } from '../electron/services/game-extraction';
import { buildLocalizationPackage } from '../electron/services/game-patcher';
import {
  extractStructuredUnityLocalizationObjects,
  parseUnityAssetsFile,
  scanUnityMonoBehaviourStrings,
} from '../electron/services/unity-assets';
import { buildSystemPrompt } from '../electron/services/ai-prompt-builder';
import {
  buildInstallBatchScript,
  buildUninstallBatchScript,
  exportShareableZip,
  importShareablePackage,
} from '../electron/services/package-share';
import { resolveVietnameseLanguageName } from '../src/utils/language-names';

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

function buildSyntheticAsar(files: Record<string, Buffer>): Buffer {
  const manifestFiles: Record<string, { offset: string; size: number }> = {};
  const chunks: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    manifestFiles[name] = { offset: String(offset), size: content.length };
    chunks.push(content);
    offset += content.length;
  }
  const jsonBuf = Buffer.from(JSON.stringify({ files: manifestFiles }), 'utf8');
  const alignedLen = (jsonBuf.length + 3) & ~3;
  const headerSize = alignedLen + 8;
  const hdr = Buffer.alloc(16 + alignedLen, 0);
  hdr.writeUInt32LE(4, 0);
  hdr.writeUInt32LE(headerSize, 4);
  hdr.writeUInt32LE(headerSize - 4, 8);
  hdr.writeUInt32LE(jsonBuf.length, 12);
  jsonBuf.copy(hdr, 16);
  return Buffer.concat([hdr, ...chunks]);
}

test('extractGameText returns explicit missing-directory note for disconnected or nonexistent gamePath', async () => {
  const missingPath = join(tmpdir(), `hokavh-missing-${Date.now()}`);
  const result = await extractGameText({
    gamePath: missingPath,
    engine: 'Unity',
    scope: { dialogue: true, uiAndMenu: true, itemsAndSkills: true, systemNotes: true },
    skipEmptyOrNumeric: true,
  });
  assert.equal(result.entries.length, 0);
  assert.match(result.note ?? '', /không tồn tại/i);
});

test('extractGameText handles nested LinkNeverDie wrapper folder without skipping Unity *_Data', async () => {
  const outerDir = await mkdtemp(join(tmpdir(), 'hokavh-lnd-'));
  try {
    const innerWrapper = join(outerDir, 'Invokyr.v0.45.2_LinkNeverDie.Com');
    const dataDir = join(innerWrapper, 'Invokyr_Data');
    const crackDir = join(innerWrapper, 'Install-Cr');
    await mkdir(dataDir, { recursive: true });
    await mkdir(crackDir, { recursive: true });

    const i2Buf = buildI2LanguageSourceObject([
      { term: 'MENU/START', en: 'Begin Investigation', fr: 'Commencer' },
      { term: 'NOTE/01', en: 'The ritual chamber is locked.', fr: 'Verrouillé' },
    ]);
    const assetsBuf = buildSyntheticUnityAssetsV22([{ pathId: 10n, classId: 114, data: i2Buf }]);
    await writeFile(join(dataDir, 'resources.assets'), assetsBuf);
    await writeFile(join(crackDir, 'readme.txt'), 'LinkNeverDie crack instructions should stay skipped', 'utf8');

    const extracted = await extractGameText({
      gamePath: outerDir,
      engine: 'Unity',
      scope: { dialogue: true, uiAndMenu: true, itemsAndSkills: true, systemNotes: true },
      skipEmptyOrNumeric: true,
    });

    const sources = extracted.entries.map((e) => e.source);
    assert.ok(sources.includes('Begin Investigation'));
    assert.ok(sources.includes('The ritual chamber is locked.'));
    assert.ok(!sources.some((s) => s.includes('LinkNeverDie crack')));
  } finally {
    await rm(outerDir, { recursive: true, force: true });
  }
});

test('extractGameText & buildLocalizationPackage handle ASAR, Lua, JS i18n, Twine HTML, and Markdown', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hokavh-scripts-'));
  try {
    const resDir = join(dir, 'resources');
    const locDir = join(dir, 'locales');
    const projectsDir = join(dir, 'projects');
    await mkdir(resDir, { recursive: true });
    await mkdir(locDir, { recursive: true });
    await mkdir(projectsDir, { recursive: true });

    const asarBuf = buildSyntheticAsar({
      'locales/en.json': Buffer.from(JSON.stringify({ greeting: 'Welcome aboard' }), 'utf8'),
    });
    await writeFile(join(resDir, 'app.asar'), asarBuf);
    await writeFile(
      join(locDir, 'strings.lua'),
      'return {\n  title = "Dragon Quest",\n  ["btn_play"] = "Play Now",\n}\n',
      'utf8',
    );
    await writeFile(join(locDir, 'en.js'), 'export default {\n  hero: "Knight Errant",\n};\n', 'utf8');
    await writeFile(
      join(dir, 'story.html'),
      '<html><body><tw-storydata><tw-passagedata name="Start">You awaken inside an ancient vault.</tw-passagedata></tw-storydata></body></html>',
      'utf8',
    );
    await writeFile(join(locDir, 'codex.md'), '# Lost Archive\n\nLong ago the citadel fell.\n', 'utf8');

    const extracted = await extractGameText({
      gamePath: dir,
      engine: 'Khác',
      scope: { dialogue: true, uiAndMenu: true, itemsAndSkills: true, systemNotes: true },
      skipEmptyOrNumeric: true,
    });

    const sources = extracted.entries.map((e) => e.source);
    assert.ok(sources.includes('Welcome aboard'));
    assert.ok(sources.includes('Dragon Quest'));
    assert.ok(sources.includes('Play Now'));
    assert.ok(sources.includes('Knight Errant'));
    assert.ok(sources.includes('You awaken inside an ancient vault.'));
    assert.ok(sources.includes('Lost Archive'));
    assert.ok(sources.includes('Long ago the citadel fell.'));

    const trans: Record<string, string> = {
      'Welcome aboard': 'Chào mừng lên tàu',
      'Dragon Quest': 'Hành Trình Rồng',
      'Play Now': 'Chơi Ngay',
      'Knight Errant': 'Hiệp Sĩ Lang Thang',
      'You awaken inside an ancient vault.': 'Bạn tỉnh dậy trong một hầm cổ.',
      'Lost Archive': 'Lưu Trữ Thất Lạc',
      'Long ago the citadel fell.': 'Từ lâu thành cổ đã sụp đổ.',
    };

    const pkg = await buildLocalizationPackage({
      projectId: 'p-scripts',
      projectName: 'Scripts Test',
      gameName: 'ScriptGame',
      gamePath: dir,
      engine: 'Khác',
      platform: 'Bản rời (DRM-Free)',
      version: '1.0.0',
      releaseNotes: 'test',
      preferSafeMod: true,
      useDirectXOverlay: false,
      projectsDir,
      fontName: 'Segoe UI',
      entries: extracted.entries.map((e) => ({ ...e, target: trans[e.source] ?? e.source })),
    });

    assert.match(await readFile(join(pkg.packageDir, 'payload', 'locales', 'strings.lua'), 'utf8'), /Hành Trình Rồng/);
    assert.match(await readFile(join(pkg.packageDir, 'payload', 'locales', 'en.js'), 'utf8'), /Hiệp Sĩ Lang Thang/);
    assert.match(await readFile(join(pkg.packageDir, 'payload', 'story.html'), 'utf8'), /Bạn tỉnh dậy trong một hầm cổ\./);
    assert.match(await readFile(join(pkg.packageDir, 'payload', 'locales', 'codex.md'), 'utf8'), /# Lưu Trữ Thất Lạc/);

    const patchedAsar = join(pkg.packageDir, 'payload', 'resources', 'app.asar');
    const asarIndex = await readElectronAsarIndex(patchedAsar);
    const enEntry = asarIndex.find((x) => x.path.endsWith('locales/en.json'));
    assert.ok(enEntry);
    const enJson = JSON.parse((await extractElectronAsarEntry(patchedAsar, enEntry)).toString('utf8')) as { greeting: string };
    assert.equal(enJson.greeting, 'Chào mừng lên tàu');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('RenPy .rpyc pickle extractor and Godot .gd/.translation extractors recover strings', () => {
  // Minimal Ren'Py RPC2 header + slot1 zlib compressed pickle with SHORT_BINUNICODE string
  const textBytes = Buffer.from('Speak with the oracle.', 'utf8');
  const pickle = Buffer.concat([
    Buffer.from([0x80, 0x02, 0x8c, textBytes.length]),
    textBytes,
    Buffer.from([0x2e]),
  ]);
  const compressed = deflateSync(pickle);
  const rpc2Hdr = Buffer.alloc(10 + 12 + 12, 0);
  rpc2Hdr.write('RENPY RPC2', 0, 'ascii');
  rpc2Hdr.writeUInt32LE(1, 10);
  rpc2Hdr.writeUInt32LE(rpc2Hdr.length, 14);
  rpc2Hdr.writeUInt32LE(compressed.length, 18);
  const rpycStrings = extractRenPyRpycStrings(Buffer.concat([rpc2Hdr, compressed]));
  assert.deepEqual(rpycStrings, ['Speak with the oracle.']);

  const gdStrings = extractGodotGdScriptStrings(
    'label.text = tr("Enter the gate")\nnpc.dialog_text = "Stay alert, traveler."\n',
  );
  assert.deepEqual(
    gdStrings.map((x) => x.source),
    ['Enter the gate', 'Stay alert, traveler.'],
  );

  // Minimal Godot RSRC binary buffer containing a 4-byte length-prefixed UTF-8 string
  const rsrcText = Buffer.from('Forge of Stars\0', 'utf8');
  const rsrcRec = Buffer.alloc(20 + 4 + rsrcText.length, 0);
  rsrcRec.write('RSRC', 0, 'ascii');
  rsrcRec.writeInt32LE(rsrcText.length, 20);
  rsrcText.copy(rsrcRec, 24);
  assert.deepEqual(extractGodotBinaryTranslationStrings(rsrcRec), ['Forge of Stars']);
});

test('scanUnityMonoBehaviourStrings filters internal Unity engine scripts such as InputActionAsset', () => {
  const hdr1 = Buffer.alloc(28, 0);
  hdr1.writeBigInt64LE(101n, 20); // m_Script.m_PathID = 101
  const inputScriptBuf = Buffer.concat([
    hdr1,
    encodeUnityStr('PlayerInputActions'),
    encodeUnityStr('Navigate Around UI'),
  ]);
  const hdr2 = Buffer.alloc(28, 0);
  hdr2.writeBigInt64LE(102n, 20); // m_Script.m_PathID = 102
  const uiDialogBuf = Buffer.concat([
    hdr2,
    encodeUnityStr('IntroDialog'),
    encodeUnityStr('Press E to inspect the altar.'),
  ]);
  const assetsBuf = buildSyntheticUnityAssetsV22([
    { pathId: 1n, classId: 114, data: inputScriptBuf },
    { pathId: 2n, classId: 114, data: uiDialogBuf },
  ]);
  const parsed = parseUnityAssetsFile(assetsBuf);
  assert.ok(parsed);
  const scriptMap = new Map<string, string>([
    ['101', 'InputActionAsset'],
    ['102', 'IntroDialogueBehaviour'],
  ]);
  const found = scanUnityMonoBehaviourStrings(assetsBuf, parsed, scriptMap);
  const texts = found.map((f) => f.text);
  assert.ok(!texts.includes('Navigate Around UI'));
  assert.ok(texts.includes('Press E to inspect the altar.'));
});

test('resolveVietnameseLanguageName and AI prompt enforce Vietnamese translation for native language autonyms', () => {
  assert.equal(resolveVietnameseLanguageName('한국어', 'I2 [language/korean]'), 'Tiếng Hàn');
  assert.equal(resolveVietnameseLanguageName('Polski', 'I2 [language/polish]'), 'Tiếng Ba Lan');
  assert.equal(resolveVietnameseLanguageName('Українська', 'I2 [language/ukrainian]'), 'Tiếng Ukraina');
  assert.equal(resolveVietnameseLanguageName('English', 'I2 [language/english]'), 'Tiếng Anh');
  assert.equal(resolveVietnameseLanguageName('Polish', 'item/upgrade_sword', 'items.json'), null);

  const prompt = buildSystemPrompt({
    provider: 'gemini',
    model: 'gemini-3.5-flash-lite',
    sourceLanguage: 'Tiếng Anh',
    targetLanguage: 'Tiếng Việt',
    styleName: 'Tự nhiên',
    gameName: 'Invokyr',
    entries: [],
    glossary: [],
  });
  assert.match(prompt, /BẮT BUỘC dịch TẤT CẢ tên ngôn ngữ sang tiếng Việt/);
  assert.match(prompt, /한국어/);
});

test('buildLocalizationPackage does not append HOKAVH credits to settings or title strings by default', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hokavh-no-credit-spam-'));
  try {
    const locDir = join(dir, 'locales');
    const projectsDir = join(dir, 'projects');
    await mkdir(locDir, { recursive: true });
    await mkdir(projectsDir, { recursive: true });

    await writeFile(
      join(locDir, 'en.json'),
      JSON.stringify({
        settings: { title: 'Audio Settings', system: 'System Options' },
        main: { copyright: 'Copyright 2026 Studio' },
      }),
      'utf8',
    );

    const extracted = await extractGameText({
      gamePath: dir,
      engine: 'Khác',
      scope: { dialogue: true, uiAndMenu: true, itemsAndSkills: true, systemNotes: true },
      skipEmptyOrNumeric: true,
    });

    const mapTarget = (src: string) => {
      if (src === 'Audio Settings') return 'Cài đặt âm thanh';
      if (src === 'System Options') return 'Tùy chọn hệ thống';
      return 'Bản quyền 2026 Studio';
    };

    const pkg = await buildLocalizationPackage({
      projectId: 'p-nocredit',
      projectName: 'No Credit Spam Test',
      gameName: 'NoSpamGame',
      gamePath: dir,
      engine: 'Khác',
      platform: 'Bản rời (DRM-Free)',
      version: '1.0.0',
      releaseNotes: 'test',
      preferSafeMod: true,
      useDirectXOverlay: false,
      creditsText: 'Việt hóa bởi HOKAVH',
      projectsDir,
      fontName: 'Segoe UI',
      entries: extracted.entries.map((e) => ({ ...e, target: mapTarget(e.source) })),
    });

    const patchedJson = JSON.parse(
      await readFile(join(pkg.packageDir, 'payload', 'locales', 'en.json'), 'utf8'),
    ) as { settings: { title: string; system: string }; main: { copyright: string } };
    assert.equal(patchedJson.settings.title, 'Cài đặt âm thanh');
    assert.equal(patchedJson.settings.system, 'Tùy chọn hệ thống');
    assert.equal(patchedJson.main.copyright, 'Bản quyền 2026 Studio');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('share zip install and uninstall WinForms modal batch scripts extract cleanly and pass PowerShell parser', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hokavh-bat-gui-'));
  try {
    const execFileAsync = promisify(execFile);
    const installBat = buildInstallBatchScript();
    const uninstallBat = buildUninstallBatchScript();

    const installPath = join(dir, 'Cai_Viet_Hoa.bat');
    const uninstallPath = join(dir, 'Go_Viet_Hoa.bat');
    await writeFile(installPath, installBat, 'utf8');
    await writeFile(uninstallPath, uninstallBat, 'utf8');

    for (const [label, p] of [
      ['Cai_Viet_Hoa.bat', installPath],
      ['Go_Viet_Hoa.bat', uninstallPath],
    ] as const) {
      const verifyPs = [
        `$raw = Get-Content -LiteralPath '${p.replace(/'/g, "''")}' -Raw -Encoding UTF8`,
        "$m = '#' + 'HOKAVH_PS_START\\r?\\n'",
        '$parts = $raw -split $m, 2',
        'if ($parts.Count -ne 2 -or [string]::IsNullOrWhiteSpace($parts[1])) { throw "Split failed" }',
        '$errors = $null',
        '$null = [System.Management.Automation.Language.Parser]::ParseInput($parts[1], [ref]$null, [ref]$errors)',
        'if ($errors -and $errors.Count -gt 0) { throw ($errors[0].Message) }',
        'Write-Output "OK"',
      ].join('; ');
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(verifyPs, 'utf16le').toString('base64')],
        { windowsHide: true },
      );
      assert.equal(stdout.trim(), 'OK', `${label} should parse cleanly in PowerShell`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('exportShareableZip & importShareablePackage support PKZIP password protection end-to-end', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hokavh-zip-pwd-'));
  try {
    const pkgDir = join(dir, 'pkg');
    const payloadDir = join(pkgDir, 'payload', 'locales');
    const projectsDir = join(dir, 'projects');
    await mkdir(payloadDir, { recursive: true });
    await mkdir(projectsDir, { recursive: true });

    await writeFile(join(payloadDir, 'en.json'), JSON.stringify({ hello: 'Xin chào' }), 'utf8');
    await writeFile(
      join(pkgDir, 'hokapack-manifest.json'),
      JSON.stringify({
        packageId: 'pwd-pkg',
        packageName: 'pwd-pkg.hokapack',
        projectId: 'p1',
        gameName: 'SecretGame',
        engine: 'Khác',
        platform: 'Bản rời (DRM-Free)',
        version: '1.0.0',
        releaseNotes: 'Encrypted share test',
        preferSafeMod: true,
        translatedCount: 1,
        builtAt: new Date().toISOString(),
        files: [
          {
            packageRelative: 'locales/en.json',
            gameRelative: 'locales/en.json',
            mode: 'replace',
          },
        ],
      }),
      'utf8',
    );

    const zipPath = join(dir, 'SecretGame-share.zip');
    const exported = await exportShareableZip({
      packageDir: pkgDir,
      targetZipPath: zipPath,
      password: 'Hokavh@2026',
    });
    assert.equal(exported.isPasswordProtected, true);

    const noPwdRes = await importShareablePackage({
      sourceFilePath: zipPath,
      projectsDir,
    });
    assert.equal(noPwdRes.needsPassword, true);
    assert.equal(noPwdRes.wrongPassword, false);

    const wrongPwdRes = await importShareablePackage({
      sourceFilePath: zipPath,
      projectsDir,
      password: 'wrong-password',
    });
    assert.equal(wrongPwdRes.needsPassword, true);
    assert.equal(wrongPwdRes.wrongPassword, true);

    const okRes = await importShareablePackage({
      sourceFilePath: zipPath,
      projectsDir,
      password: 'Hokavh@2026',
    });
    assert.equal(okRes.needsPassword, undefined);
    assert.equal(okRes.gameName, 'SecretGame');
    assert.equal(okRes.translatedCount, 1);
    const extractedJson = JSON.parse(
      await readFile(join(okRes.packageDir, 'payload', 'locales', 'en.json'), 'utf8'),
    ) as { hello: string };
    assert.equal(extractedJson.hello, 'Xin chào');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
