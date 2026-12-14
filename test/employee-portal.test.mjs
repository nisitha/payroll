import test from 'node:test';
import assert from 'node:assert/strict';
import { initialWorkspace } from '../demo.mjs';
import { employeeAlias, portalMonth } from '../portal-data.mjs';

test('portal exports payroll summaries without raw device data or private review reasons', () => {
  const draft = initialWorkspace('demo').months['2026-11'];
  const rows = portalMonth(draft);
  const [person] = rows;
  assert.equal(person.job_id,'001');
  assert.equal(person.approved,false);
  assert.equal(person.pay.basic,6000000);
  assert.equal(person.days[0].details.worked,570);
  assert.equal(person.days[0].details.ot,90);
  assert.equal(person.days[0].details.double,0);
  assert.equal(Object.hasOwn(person.days[0].details,'punches'),false);
  assert.equal(Object.hasOwn(person.days[0].details,'reason'),false);
  const ownerReview = rows.find(row => row.job_id === '003').days[0];
  assert.deepEqual(ownerReview.details,{ status:'Needs review' });
});

test('employee login aliases preserve leading zeroes and are scoped to the company', async () => {
  const alias = await employeeAlias('company-a','001');
  assert.match(alias,/^[a-f0-9]{60}@payroll\.invalid$/);
  assert.equal(await employeeAlias('company-a','001'),alias);
  assert.notEqual(await employeeAlias('company-a','1'),alias);
  assert.notEqual(await employeeAlias('company-b','001'),alias);
});
