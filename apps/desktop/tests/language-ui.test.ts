import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildLocalizationPackage, installLocalizationPackage, uninstallLocalizationPackage } from '../electron/services/game-patcher.ts';
import {
  applyTranslationToUnityEntryValues,
  detectUnrealLanguageUiPlan,
  findUnrealSavedUserSettingsPaths,
  patchUnityLanguagesDatabase,
  pickLastReplaceableCulture,
  selectConstructC2ArrayTargetLang,
} from '../electron/services/language-ui.ts';
import {
  buildEmptyUnrealUtocBuffer,
  buildLocresV2Buffer,
  buildUncompressedUnrealPakBuffer,
  extractUnrealPakEntryData,
  parseLocmetaCultures,
  parseLocresBuffer,
  readUnrealPakIndex,
} from '../electron/services/unreal-assets.ts';

function buildTestLocmetaBuffer(nativeCulture: string, nativeLocRes: string, cultures: string[]): Buffer {
  const writeFStr = (s: string) => {
    const b = Buffer.from(`${s}\0`, 'utf8');
    const len = Buffer.alloc(4);
    len.writeInt32LE(b.length, 0);
    return Buffer.concat([len, b]);
  };
  const magic = Buffer.from([
    0x4f, 0xee, 0x4c, 0xa1, 0x68, 0x48, 0x55, 0x83, 0x6c, 0x4c, 0x46, 0xbd, 0x70, 0xda, 0x50, 0x7c,
  ]);
  const ver = Buffer.from([1]);
  const count = Buffer.alloc(4);
  count.writeInt32LE(cultures.length, 0);
  return Buffer.concat([
    magic,
    ver,
    writeFStr(nativeCulture),
    writeFStr(nativeLocRes),
    count,
    ...cultures.map(writeFStr),
  ]);
}

test('pickLastReplaceableCulture skips English and picks the last non-English culture', () => {
  assert.equal(pickLastReplaceableCulture(['en', 'fr', 'de', 'zh-Hans']), 'zh-Hans');
  assert.equal(pickLastReplaceableCulture(['en-US', 'vi']), undefined);
  assert.equal(pickLastReplaceableCulture(['en']), undefined);

  const multiPlan = detectUnrealLanguageUiPlan({
    compiledCultures: ['en', 'fr', 'ja', 'zh-Hans'],
    hasCompiledUiAssets: true,
  });
  assert.equal(multiPlan.mode, 'replace-last');
  assert.equal(multiPlan.canModifyUi, false);
  assert.equal(multiPlan.replacedCultureCode, 'zh-Hans');
  assert.equal(multiPlan.activeCultureCode, 'zh-Hans');

  const singlePlan = detectUnrealLanguageUiPlan({
    compiledCultures: ['en'],
    hasCompiledUiAssets: true,
  });
  assert.equal(singlePlan.mode, 'add-option');
  assert.equal(singlePlan.activeCultureCode, 'vi');
});

test('patchUnityLanguagesDatabase and values keep English intact while adding and selecting vi', () => {
  const db = {
    languages: [
      { code: 'en', fallbackDisplayName: 'English', isDefault: true },
      { code: 'fr', fallbackDisplayName: 'Français', isDefault: false },
    ],
  };

  const res = patchUnityLanguagesDatabase(db, { selectFirst: true, displayLabel: 'Tiếng Việt' });
  assert.equal(res.updated, true);
  assert.equal(res.added, true);
  assert.equal(db.languages.length, 3);
  assert.equal(db.languages[0]?.code, 'vi');
  assert.equal(db.languages[0]?.fallbackDisplayName, 'Tiếng Việt');
  assert.equal(db.languages[0]?.isDefault, true);
  assert.equal(db.languages[1]?.code, 'en');
  assert.equal(db.languages[1]?.fallbackDisplayName, 'English');
  assert.equal(db.languages[1]?.isDefault, false);

  const values = [
    { localeCode: 'en', text: 'Start Game' },
    { localeCode: 'fr', text: 'Commencer' },
  ];
  assert.equal(applyTranslationToUnityEntryValues(values, 'Bắt đầu trò chơi'), true);
  assert.equal(values.length, 3);
  assert.equal(values.find((v) => v.localeCode === 'en')?.text, 'Start Game');
  assert.equal(values.find((v) => v.localeCode === 'vi')?.text, 'Bắt đầu trò chơi');
});

test('Construct c2array preserves English column and replaces last language column', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hokavh-c2array-'));
  try {
    const c2Obj = {
      c2array: true,
      size: [4, 2, 1],
      data: [
        [[''], ['language_name'], ['start_btn']],
        [['en'], ['English'], ['Start Game']],
        [['fr'], ['Français'], ['Commencer']],
        [['zh'], ['中文'], ['开始游戏']],
      ],
    };
    const selection = selectConstructC2ArrayTargetLang(c2Obj.data);
    assert.equal(selection.mode, 'replace-last');
    assert.equal(selection.enLangX, 1);
    assert.equal(selection.targetLangX, 3);

    const gameDir = join(dir, 'Game');
    const projectsDir = join(dir, 'projects');
    mkdirSync(gameDir, { recursive: true });
    mkdirSync(projectsDir, { recursive: true });
    const jsonRel = 'locales.json';
    writeFileSync(join(gameDir, jsonRel), JSON.stringify(c2Obj), 'utf8');

    const pkg = await buildLocalizationPackage({
      projectId: 'proj-c2',
      projectName: 'Construct Game',
      gameName: 'ConstructGame',
      gamePath: gameDir,
      engine: 'NW.js / Electron',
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
          file: jsonRel,
          context: '[CHỌN NGÔN NGỮ · Giữ Tiếng Anh, thay cột cuối] Mục 1 · Dòng 1 @ data[1][1][0]',
          source: 'English',
          target: 'Tiếng Anh',
        },
        {
          id: '2',
          file: jsonRel,
          context: 'Mục 1 · Dòng 2 @ data[1][2][0]',
          source: 'Start Game',
          target: 'Bắt đầu trò chơi',
        },
      ],
    });

    const patchedJson = JSON.parse(readFileSync(join(pkg.packageDir, 'payload', jsonRel), 'utf8')) as {
      data: string[][][];
    };
    assert.equal(patchedJson.data[1]?.[1]?.[0], 'English', 'English label must remain untouched');
    assert.equal(patchedJson.data[1]?.[2]?.[0], 'Start Game', 'English text column must remain untouched');
    assert.equal(patchedJson.data[3]?.[1]?.[0], 'Tiếng Việt', 'Last language label must become Tiếng Việt');
    assert.equal(patchedJson.data[3]?.[2]?.[0], 'Bắt đầu trò chơi', 'Last language text must contain Vietnamese');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('UE5 multi-language IoStore keeps English untouched, replaces last culture, and syncs/restores Saved INI', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hokavh-ue-replacelast-'));
  const origLocalAppData = process.env.LOCALAPPDATA;
  try {
    const fakeLocalAppData = join(dir, 'LocalAppData');
    const savedCfgDir = join(fakeLocalAppData, 'MultiLangGame', 'Saved', 'Config', 'Windows');
    mkdirSync(savedCfgDir, { recursive: true });
    const savedGusPath = join(savedCfgDir, 'GameUserSettings.ini');
    const origSavedGus = '[Internationalization]\r\nLanguage=en\r\nLocale=en\r\n';
    writeFileSync(savedGusPath, origSavedGus, 'utf8');
    process.env.LOCALAPPDATA = fakeLocalAppData;

    assert.deepEqual(findUnrealSavedUserSettingsPaths(['MultiLangGame']), [savedGusPath]);

    const gameDir = join(dir, 'MultiLangGameRoot');
    const paksDir = join(gameDir, 'MultiLangGame', 'Content', 'Paks');
    const projectsDir = join(dir, 'projects');
    const backupsDir = join(dir, 'backups');
    mkdirSync(paksDir, { recursive: true });
    mkdirSync(projectsDir, { recursive: true });
    mkdirSync(backupsDir, { recursive: true });

    const enLocres = buildLocresV2Buffer([
      { namespace: 'Menu', key: 'Start', source: 'Start Game', target: 'Start Game' },
    ]);
    const frLocres = buildLocresV2Buffer([
      { namespace: 'Menu', key: 'Start', source: 'Start Game', target: 'Commencer' },
    ]);
    const zhLocres = buildLocresV2Buffer([
      { namespace: 'Menu', key: 'Start', source: 'Start Game', target: '开始游戏' },
    ]);
    const locmeta = buildTestLocmetaBuffer('en', 'en/Game.locres', ['en', 'fr', 'zh-Hans']);
    const engIni = Buffer.from('[ConsoleVariables]\r\nr.Bloom=1\r\n', 'utf8');

    const basePak = buildUncompressedUnrealPakBuffer(
      [
        { relPath: 'MultiLangGame/Content/Localization/Game/Game.locmeta', data: locmeta },
        { relPath: 'MultiLangGame/Content/Localization/Game/en/Game.locres', data: enLocres },
        { relPath: 'MultiLangGame/Content/Localization/Game/fr/Game.locres', data: frLocres },
        { relPath: 'MultiLangGame/Content/Localization/Game/zh-Hans/Game.locres', data: zhLocres },
        { relPath: 'MultiLangGame/Config/DefaultEngine.ini', data: engIni },
      ],
      { pakVersion: 11 },
    );
    writeFileSync(join(paksDir, 'MultiLangGame-Windows.pak'), basePak);
    const fakeIo = buildEmptyUnrealUtocBuffer({ tocVersion: 8, containerSeed: 'orig' });
    writeFileSync(join(paksDir, 'MultiLangGame-Windows.utoc'), fakeIo.utoc);
    writeFileSync(join(paksDir, 'MultiLangGame-Windows.ucas'), fakeIo.ucas);

    const pakRel = 'MultiLangGame/Content/Paks/MultiLangGame-Windows.pak';
    const buildRes = await buildLocalizationPackage({
      projectId: 'proj-ue-multi',
      projectName: 'MultiLangGame',
      gameName: 'MultiLangGame',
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
          file: `${pakRel}::MultiLangGame/Content/Localization/Game/en/Game.locres`,
          context: 'UE LocRes [Menu::Start]',
          source: 'Start Game',
          target: 'Bắt đầu trò chơi',
        },
      ],
    });

    await installLocalizationPackage({
      packageDir: buildRes.packageDir,
      gamePath: gameDir,
      gameName: 'MultiLangGame',
      backupsDir,
      autoBackup: false,
    });

    const installedPak = join(paksDir, 'HOKAVH_Vi_999_P.pak');
    const modScan = await readUnrealPakIndex(installedPak);
    assert.equal(modScan.error, undefined);

    assert.equal(
      modScan.entries.some((e) => e.path.toLowerCase().endsWith('/en/game.locres')),
      false,
      'Original /en/Game.locres must NOT be overwritten when replacing last language',
    );
    const zhEntry = modScan.entries.find((e) => e.path.toLowerCase().endsWith('/zh-hans/game.locres'));
    const viEntry = modScan.entries.find((e) => e.path.toLowerCase().endsWith('/vi/game.locres'));
    assert.ok(zhEntry, 'Last language /zh-Hans/Game.locres must be patched');
    assert.ok(viEntry, 'Companion /vi/Game.locres must also be present');

    const zhParsed = parseLocresBuffer(await extractUnrealPakEntryData(installedPak, zhEntry));
    assert.equal(zhParsed?.entries.find((e) => e.key === 'Start')?.text, 'Bắt đầu trò chơi');

    const metaEntry = modScan.entries.find((e) => e.path.toLowerCase().endsWith('game.locmeta'));
    assert.ok(metaEntry);
    const metaParsed = parseLocmetaCultures(await extractUnrealPakEntryData(installedPak, metaEntry));
    assert.deepEqual(metaParsed?.compiledCultures, ['zh-Hans', 'vi', 'en', 'fr']);

    const updatedSavedGus = readFileSync(savedGusPath, 'utf8');
    assert.ok(updatedSavedGus.includes('Language=zh-Hans'));
    assert.ok(updatedSavedGus.includes('Locale=zh-Hans'));

    await uninstallLocalizationPackage({ gamePath: gameDir });
    assert.equal(readFileSync(savedGusPath, 'utf8'), origSavedGus, 'Saved GameUserSettings.ini must restore cleanly on uninstall');
    assert.equal(existsSync(installedPak), false);
  } finally {
    process.env.LOCALAPPDATA = origLocalAppData;
    rmSync(dir, { recursive: true, force: true });
  }
});
