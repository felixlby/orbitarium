import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTLE, mergeRecord } from '../web/orbits/tle-loader.js';
import { readCatalogFiles } from '../web/leo/catalog-import.js';

const one = '1 00005U 58002B   26317.00642301  .00000402  00000-0  53269-3 0  9999';
const two = '2 00005  34.2428 214.9789 1839381  89.5747 291.4184 10.86099202459467';
function checksum(line) {
  const head = line.slice(0, 68);
  const sum = Array.from(head).reduce((n, c) => n + (c === '-' ? 1 : Number(c) || 0), 0);
  return head + String(sum % 10);
}
const newer = checksum(one.replace('26317.', '26319.'));
const file = (name, text) => ({name, text: async () => text});

test('a newer NORAD epoch wins in either file order; 2LE updates retain catalog metadata', () => {
  for (const pair of [[one, newer], [newer, one]]) {
    const group = parseTLE(pair.map(l => [l, two].join('\n')).join('\n'));
    assert.equal(group.duplicates, 1);
    assert.equal(group.satellites[0].tle1, newer);
  }
  const rows = new Map(), old = parseTLE('Vanguard 1\n' + one + '\n' + two).satellites[0];
  old.category = 'payload';
  const update = parseTLE(newer + '\n' + two).satellites[0];
  assert(mergeRecord(rows, old)); assert(mergeRecord(rows, update)); assert(!mergeRecord(rows, old));
  assert(!mergeRecord(rows, {...update})); assert.equal(update.name, 'Vanguard 1'); assert.equal(update.category, 'payload');
});

test('folder import handles mixed formats, duplicates, invalid files and Alpha-5 identifiers', async () => {
  const alpha1 = checksum(one.replace('00005U', 'Z9876U')), alpha2 = checksum(two.replace('00005 ', 'Z9876 '));
  const data = await readCatalogFiles([file('first.tle', newer + '\n' + two), file('older.2le', one + '\n' + two),
    file('bad.txt', '1 truncated'), file('image.png', ''), file('other.json', JSON.stringify([{name:'Alpha object', tle1:alpha1, tle2:alpha2}]))]);
  assert.equal(data.satellites.length, 2);
  assert.equal(data.satellites.find(x=>x.catalogId==='5').tle1, newer);
  assert.equal(data.satellites.find(x=>x.catalogId==='339876').origin, 'other.json');
  assert.equal(data.duplicates, 1); assert.equal(data.skipped, 2);
  assert.match(data.firstInvalid, /bad.txt/);
  await assert.rejects(readCatalogFiles([file('bad.tle', one + '\n' + two.slice(0,68) + '0')]), /checksum/);
});
