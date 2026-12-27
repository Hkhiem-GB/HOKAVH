import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildSystemPrompt,
  classifyEntryForLocalization,
  parseGameBriefJson,
} from '../electron/services/ai-prompt-builder.ts';
import {
  buildLocalizationPackage,
  getOverlayDllStatus,
  installLocalizationPackage,
  uninstallLocalizationPackage,
} from '../electron/services/game-patcher.ts';
import { findUnrealSavedUserSettingsPaths } from '../electron/services/language-ui.ts';
import {
  buildEmptyUnrealUtocBuffer,
  buildLocresV2Buffer,
  buildUncompressedUnrealPakBuffer,
} from '../electron/services/unreal-assets.ts';
import type { TranslationEntry } from '../src/types/workspace.ts';
import {
  buildNeighborContextMap,
  buildSampleEntriesForBrief,
} from '../src/utils/translation-memory.ts';

test('findUnrealSavedUserSettingsPaths discovers WinGDK GameUserSettings.ini alongside Windows variants', () => {
  const fakeLocalAppData = mkdtempSync(join(tmpdir(), 'hokavh-wingdk-ini-'));
  try {
    const winGdkCfg = join(fakeLocalAppData, 'Hela', 'Saved', 'Config', 'WinGDK');
    mkdirSync(winGdkCfg, { recursive: true });
    const iniPath = join(winGdkCfg, 'GameUserSettings.ini');
    writeFileSync(iniPath, '[Internationalization]\r\nCulture=en\r\n', 'utf8');

    const found = findUnrealSavedUserSettingsPaths(['Hela'], fakeLocalAppData);
    assert.deepEqual(found, [iniPath]);
  } finally {
    rmSync(fakeLocalAppData, { recursive: true, force: true });
  }
});

test('buildEmptyUnrealUtocBuffer sets MAX_uint64 PartitionSize for UE5 IoStore compatibility', () => {
  const { utoc, ucas } = buildEmptyUnrealUtocBuffer({
    tocVersion: 8,
    compressionBlockSize: 65536,
    containerSeed: 'Hela/Content/Paks/HOKAVH_Vi_999_P.pak',
  });
  assert.equal(ucas.length, 0);
  assert.equal(utoc.readUInt8(16), 8);
  assert.equal(utoc.readUInt32LE(52), 1);
  assert.equal(utoc.readBigUInt64LE(88), 0xffffffffffffffffn);
});

test('Unreal WinGDK package installs overlay DLL into Binaries/WinGDK and updates/restores Culture in Saved/Config/WinGDK', async () => {
  const dllStatus = getOverlayDllStatus();
  assert.equal(dllStatus.available, true, 'hokavh_overlay.dll must be available in resources/overlay');

  const dir = mkdtempSync(join(tmpdir(), 'hokavh-wingdk-pkg-'));
  const prevLocalAppData = process.env.LOCALAPPDATA;
  try {
    const fakeLocalAppData = join(dir, 'localappdata');
    process.env.LOCALAPPDATA = fakeLocalAppData;

    const savedIniDir = join(fakeLocalAppData, 'Hela', 'Saved', 'Config', 'WinGDK');
    mkdirSync(savedIniDir, { recursive: true });
    const savedIniPath = join(savedIniDir, 'GameUserSettings.ini');
    writeFileSync(savedIniPath, '[Internationalization]\r\nCulture=en\r\n', 'utf8');

    const gameDir = join(dir, 'game');
    const paksDir = join(gameDir, 'Hela', 'Content', 'Paks');
    const winGdkBinDir = join(gameDir, 'Hela', 'Binaries', 'WinGDK');
    const projectsDir = join(dir, 'projects');
    const backupsDir = join(dir, 'backups');
    mkdirSync(paksDir, { recursive: true });
    mkdirSync(winGdkBinDir, { recursive: true });
    writeFileSync(join(winGdkBinDir, 'Hela-WinGDK-Shipping.exe'), Buffer.from('MZ'));

    const enLocres = buildLocresV2Buffer([
      { namespace: '', key: 'k1', source: 'Start', target: 'Start' },
    ]);
    const zhLocres = buildLocresV2Buffer([
      { namespace: '', key: 'k1', source: 'Start', target: '開始' },
    ]);
    const locmeta = Buffer.concat([
      Buffer.from([0xa1, 0x4c, 0xee, 0x7f, 0x01]),
      Buffer.from([0x03, 0x00, 0x00, 0x00]),
      Buffer.from('en\0', 'utf8'),
      Buffer.from([0x0e, 0x00, 0x00, 0x00]),
      Buffer.from('en/Game.locres\0', 'utf8'),
      Buffer.from([0x02, 0x00, 0x00, 0x00]),
      Buffer.from([0x03, 0x00, 0x00, 0x00]),
      Buffer.from('en\0', 'utf8'),
      Buffer.from([0x08, 0x00, 0x00, 0x00]),
      Buffer.from('zh-Hant\0', 'utf8'),
    ]);

    const origPak = buildUncompressedUnrealPakBuffer(
      [
        { relPath: 'Hela/Content/Localization/Game/Game.locmeta', data: locmeta },
        { relPath: 'Hela/Content/Localization/Game/en/Game.locres', data: enLocres },
        { relPath: 'Hela/Content/Localization/Game/zh-Hant/Game.locres', data: zhLocres },
      ],
      { pakVersion: 11 },
    );
    writeFileSync(join(paksDir, 'Hela-WinGDK.pak'), origPak);
    const origIo = buildEmptyUnrealUtocBuffer({ tocVersion: 8 });
    writeFileSync(join(paksDir, 'Hela-WinGDK.utoc'), origIo.utoc);
    writeFileSync(join(paksDir, 'Hela-WinGDK.ucas'), origIo.ucas);

    const buildRes = await buildLocalizationPackage({
      projectId: 'hela-test',
      projectName: 'Việt hóa Hela',
      gameName: 'Hela',
      gamePath: gameDir,
      engine: 'Unreal Engine',
      platform: 'Bản rời (DRM-Free)',
      version: '1.0.0',
      releaseNotes: 'test',
      preferSafeMod: true,
      addAndSelectVietnamese: true,
      useDirectXOverlay: true,
      overlayProxyName: 'version.dll',
      projectsDir,
      fontName: 'Segoe UI',
      entries: [
        {
          id: '1',
          file: 'Hela/Content/Paks/Hela-WinGDK.pak::Hela/Content/Localization/Game/en/Game.locres',
          context: 'UE LocRes [::k1]',
          source: 'Start',
          target: 'Bắt đầu',
        },
      ],
    });

    assert.ok(
      buildRes.filesWritten.includes('Hela/Binaries/WinGDK/version.dll'),
      'overlay proxy DLL must be placed in Hela/Binaries/WinGDK/',
    );
    assert.ok(
      buildRes.filesWritten.includes('Hela/Binaries/WinGDK/hokavh_overlay.json'),
      'overlay config must be placed in Hela/Binaries/WinGDK/',
    );
    assert.equal(
      buildRes.filesWritten.includes('version.dll'),
      false,
      'must not place version.dll in root when Binaries/WinGDK exists',
    );

    await installLocalizationPackage({
      packageDir: buildRes.packageDir,
      gamePath: gameDir,
      gameName: 'Hela',
      backupsDir,
      autoBackup: false,
    });

    assert.ok(existsSync(join(winGdkBinDir, 'version.dll')));
    assert.ok(existsSync(join(winGdkBinDir, 'hokavh_overlay.json')));

    const updatedIni = readFileSync(savedIniPath, 'utf8');
    assert.ok(updatedIni.includes('Culture=zh-Hant'), `Culture must be updated to zh-Hant, got:\n${updatedIni}`);
    assert.ok(updatedIni.includes('Language=zh-Hant'));
    assert.ok(updatedIni.includes('Locale=zh-Hant'));

    await uninstallLocalizationPackage({ gamePath: gameDir });
    assert.equal(existsSync(join(winGdkBinDir, 'version.dll')), false);
    const restoredIni = readFileSync(savedIniPath, 'utf8');
    assert.ok(restoredIni.includes('Culture=en'));
  } finally {
    if (prevLocalAppData === undefined) {
      delete process.env.LOCALAPPDATA;
    } else {
      process.env.LOCALAPPDATA = prevLocalAppData;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Promax AI classifier, brief parser, system prompt builder, and sample/neighbor helpers work accurately', () => {
  assert.equal(
    classifyEntryForLocalization({ source: 'Resume', context: 'Menu Button', file: 'ui.json' }),
    'ui_short',
  );
  assert.equal(
    classifyEntryForLocalization({
      source: 'Frame Generation reduces input latency at high FPS.',
      context: 'Settings',
      file: 'loc.locres',
    }),
    'settings_tech',
  );
  assert.equal(
    classifyEntryForLocalization({
      source: 'Hold [E] to interact with the glowing rune stone.',
      context: 'Tutorial Hint',
      file: 'loc.locres',
    }),
    'tutorial_mechanic',
  );
  assert.equal(
    classifyEntryForLocalization({
      source: '"A witch! I must be dreaming!"',
      context: 'UE LocRes [::123]',
      file: 'loc.locres',
    }),
    'dialogue_narrative',
  );

  const brief = parseGameBriefJson(
    '```json\n{"gameOverview":"Game phiêu lưu cổ tích Bắc Âu","storyAndEmotion":"Ấm áp, kỳ bí","pronounsAndVoice":"bà - cháu","uiAndTechnicalRules":"Ngắn gọn","coreTerms":[{"source":"Hela","target":"Hela","note":"Tên game"},{"source":"witch","target":"bà phù thủy"}]}\n```',
  );
  assert.equal(brief.gameOverview, 'Game phiêu lưu cổ tích Bắc Âu');
  assert.equal(brief.coreTerms.length, 2);

  const prompt = buildSystemPrompt({
    provider: 'gemini',
    model: 'gemini-3.5-flash-lite',
    sourceLanguage: 'Tiếng Anh',
    targetLanguage: 'Tiếng Việt',
    styleName: 'Tự nhiên',
    gameName: 'Hela',
    localizationBrief: brief,
    entries: [
      { id: '1', source: 'Hold on!', context: 'Dialog', file: 'story.json' },
    ],
    glossary: [{ source: 'witch', target: 'lão bà phù thủy', notes: 'Ưu tiên thuật ngữ người dùng' }],
  });

  assert.ok(prompt.includes('Game phiêu lưu cổ tích Bắc Âu'));
  assert.ok(prompt.includes('bà - cháu'));
  assert.ok(prompt.includes('"witch" => "lão bà phù thủy"'));
  assert.equal(prompt.includes('"witch" => "bà phù thủy"'), false, 'user glossary must override AI coreTerms');
  assert.ok(prompt.includes('"Hela" => "Hela"'));

  const entries: TranslationEntry[] = [
    { id: 'a', projectId: 'p', file: 'story.json', context: 'c1', source: 'Wait for me!', target: '', status: 'untranslated' },
    { id: 'b', projectId: 'p', file: 'story.json', context: 'c2', source: 'The forest is getting darker every single minute.', target: '', status: 'untranslated' },
    { id: 'c', projectId: 'p', file: 'story.json', context: 'c3', source: 'Stay close to the lantern.', target: '', status: 'untranslated' },
    { id: 'd', projectId: 'p', file: 'ui.json', context: 'c4', source: 'Quit', target: '', status: 'untranslated' },
  ];
  const samples = buildSampleEntriesForBrief(entries, 10);
  assert.equal(samples.length, 4);

  const neighbors = buildNeighborContextMap(entries);
  assert.equal(neighbors.get('b')?.prevSource, 'Wait for me!');
  assert.equal(neighbors.get('b')?.nextSource, 'Stay close to the lantern.');
  assert.equal(neighbors.get('c')?.nextSource, undefined, 'must not bleed across different files');
});
