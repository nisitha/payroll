import test from 'node:test';
import assert from 'node:assert/strict';
import { initialSampleWorkspace, initialWorkspace } from '../demo.mjs';
import { payrollRegister } from '../payroll.mjs';

test('public sample includes an approved and a reviewable month without changing the ordinary demo', () => {
  const sample = initialSampleWorkspace();
  assert.deepEqual(Object.keys(sample.months).sort(), ['2026-10','2026-11']);
  assert.equal(sample.selected,'2026-11');
  assert.equal(sample.months['2026-10'].snapshot.result.people.length,2);
  assert.equal(sample.months['2026-11'].snapshot,null);
  assert.equal(payrollRegister(sample).length,2);
  assert.deepEqual(Object.keys(initialWorkspace('demo').months),['2026-11']);
  assert.deepEqual(initialWorkspace('live').months,{});
});
