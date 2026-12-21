import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTranslationsJson } from '../electron/services/ai-json-parser.ts';

test('parseTranslationsJson parses valid fenced JSON and direct arrays', () => {
  const idMap = new Map([
    ['0', 'entry-0'],
    ['1', 'entry-1'],
  ]);

  const fenced = '```json\n{"translations":[{"id":"0","target":"Bắt đầu"},{"id":1,"target":"Thoát"}]}\n```';
  assert.deepEqual(parseTranslationsJson(fenced, idMap), [
    { id: 'entry-0', target: 'Bắt đầu' },
    { id: 'entry-1', target: 'Thoát' },
  ]);

  const directArray = '[{"id":"1","target":"Thoát"},{"id":"0","target":"Bắt đầu"}]';
  assert.deepEqual(parseTranslationsJson(directArray, idMap), [
    { id: 'entry-0', target: 'Bắt đầu' },
    { id: 'entry-1', target: 'Thoát' },
  ]);
});

test('parseTranslationsJson repairs raw newlines in strings and salvages truncated MAX_TOKENS JSON', () => {
  const idMap = new Map([
    ['0', 'e0'],
    ['1', 'e1'],
    ['2', 'e2'],
  ]);

  // Literal newline inside JSON string literal (invalid standard JSON)
  const rawNewlineJson = '{"translations":[{"id":"0","target":"Dòng 1\nDòng 2"},{"id":"1","target":"Xong"}]}';
  assert.deepEqual(parseTranslationsJson(rawNewlineJson, idMap), [
    { id: 'e0', target: 'Dòng 1\nDòng 2' },
    { id: 'e1', target: 'Xong' },
  ]);

  // Mid-string truncation mimicking Gemini MAX_TOKENS ("Unterminated string in JSON...")
  const truncated =
    '{"translations":[{"id":"0","target":"Bắt đầu \\"chế độ\\" mới"},{"id":"1","target":"Tiếp tục"},{"id":"2","target":"Cắt cụt tại đây';
  assert.deepEqual(parseTranslationsJson(truncated, idMap), [
    { id: 'e0', target: 'Bắt đầu "chế độ" mới' },
    { id: 'e1', target: 'Tiếp tục' },
  ]);
});

test('parseTranslationsJson throws clear error when nothing salvageable exists', () => {
  const idMap = new Map([['0', 'e0']]);
  assert.throws(
    () => parseTranslationsJson('{"translations":[{"id":"0","target":"dở dang', idMap),
    /Phản hồi JSON từ AI bị cắt hoặc sai định dạng/,
  );
});
