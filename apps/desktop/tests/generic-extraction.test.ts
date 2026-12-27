import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { extractGameText } from '../electron/services/game-extraction';
import { extractPeRtStringsFromRsrc, inspectPeBinary } from '../electron/services/pe-inspector';
import type { LocalizationProject } from '../src/types/workspace';
import { resolveProjectWorkflowState } from '../src/utils/workflow-status';

function buildStoredZip(files: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 8);
    lfh.writeUInt32LE(file.data.length, 18);
    lfh.writeUInt32LE(file.data.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lfh, nameBuf, file.data);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 10);
    cdh.writeUInt32LE(file.data.length, 20);
    cdh.writeUInt32LE(file.data.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);
    cdParts.push(cdh, nameBuf);

    offset += lfh.length + nameBuf.length + file.data.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function buildMinimalRsrcWithRtStrings(strings: string[]): { rsrc: Buffer; rsrcVa: number } {
  const rsrcVa = 0x3000;
  // Build RT_STRING block (16 entries, block ID 1 -> IDs 0..15)
  const strChunks: Buffer[] = [];
  for (let i = 0; i < 16; i += 1) {
    const s = strings[i] ?? '';
    const lenBuf = Buffer.alloc(2);
    lenBuf.writeUInt16LE(s.length, 0);
    strChunks.push(lenBuf);
    if (s.length > 0) {
      strChunks.push(Buffer.from(s, 'utf16le'));
    }
  }
  const blockData = Buffer.concat(strChunks);

  // Tree layout:
  // 0x00: root dir (16 + 8 = 24 bytes) -> entry Type 6 -> dir at 0x18
  // 0x18: block dir (16 + 8 = 24 bytes) -> entry Block 1 -> dir at 0x30
  // 0x30: lang dir (16 + 8 = 24 bytes) -> entry Lang 0x0409 -> data entry at 0x48
  // 0x48: IMAGE_RESOURCE_DATA_ENTRY (16 bytes) -> points to 0x58
  // 0x58: blockData
  const rsrc = Buffer.alloc(0x58 + blockData.length);
  // Root dir
  rsrc.writeUInt16LE(1, 14);
  rsrc.writeUInt32LE(6, 16); // RT_STRING
  rsrc.writeUInt32LE((0x80000000 | 0x18) >>> 0, 20);
  // Block dir
  rsrc.writeUInt16LE(1, 0x18 + 14);
  rsrc.writeUInt32LE(1, 0x18 + 16); // Block 1
  rsrc.writeUInt32LE((0x80000000 | 0x30) >>> 0, 0x18 + 20);
  // Lang dir
  rsrc.writeUInt16LE(1, 0x30 + 14);
  rsrc.writeUInt32LE(0x0409, 0x30 + 16); // en-US
  rsrc.writeUInt32LE(0x48, 0x30 + 20);
  // Data entry
  rsrc.writeUInt32LE(rsrcVa + 0x58, 0x48);
  rsrc.writeUInt32LE(blockData.length, 0x48 + 4);
  blockData.copy(rsrc, 0x58);

  return { rsrc, rsrcVa };
}

function buildMinimalPe(options: { rdata?: Buffer; rsrc?: Buffer; rsrcVa?: number }): Buffer {
  const peOffset = 0x80;
  const optHeaderSize = 0xf0;
  const sections: Array<{ name: string; va: number; data: Buffer }> = [];
  if (options.rdata) {
    sections.push({ name: '.rdata', va: 0x2000, data: options.rdata });
  }
  if (options.rsrc) {
    sections.push({ name: '.rsrc', va: options.rsrcVa ?? 0x3000, data: options.rsrc });
  }

  const headerSize = 0x400;
  let totalSize = headerSize;
  const rawPtrs: number[] = [];
  for (const sec of sections) {
    rawPtrs.push(totalSize);
    totalSize += Math.max(512, Math.ceil(sec.data.length / 512) * 512);
  }

  const buf = Buffer.alloc(totalSize);
  buf.write('MZ', 0, 'ascii');
  buf.writeUInt32LE(peOffset, 0x3c);
  buf.write('PE\0\0', peOffset, 'ascii');
  buf.writeUInt16LE(sections.length, peOffset + 6);
  buf.writeUInt16LE(optHeaderSize, peOffset + 20);
  buf.writeUInt16LE(0x020b, peOffset + 24); // PE32+

  const secStart = peOffset + 24 + optHeaderSize;
  sections.forEach((sec, idx) => {
    const off = secStart + idx * 40;
    buf.write(sec.name, off, 'ascii');
    buf.writeUInt32LE(sec.data.length, off + 8);
    buf.writeUInt32LE(sec.va, off + 12);
    buf.writeUInt32LE(sec.data.length, off + 16);
    buf.writeUInt32LE(rawPtrs[idx]!, off + 20);
    sec.data.copy(buf, rawPtrs[idx]!);
  });

  return buf;
}

test('extractGameText scans magic-byte text candidates (.dat) and .zip archives for Khác engine', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hokavh-generic-'));
  try {
    await mkdir(join(dir, 'data'), { recursive: true });
    await writeFile(
      join(dir, 'data', 'strings.dat'),
      JSON.stringify({ startButton: 'Start New Game', quitButton: 'Exit to Desktop' }),
      'utf8',
    );
    await writeFile(
      join(dir, 'pack.zip'),
      buildStoredZip([
        {
          name: 'locale/en.po',
          data: Buffer.from('msgid "Welcome Agent"\nmsgstr ""\n', 'utf8'),
        },
      ]),
    );

    const res = await extractGameText({
      gamePath: dir,
      engine: 'Khác',
      scope: { dialogue: true, uiAndMenu: true, itemsAndSkills: true, systemNotes: false },
      skipEmptyOrNumeric: true,
    });

    const sources = res.entries.map((e) => e.source);
    assert.ok(sources.includes('Start New Game'));
    assert.ok(sources.includes('Exit to Desktop'));
    assert.ok(sources.includes('Welcome Agent'));
    assert.ok(res.scannedFiles.includes('data/strings.dat'));
    assert.ok(res.scannedFiles.includes('pack.zip::locale/en.po'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('PE inspector extracts RT_STRING resources and diagnoses compiled Rust native binaries accurately', async () => {
  const { rsrc, rsrcVa } = buildMinimalRsrcWithRtStrings(['', 'Play Mission', 'Audio Options']);
  const rtParsed = extractPeRtStringsFromRsrc(rsrc, rsrcVa);
  assert.deepEqual(
    rtParsed.map((x) => x.text),
    ['Play Mission', 'Audio Options'],
  );

  const dirRt = await mkdtemp(join(tmpdir(), 'hokavh-pe-rt-'));
  const dirRust = await mkdtemp(join(tmpdir(), 'hokavh-pe-rust-'));
  try {
    const rtExe = buildMinimalPe({ rsrc, rsrcVa });
    await writeFile(join(dirRt, 'native_game.exe'), rtExe);
    const rtRes = await extractGameText({
      gamePath: dirRt,
      engine: 'Khác',
      scope: { dialogue: true, uiAndMenu: true, itemsAndSkills: true, systemNotes: false },
      skipEmptyOrNumeric: true,
    });
    assert.ok(rtRes.entries.some((e) => e.source === 'Play Mission'));
    assert.ok(rtRes.entries.some((e) => e.source === 'Audio Options'));

    const rustExe = buildMinimalPe({
      rdata: Buffer.from('rustc 1.85 wgpu D3D12 Pigeon Engine', 'utf8'),
    });
    await writeFile(join(dirRust, 'CREDITS.txt'), 'Open source licenses', 'utf8');
    await mkdir(join(dirRust, 'game'), { recursive: true });
    await writeFile(join(dirRust, 'game', 'pigeon.exe'), rustExe);

    const peInspect = await inspectPeBinary(join(dirRust, 'game', 'pigeon.exe'));
    assert.equal(peInspect.isPe, true);
    assert.equal(peInspect.runtimeHint, 'Rust / wgpu native binary');

    const rustRes = await extractGameText({
      gamePath: dirRust,
      engine: 'Khác',
      scope: { dialogue: true, uiAndMenu: true, itemsAndSkills: true, systemNotes: false },
      skipEmptyOrNumeric: true,
    });
    assert.equal(rustRes.entries.length, 0);
    assert.ok(rustRes.note.includes('Rust / wgpu native binary'));
    assert.ok(!rustRes.note.includes('.assets / .pak / .pck'));
    assert.ok(rustRes.fileReports?.some((r) => r.file === 'game/pigeon.exe'));
    assert.ok(rustRes.fileReports?.some((r) => r.file === 'CREDITS.txt'));
  } finally {
    await rm(dirRt, { recursive: true, force: true });
    await rm(dirRust, { recursive: true, force: true });
  }
});

test('resolveProjectWorkflowState surfaces error status when extraction fails instead of staying on Đang chờ trích xuất', () => {
  const project: LocalizationProject = {
    id: 'p1',
    name: 'Việt hóa Pigeon Agents',
    game: {
      id: 'g1',
      name: 'Pigeon Agents',
      engine: 'Khác',
      path: 'D:/Games/Pigeon Agents',
      platform: 'Steam',
      status: 'not-started',
      version: '1.018',
      detected: true,
      confidence: 'medium',
      notes: [],
      imageDataUrl: null,
    },
    sourceLanguage: 'Tiếng Anh',
    targetLanguage: 'Tiếng Việt',
    profile: 'Tự nhiên',
    status: 'paused',
    totalLines: 0,
    translatedLines: 0,
    updatedAt: new Date().toISOString(),
    translationMode: 'ai',
    pipelineStage: 'error',
    pipelineNote: 'Không tìm thấy tệp ngôn ngữ mở.',
  };

  const state = resolveProjectWorkflowState(project, [project.game], []);
  assert.equal(state.badgeLabel, 'Chưa trích xuất được');
  assert.equal(state.badgeVariant, 'warning');
  assert.equal(state.steps[0]?.statusText, 'Không trích xuất được');
});
