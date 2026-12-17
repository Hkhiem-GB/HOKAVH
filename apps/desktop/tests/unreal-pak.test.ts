import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildLocresV2Buffer,
  buildUncompressedUnrealPakBuffer,
  extractUnrealPakEntryData,
  parseLocresBuffer,
  patchLocresBuffer,
  readUnrealPakIndex,
} from '../electron/services/unreal-assets.ts';

function readPakFooterAndFdiCheck(buf: Buffer, expectedVersion: number): void {
  const footer = buf.subarray(buf.length - 221);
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

  assert.equal(idxSz - p, 4, 'UE5 IndexHeader must end with 4-byte NonEncodedFilesCount');
  assert.equal(idxBuf.readInt32LE(p), 0, 'NonEncodedFilesCount must be 0');

  // Inspect FullDirectoryIndex: FileName must NOT include trailing null byte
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
      assert.notEqual(
        fnBytes[fnBytes.length - 1],
        0,
        `FileName ${JSON.stringify(fnBytes.toString('utf8'))} inside FDI must not end with \\0`,
      );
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

    const pakV8 = buildUncompressedUnrealPakBuffer(files, { pakVersion: 8 });
    const v8Path = join(dir, 'patch_v8_P.pak');
    writeFileSync(v8Path, pakV8);
    const v8Scan = await readUnrealPakIndex(v8Path);
    assert.equal(v8Scan.error, undefined);
    assert.equal(v8Scan.version, 8);
    assert.equal(v8Scan.entries.length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
