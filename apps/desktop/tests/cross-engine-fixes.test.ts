import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  extractGodotPckEntry,
  extractUnityFsSerializedBlobs,
  patchGodotPckEntries,
  patchUnityFsBundle,
  readGodotPckIndex,
} from '../electron/services/archive-parsers.ts';
import { extractGameText } from '../electron/services/game-extraction.ts';
import { buildLocalizationPackage } from '../electron/services/game-patcher.ts';
import {
  buildLocresV2Buffer,
  buildUncompressedUnrealPakBuffer,
  extractUnrealPakEntryData,
  parseLocresBuffer,
  readUnrealPakIndex,
} from '../electron/services/unreal-assets.ts';

function buildMinimalGodotPckV2(files: Array<{ path: string; data: Buffer }>): Buffer {
  const outHeader = Buffer.alloc(96, 0);
  outHeader.write('GDPC', 0, 'ascii');
  outHeader.writeUInt32LE(2, 4);
  outHeader.writeUInt32LE(4, 8);
  outHeader.writeUInt32LE(3, 12);
  outHeader.writeUInt32LE(0, 16);

  const countBuf = Buffer.alloc(4);
  countBuf.writeUInt32LE(files.length, 0);
  const dirParts: Buffer[] = [countBuf];
  const metaOffsets: number[] = [];
  let dirCur = 4;

  for (const f of files) {
    const rawPath = Buffer.from(`res://${f.path}`, 'utf8');
    const paddedLen = (rawPath.length + 3) & ~3;
    const pathBuf = Buffer.alloc(paddedLen, 0);
    rawPath.copy(pathBuf);
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32LE(paddedLen, 0);
    dirParts.push(lenBuf, pathBuf);
    dirCur += 4 + paddedLen;
    metaOffsets.push(dirCur);
    dirParts.push(Buffer.alloc(36, 0));
    dirCur += 36;
  }

  const dirBuf = Buffer.concat(dirParts);
  const filesBase = (96 + dirBuf.length + 15) & ~15;
  outHeader.writeBigUInt64LE(BigInt(filesBase), 24);
  const prePad = Buffer.alloc(filesBase - (96 + dirBuf.length), 0);

  const dataChunks: Buffer[] = [];
  let cursor = 0;
  for (let i = 0; i < files.length; i += 1) {
    const f = files[i]!;
    const metaOff = metaOffsets[i]!;
    dirBuf.writeBigUInt64LE(BigInt(cursor), metaOff);
    dirBuf.writeBigUInt64LE(BigInt(f.data.length), metaOff + 8);
    createHash('md5').update(f.data).digest().copy(dirBuf, metaOff + 16, 0, 16);

    dataChunks.push(f.data);
    cursor += f.data.length;
    const aligned = (cursor + 15) & ~15;
    if (aligned > cursor) {
      dataChunks.push(Buffer.alloc(aligned - cursor, 0));
      cursor = aligned;
    }
  }

  return Buffer.concat([outHeader, dirBuf, prePad, ...dataChunks]);
}

function buildMinimalUnityFsBundle(blobs: Array<{ name: string; data: Buffer }>): Buffer {
  const biParts: Buffer[] = [Buffer.alloc(16, 0)];
  const totalData = blobs.reduce((acc, b) => acc + b.data.length, 0);
  const blkCnt = Buffer.alloc(4);
  blkCnt.writeInt32BE(1, 0);
  const blkRec = Buffer.alloc(10);
  blkRec.writeUInt32BE(totalData, 0);
  blkRec.writeUInt32BE(totalData, 4);
  blkRec.writeUInt16BE(0, 8);
  const dirCnt = Buffer.alloc(4);
  dirCnt.writeInt32BE(blobs.length, 0);
  biParts.push(blkCnt, blkRec, dirCnt);

  let off = 0;
  for (const b of blobs) {
    const rec = Buffer.alloc(20);
    rec.writeBigInt64BE(BigInt(off), 0);
    rec.writeBigInt64BE(BigInt(b.data.length), 8);
    rec.writeUInt32BE(4, 16);
    biParts.push(rec, Buffer.from(`${b.name}\0`, 'utf8'));
    off += b.data.length;
  }

  const biBuf = Buffer.concat(biParts);
  const sig = Buffer.from('UnityFS\0', 'utf8');
  const uVer = Buffer.from('5.x.x\0', 'utf8');
  const eVer = Buffer.from('2022.3.10f1\0', 'utf8');
  const prefixLen = sig.length + 4 + uVer.length + eVer.length + 8 + 4 + 4 + 4;
  const hdrPad = ((prefixLen + 15) & ~15) - prefixLen;
  const biEnd = prefixLen + hdrPad + biBuf.length;
  const dataPad = ((biEnd + 15) & ~15) - biEnd;
  const totalSize = biEnd + dataPad + totalData;

  const hdr = Buffer.alloc(prefixLen + hdrPad, 0);
  let p = 0;
  sig.copy(hdr, p);
  p += sig.length;
  hdr.writeUInt32BE(8, p);
  p += 4;
  uVer.copy(hdr, p);
  p += uVer.length;
  eVer.copy(hdr, p);
  p += eVer.length;
  hdr.writeBigInt64BE(BigInt(totalSize), p);
  p += 8;
  hdr.writeUInt32BE(biBuf.length, p);
  p += 4;
  hdr.writeUInt32BE(biBuf.length, p);
  p += 4;
  hdr.writeUInt32BE(0x240, p);

  return Buffer.concat([
    hdr,
    biBuf,
    ...(dataPad > 0 ? [Buffer.alloc(dataPad, 0)] : []),
    ...blobs.map((b) => b.data),
  ]);
}

test('Unreal replace-last preserves full en/Game.locres keyset when target culture has fewer keys', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hokavh-ccs-fullkeys-'));
  try {
    const gameDir = join(dir, 'GameRoot');
    const paksDir = join(gameDir, 'MyGame', 'Content', 'Paks');
    const projectsDir = join(dir, 'projects');
    mkdirSync(paksDir, { recursive: true });
    mkdirSync(projectsDir, { recursive: true });

    const enLocres = buildLocresV2Buffer([
      { namespace: '', key: 'K1', source: 'Start', target: 'Start' },
      { namespace: '', key: 'K2', source: 'New Feature', target: 'New Feature' },
    ]);
    // Mô phỏng zh-Hant thiếu khóa K2 như CashCleanerSimulator
    const zhLocres = buildLocresV2Buffer([
      { namespace: '', key: 'K1', source: 'Start', target: '開始' },
    ]);
    // Plugin có culture cuối khác (tr) không được ghi đè Game.locres (zh-Hant)
    const pluginEnLocres = buildLocresV2Buffer([
      { namespace: 'Plug', key: 'P1', source: 'Auto', target: 'Auto' },
    ]);
    const pluginTrLocres = buildLocresV2Buffer([
      { namespace: 'Plug', key: 'P1', source: 'Auto', target: 'Otomatik' },
    ]);

    const basePak = buildUncompressedUnrealPakBuffer(
      [
        { relPath: 'MyGame/Content/UI/MainMenu.uasset', data: Buffer.from('UASSET', 'utf8') },
        { relPath: 'MyGame/Content/Localization/Game/en/Game.locres', data: enLocres },
        { relPath: 'MyGame/Content/Localization/Game/zh-Hant/Game.locres', data: zhLocres },
        { relPath: 'MyGame/Plugins/Extra/Content/Localization/Extra/en/Extra.locres', data: pluginEnLocres },
        { relPath: 'MyGame/Plugins/Extra/Content/Localization/Extra/tr/Extra.locres', data: pluginTrLocres },
      ],
      { pakVersion: 11 },
    );
    writeFileSync(join(paksDir, 'MyGame-Windows.pak'), basePak);

    const pakRel = 'MyGame/Content/Paks/MyGame-Windows.pak';
    const pkg = await buildLocalizationPackage({
      projectId: 'p1',
      projectName: 'Test',
      gameName: 'MyGame',
      gamePath: gameDir,
      engine: 'Unreal Engine',
      platform: 'Bản rời (DRM-Free)',
      version: '1.0.0',
      releaseNotes: 'test',
      preferSafeMod: true,
      addAndSelectVietnamese: true,
      showCreditsBanner: false,
      appendTitleCredit: false,
      useDirectXOverlay: false,
      projectsDir,
      fontName: 'Segoe UI',
      entries: [
        {
          id: '1',
          file: `${pakRel}::MyGame/Content/Localization/Game/en/Game.locres`,
          context: 'UE LocRes [::K1]',
          source: 'Start',
          target: 'Bắt đầu',
        },
        {
          id: '2',
          file: `${pakRel}::MyGame/Content/Localization/Game/en/Game.locres`,
          context: 'UE LocRes [::K2]',
          source: 'New Feature',
          target: 'Tính năng mới',
        },
        {
          id: '3',
          file: `${pakRel}::MyGame/Plugins/Extra/Content/Localization/Extra/en/Extra.locres`,
          context: 'UE LocRes [Plug::P1]',
          source: 'Auto',
          target: 'Tự động',
        },
      ],
    });

    const manifest = JSON.parse(
      readFileSync(join(pkg.packageDir, 'hokapack-manifest.json'), 'utf8'),
    ) as { unrealPostInstall?: { targetCulture: string } };
    assert.equal(manifest.unrealPostInstall?.targetCulture, 'zh-Hant');

    const modPak = join(pkg.packageDir, 'payload', 'MyGame', 'Content', 'Paks', 'HOKAVH_Vi_999_P.pak');
    const scan = await readUnrealPakIndex(modPak);
    const zhEntry = scan.entries.find((e) => e.path.endsWith('/zh-Hant/Game.locres'));
    const viEntry = scan.entries.find((e) => e.path.endsWith('/vi/Game.locres'));
    assert.ok(zhEntry);
    assert.ok(viEntry);

    const zhParsed = parseLocresBuffer(await extractUnrealPakEntryData(modPak, zhEntry));
    const viParsed = parseLocresBuffer(await extractUnrealPakEntryData(modPak, viEntry));
    assert.equal(zhParsed?.entries.length, 2, 'zh-Hant must contain all keys including K2');
    assert.equal(viParsed?.entries.length, 2, 'vi must contain all keys including K2');
    assert.equal(zhParsed?.entries.find((e) => e.key === 'K2')?.text, 'Tính năng mới');
    assert.equal(viParsed?.entries.find((e) => e.key === 'K2')?.text, 'Tính năng mới');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Godot .pck extraction and repacking preserves structure and patches translations', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hokavh-godot-pck-'));
  try {
    const gameDir = join(dir, 'GodotGame');
    const projectsDir = join(dir, 'projects');
    mkdirSync(gameDir, { recursive: true });
    mkdirSync(projectsDir, { recursive: true });

    const pckBuf = buildMinimalGodotPckV2([
      {
        path: 'scenes/main.tscn',
        data: Buffer.from('[node name="Btn"]\ntext = "Play Game"\n', 'utf8'),
      },
      {
        path: 'locale/en.po',
        data: Buffer.from('msgid "Options"\nmsgstr "Options"\n', 'utf8'),
      },
    ]);
    const pckPath = join(gameDir, 'game.pck');
    writeFileSync(pckPath, pckBuf);

    const extracted = await extractGameText({
      gamePath: gameDir,
      engine: 'Godot',
      scope: { dialogue: true, uiAndMenu: true, itemsAndSkills: true, systemNotes: true },
      skipEmptyOrNumeric: true,
    });
    assert.ok(extracted.entries.some((e) => e.source === 'Play Game'));
    assert.ok(extracted.entries.some((e) => e.source === 'Options'));

    const pkg = await buildLocalizationPackage({
      projectId: 'p-godot',
      projectName: 'Godot Test',
      gameName: 'GodotGame',
      gamePath: gameDir,
      engine: 'Godot',
      platform: 'Bản rời (DRM-Free)',
      version: '1.0.0',
      releaseNotes: 'test',
      preferSafeMod: true,
      addAndSelectVietnamese: true,
      showCreditsBanner: false,
      appendTitleCredit: false,
      useDirectXOverlay: false,
      projectsDir,
      fontName: 'Segoe UI',
      entries: extracted.entries.map((e) => ({
        ...e,
        target: e.source === 'Play Game' ? 'Chơi ngay' : 'Tùy chọn',
      })),
    });

    const patchedPck = join(pkg.packageDir, 'payload', 'game.pck');
    assert.ok(existsSync(patchedPck), 'Patched game.pck must be emitted in payload');

    const pckEntries = await readGodotPckIndex(patchedPck);
    const sceneEntry = pckEntries.find((e) => e.path === 'scenes/main.tscn');
    const poEntry = pckEntries.find((e) => e.path === 'locale/en.po');
    assert.ok(sceneEntry);
    assert.ok(poEntry);
    assert.ok((await extractGodotPckEntry(patchedPck, sceneEntry)).toString('utf8').includes('Chơi ngay'));
    assert.ok((await extractGodotPckEntry(patchedPck, poEntry)).toString('utf8').includes('Tùy chọn'));

    const directDest = join(dir, 'direct.pck');
    const count = await patchGodotPckEntries(
      pckPath,
      directDest,
      new Map([['scenes/main.tscn', Buffer.from('[node name="Btn"]\ntext = "Xin chao"\n', 'utf8')]]),
    );
    assert.equal(count, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('UnityFS bundle repacking round-trips modified CAB blobs cleanly', () => {
  const orig = buildMinimalUnityFsBundle([
    { name: 'CAB-test-1', data: Buffer.from('hello-blob-1', 'utf8') },
    { name: 'CAB-test-2', data: Buffer.from('hello-blob-2', 'utf8') },
  ]);
  const rebuilt = patchUnityFsBundle(
    orig,
    new Map([['CAB-test-1', Buffer.from('updated-larger-blob-payload-123456', 'utf8')]]),
  );
  assert.equal(rebuilt.patchedCount, 1);

  const blobs = extractUnityFsSerializedBlobs(rebuilt.buffer);
  assert.equal(blobs.length, 2);
  assert.equal(blobs[0]?.data.toString('utf8'), 'updated-larger-blob-payload-123456');
  assert.equal(blobs[1]?.data.toString('utf8'), 'hello-blob-2');
});

test('RenPy packaging emits say_menu_text_filters hook so dialogue lines translate at runtime', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hokavh-renpy-'));
  try {
    const gameDir = join(dir, 'RenGame');
    const projectsDir = join(dir, 'projects');
    mkdirSync(join(gameDir, 'game'), { recursive: true });
    mkdirSync(projectsDir, { recursive: true });

    const pkg = await buildLocalizationPackage({
      projectId: 'p-renpy',
      projectName: 'RenPy Test',
      gameName: 'RenGame',
      gamePath: gameDir,
      engine: 'Ren’Py',
      platform: 'Bản rời (DRM-Free)',
      version: '1.0.0',
      releaseNotes: 'test',
      preferSafeMod: true,
      addAndSelectVietnamese: true,
      showCreditsBanner: false,
      appendTitleCredit: false,
      useDirectXOverlay: false,
      projectsDir,
      fontName: 'Segoe UI',
      entries: [
        {
          id: '1',
          file: 'game/script.rpy',
          context: 'Lời thoại Ren’Py',
          source: 'Good morning!',
          target: 'Chào buổi sáng!',
        },
      ],
    });

    const initRpy = readFileSync(
      join(pkg.packageDir, 'payload', 'game', 'tl', 'vietnamese', 'hokavh_init.rpy'),
      'utf8',
    );
    assert.ok(initRpy.includes('say_menu_text_filters'));
    assert.ok(initRpy.includes('renpy.translate_string(s, "vietnamese")'));
    assert.ok(initRpy.includes('style.rebuild()'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
