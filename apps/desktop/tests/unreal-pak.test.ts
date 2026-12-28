import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildLocalizationPackage,
  installLocalizationPackage,
  uninstallLocalizationPackage,
} from '../electron/services/game-patcher.ts';
import {
  buildEmptyUnrealUtocBuffer,
  buildLocresV2Buffer,
  buildUncompressedUnrealPakBuffer,
  detectUnrealIoStoreInfo,
  extractUnrealPakEntryData,
  mergeUnrealIniConfig,
  parseLocresBuffer,
  patchLocresBuffer,
  readUnrealPakIndex,
} from '../electron/services/unreal-assets.ts';

function readPakFooterAndFdiCheck(buf: Buffer, expectedVersion: number): void {
  const footerOffset = buf.length - 221;
  const footer = buf.subarray(footerOffset);
  assert.equal(footer.readUInt32LE(17), 0x5a6f12e1, 'magic must match UE pak');
  assert.equal(footer.readInt32LE(21), expectedVersion, 'footer version must match requested version');

  const idxOff = Number(footer.readBigUInt64LE(25));
  const idxSz = Number(footer.readBigUInt64LE(33));
  const expectedIdxHash = footer.subarray(41, 61);
  const idxBuf = buf.subarray(idxOff, idxOff + idxSz);
  const actualIdxHash = createHash('sha1').update(idxBuf).digest();
  assert.ok(actualIdxHash.equals(expectedIdxHash), 'IndexHash SHA1 must match');

  // Parse IndexHeader and check 4 trailing bytes (NonEncodedFilesCount = 0)
  let p = 0;
  const mpLen = idxBuf.readInt32LE(p);
  p += 4 + mpLen;
  p += 4; // NumEntries
  p += 8; // PathHashSeed
  const bHasPhi = idxBuf.readInt32LE(p);
  p += 4;
  assert.equal(bHasPhi, 1);
  const phiOff = Number(idxBuf.readBigUInt64LE(p));
  p += 8 + 8 + 20; // phiMeta + phiHash
  const bHasFdi = idxBuf.readInt32LE(p);
  p += 4;
  assert.equal(bHasFdi, 1);
  const fdiOff = Number(idxBuf.readBigUInt64LE(p));
  p += 8;
  const fdiSz = Number(idxBuf.readBigUInt64LE(p));
  p += 8 + 20;
  const encSz = idxBuf.readInt32LE(p);
  p += 4 + encSz;

  assert.equal(idxOff + idxSz, phiOff, 'PHI must immediately follow IndexHeader (UnrealPak layout)');
  assert.ok(phiOff < fdiOff && fdiOff < footerOffset, 'FDI must follow PHI before Footer');

  assert.equal(idxSz - p, 4, 'UE5 IndexHeader must end with 4-byte NonEncodedFilesCount');
  assert.equal(idxBuf.readInt32LE(p), 0, 'NonEncodedFilesCount must be 0');

  // Inspect FullDirectoryIndex: Pak <= v11 requires trailing '\0' on FileName; Pak v12+ omits trailing '\0'
  const fdiBuf = buf.subarray(fdiOff, fdiOff + fdiSz);
  let q = 0;
  const dirCount = fdiBuf.readInt32LE(q);
  q += 4;
  const dirNames: string[] = [];
  for (let i = 0; i < dirCount; i += 1) {
    const dl = fdiBuf.readInt32LE(q);
    q += 4;
    const dn = fdiBuf.subarray(q, q + dl).toString('utf8');
    q += dl;
    assert.ok(dn.endsWith('\0'), `DirName ${JSON.stringify(dn)} must be null-terminated`);
    dirNames.push(dn.slice(0, -1));
    const fc = fdiBuf.readInt32LE(q);
    q += 4;
    for (let j = 0; j < fc; j += 1) {
      const fl = fdiBuf.readInt32LE(q);
      q += 4;
      const fnBytes = fdiBuf.subarray(q, q + fl);
      q += fl + 4; // + encodedOffset
      if (expectedVersion >= 12) {
        assert.notEqual(
          fnBytes[fnBytes.length - 1],
          0,
          `FileName ${JSON.stringify(fnBytes.toString('utf8'))} inside Pak v12 FDI must not end with \\0`,
        );
      } else {
        assert.equal(
          fnBytes[fnBytes.length - 1],
          0,
          `FileName ${JSON.stringify(fnBytes.toString('utf8'))} inside Pak v11 FDI must end with \\0`,
        );
      }
    }
  }
  assert.ok(dirNames.includes('/'), 'FDI must include root directory entry');
  assert.ok(
    dirNames.includes('TestGame/Content/Localization/Game/'),
    'FDI must include intermediate parent directory entry',
  );
}

test('buildUncompressedUnrealPakBuffer produces valid UE5 v11/v12 and UE4 v8 paks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hokavh-pak-test-'));
  try {
    const origLocres = buildLocresV2Buffer([
      { namespace: 'Menu', key: 'Start', source: 'Start Game', target: 'Start Game' },
      { namespace: 'Menu', key: 'Settings', source: 'Settings', target: 'Settings' },
    ]);
    const patchedLocres = patchLocresBuffer(
      origLocres,
      new Map([
        ['Menu::Start', 'Bắt đầu'],
        ['Menu::Settings', 'Cài đặt'],
      ]),
    );
    assert.equal(patchedLocres.patchedCount, 2);

    const files = [
      { relPath: 'TestGame/Content/Localization/Game/en/Game.locres', data: patchedLocres.buffer },
      { relPath: 'TestGame/Content/Localization/Game/vi/Game.locres', data: patchedLocres.buffer },
      {
        relPath: 'TestGame/Config/DefaultGameUserSettings.ini',
        data: Buffer.from('[Internationalization]\r\nCulture=vi\r\n', 'utf8'),
      },
    ];

    for (const version of [12, 11]) {
      const pakBuf = buildUncompressedUnrealPakBuffer(files, { pakVersion: version });
      readPakFooterAndFdiCheck(pakBuf, version);
      const pakPath = join(dir, `patch_v${version}_P.pak`);
      writeFileSync(pakPath, pakBuf);

      const scan = await readUnrealPakIndex(pakPath);
      assert.equal(scan.error, undefined);
      assert.equal(scan.version, version);
      assert.equal(scan.entries.length, 3);

      const viEntry = scan.entries.find((e) => e.path.endsWith('/vi/Game.locres'));
      assert.ok(viEntry);
      const extracted = await extractUnrealPakEntryData(pakPath, viEntry);
      const parsed = parseLocresBuffer(extracted);
      assert.equal(parsed.entries.find((e) => e.key === 'Start')?.text, 'Bắt đầu');
      assert.equal(parsed.entries.find((e) => e.key === 'Settings')?.text, 'Cài đặt');
    }

    for (const legacyVer of [8, 7]) {
      const pakLegacy = buildUncompressedUnrealPakBuffer(files, { pakVersion: legacyVer });
      const legacyPath = join(dir, `patch_v${legacyVer}_P.pak`);
      writeFileSync(legacyPath, pakLegacy);
      const legacyScan = await readUnrealPakIndex(legacyPath);
      assert.equal(legacyScan.error, undefined);
      assert.equal(legacyScan.version, legacyVer);
      assert.equal(legacyScan.entries.length, 3);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildEmptyUnrealUtocBuffer emits valid UE5 zero-entry IoStore companion container', () => {
  const { utoc, ucas, containerId } = buildEmptyUnrealUtocBuffer({ tocVersion: 8 });
  assert.equal(utoc.length, 144);
  assert.equal(ucas.length, 0);
  assert.equal(utoc.subarray(0, 16).toString('ascii'), '-==--==--==--==-');
  assert.equal(utoc.readUInt8(16), 8);
  assert.equal(utoc.readUInt32LE(20), 144); // TocHeaderSize
  assert.equal(utoc.readUInt32LE(24), 0); // TocEntryCount
  assert.equal(utoc.readUInt32LE(28), 0); // TocCompressedBlockEntryCount
  assert.equal(utoc.readUInt32LE(32), 12); // TocCompressedBlockEntrySize
  assert.equal(utoc.readUInt32LE(40), 32); // CompressionMethodNameLength
  assert.equal(utoc.readUInt32LE(44), 65536); // CompressionBlockSize
  assert.equal(utoc.readUInt32LE(52), 1); // PartitionCount
  assert.equal(utoc.readBigUInt64LE(56), containerId);
  assert.notEqual(containerId, 0n);
  assert.notEqual(containerId, 0xffffffffffffffffn);

  const clampedLow = buildEmptyUnrealUtocBuffer({ tocVersion: 1 });
  assert.equal(clampedLow.utoc.readUInt8(16), 2);
});

test('mergeUnrealIniConfig preserves existing sections/arrays and updates target keys', () => {
  const base = [
    '[Internationalization]',
    '+CultureMappings="zh-Hans;zh-CN"',
    'Culture=en',
    '',
    '[ConsoleVariables]',
    'r.DefaultFeature.Bloom=True',
    '',
  ].join('\r\n');

  const merged = mergeUnrealIniConfig(base, [
    {
      section: 'ConsoleVariables',
      key: 'Localization.AlwaysLoadNativeLocalizationDataDuringInitialization',
      value: '1',
    },
    { section: 'Internationalization', key: 'Culture', value: 'vi' },
    { section: 'Internationalization', key: 'Language', value: 'vi' },
  ]);

  assert.ok(merged.includes('+CultureMappings="zh-Hans;zh-CN"'));
  assert.ok(merged.includes('r.DefaultFeature.Bloom=True'));
  assert.ok(merged.includes('Localization.AlwaysLoadNativeLocalizationDataDuringInitialization=1'));
  assert.ok(merged.includes('Culture=vi'));
  assert.ok(merged.includes('Language=vi'));
  assert.ok(!merged.includes('Culture=en'));
});

test('UE5 IoStore packaging emits companion .utoc/.ucas, merged DefaultEngine.ini, and cleanly installs/uninstalls', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hokavh-iostore-pkg-'));
  try {
    const gameDir = join(dir, 'SampleGame');
    const paksDir = join(gameDir, 'RaccoonGame', 'Content', 'Paks');
    const projectsDir = join(dir, 'projects');
    const backupsDir = join(dir, 'backups');
    mkdirSync(paksDir, { recursive: true });
    mkdirSync(projectsDir, { recursive: true });
    mkdirSync(backupsDir, { recursive: true });

    const baseLocres = buildLocresV2Buffer([
      { namespace: '', key: 'ui.start', source: 'Start Game', target: 'Start Game' },
      { namespace: '', key: 'ui.lang', source: 'English', target: 'English' },
    ]);
    const baseEngineIni = Buffer.from(
      [
        '[Internationalization]',
        '+CultureMappings="zh;zh-Hans"',
        '',
        '[ConsoleVariables]',
        'r.MaxAnisotropy=8',
        '',
      ].join('\r\n'),
      'utf8',
    );
    const basePak = buildUncompressedUnrealPakBuffer(
      [
        { relPath: 'RaccoonGame/Content/Localization/Game/en/Game.locres', data: baseLocres },
        { relPath: 'RaccoonGame/Config/DefaultEngine.ini', data: baseEngineIni },
      ],
      { pakVersion: 11 },
    );
    writeFileSync(join(paksDir, 'RaccoonGame-Windows.pak'), basePak);

    // Tạo .utoc / .ucas giả lập game UE5 IoStore
    const fakeIoStore = buildEmptyUnrealUtocBuffer({
      tocVersion: 7,
      compressionBlockSize: 32768,
      containerSeed: 'orig-container',
    });
    writeFileSync(join(paksDir, 'RaccoonGame-Windows.utoc'), fakeIoStore.utoc);
    writeFileSync(join(paksDir, 'RaccoonGame-Windows.ucas'), fakeIoStore.ucas);

    const detected = await detectUnrealIoStoreInfo(gameDir);
    assert.equal(detected.hasIoStore, true);
    assert.equal(detected.tocVersion, 7);
    assert.equal(detected.compressionBlockSize, 32768);

    const pakRel = 'RaccoonGame/Content/Paks/RaccoonGame-Windows.pak';
    const buildRes = await buildLocalizationPackage({
      projectId: 'proj-test',
      projectName: 'Test UE5 Project',
      gameName: 'SampleGame',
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
          file: `${pakRel}::RaccoonGame/Content/Localization/Game/en/Game.locres`,
          context: 'UE LocRes [::ui.start]',
          source: 'Start Game',
          target: 'Bắt đầu trò chơi',
        },
        {
          id: '2',
          file: `${pakRel}::RaccoonGame/Content/Localization/Game/en/Game.locres`,
          context: 'UE LocRes [::ui.lang]',
          source: 'English',
          target: 'English',
        },
      ],
    });

    assert.ok(
      buildRes.filesWritten.includes('RaccoonGame/Content/Paks/HOKAVH_Vi_999_P.pak'),
      'must output HOKAVH_Vi_999_P.pak',
    );
    assert.ok(
      buildRes.filesWritten.includes('RaccoonGame/Content/Paks/HOKAVH_Vi_999_P.utoc'),
      'must output companion HOKAVH_Vi_999_P.utoc for IoStore games',
    );
    assert.ok(
      buildRes.filesWritten.includes('RaccoonGame/Content/Paks/HOKAVH_Vi_999_P.ucas'),
      'must output companion HOKAVH_Vi_999_P.ucas for IoStore games',
    );

    await installLocalizationPackage({
      packageDir: buildRes.packageDir,
      gamePath: gameDir,
      gameName: 'SampleGame',
      backupsDir,
      autoBackup: false,
    });

    const installedPak = join(paksDir, 'HOKAVH_Vi_999_P.pak');
    const installedUtoc = join(paksDir, 'HOKAVH_Vi_999_P.utoc');
    const installedUcas = join(paksDir, 'HOKAVH_Vi_999_P.ucas');
    assert.ok(existsSync(installedPak));
    assert.ok(existsSync(installedUtoc));
    assert.ok(existsSync(installedUcas));

    const modScan = await readUnrealPakIndex(installedPak);
    assert.equal(modScan.error, undefined);
    const engEntry = modScan.entries.find((e) =>
      e.path.toLowerCase().endsWith('config/defaultengine.ini'),
    );
    assert.ok(engEntry, 'mod pak must include merged DefaultEngine.ini');
    const engIniText = (await extractUnrealPakEntryData(installedPak, engEntry)).toString('utf8');
    assert.ok(engIniText.includes('+CultureMappings="zh;zh-Hans"'));
    assert.ok(engIniText.includes('Localization.AlwaysLoadNativeLocalizationDataDuringInitialization=1'));
    assert.ok(engIniText.includes('Culture=vi'));

    const gusEntry = modScan.entries.find((e) =>
      e.path.toLowerCase().endsWith('config/defaultgameusersettings.ini'),
    );
    assert.ok(gusEntry, 'mod pak must include DefaultGameUserSettings.ini');
    const gusText = (await extractUnrealPakEntryData(installedPak, gusEntry)).toString('utf8');
    assert.ok(gusText.includes('Language=vi'));
    assert.ok(gusText.includes('Locale=vi'));
    assert.ok(gusText.includes('Culture=vi'));

    const uninstallRes = await uninstallLocalizationPackage({ gamePath: gameDir });
    assert.equal(uninstallRes.removedFilesCount, buildRes.filesWritten.length);
    assert.equal(existsSync(installedPak), false);
    assert.equal(existsSync(installedUtoc), false);
    assert.equal(existsSync(installedUcas), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
