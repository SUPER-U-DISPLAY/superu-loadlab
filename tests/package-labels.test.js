import test from 'node:test';
import assert from 'node:assert/strict';
import { getPieceDisplayId, parseNumericPackageIds } from '../src/package-labels.js';

test('explicit numeric ranges and Chinese or English lists resolve to actual carton marks', () => {
  for (const [id, qty, expected] of [
    ['4--7', 4, ['4', '5', '6', '7']],
    ['116-120', 5, ['116', '117', '118', '119', '120']],
    ['154—156', 3, ['154', '155', '156']],
    ['13，14', 2, ['13', '14']],
    ['99,100', 2, ['99', '100']],
    ['21、23、25', 3, ['21', '23', '25']],
    ['5', 1, ['5']],
  ]) {
    assert.deepEqual(parseNumericPackageIds(id, qty), expected);
    assert.deepEqual(Array.from({ length: qty }, (_, i) => getPieceDisplayId({ id, qty }, i + 1)), expected);
  }
});

test('source leading zeroes and large exact numeric labels are retained', () => {
  assert.deepEqual(parseNumericPackageIds('007--009', 3), ['007', '008', '009']);
  assert.deepEqual(parseNumericPackageIds('009–11', 3), ['009', '010', '011']);
  assert.deepEqual(parseNumericPackageIds('001，003', 2), ['001', '003']);
  assert.deepEqual(parseNumericPackageIds('000', 1), ['000']);
  assert.deepEqual(parseNumericPackageIds('9007199254740993-9007199254740994', 2), ['9007199254740993', '9007199254740994']);
});

test('mismatched counts, duplicate numeric marks and ambiguous general IDs retain established labels', () => {
  for (const [id, qty] of [
    ['4--7', 3], ['13，14', 3], ['1,1', 2], ['01,1', 2], ['7-4', 4],
    ['1,', 2], ['1,2-3', 3], ['A1-A3', 3], ['PANEL-12', 2], ['99,100', 1],
    ['1-~2', 2], ['100', 2],
  ]) {
    assert.equal(parseNumericPackageIds(id, qty), null, id);
    assert.equal(getPieceDisplayId({ id, qty }, 1), qty > 1 ? `${id}-1` : id, id);
  }
  assert.equal(parseNumericPackageIds('1-1000000000', 1000000000), null);
});

test('label derivation is display-only and guards one-based indices', () => {
  const row = { id: '4--7', qty: 4, uid: '4--7-1', displayId: 'untrusted', name: '包装' };
  const before = structuredClone(row);
  assert.equal(getPieceDisplayId(row, 2), '5');
  assert.deepEqual(row, before);
  for (const index of [0, -1, 5, 1.5, '1']) assert.throws(() => getPieceDisplayId(row, index), RangeError);
});
