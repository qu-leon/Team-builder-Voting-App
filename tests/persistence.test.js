const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { start, suggestion } = require('./helpers');

test('votes, archived events, and the organizer key survive a server restart', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'team-voting-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databasePath = path.join(directory, 'test.db');
  let key;
  let firstId;
  await t.test('write a round to disk', async child => {
    const app = await start(child, { databasePath, organizerKey: undefined });
    key = app.organizerKey;
    const person = app.client();
    await person('join', { name: 'Taylor' });
    const result = await person('activities', suggestion(1));
    firstId = result.data.activities[0].id;
    await person('vote', { round: 1, activityId: firstId, voted: true });
  });
  await t.test('recover votes and archive results after restart', async child => {
    const app = await start(child, { databasePath, organizerKey: undefined });
    assert.equal(app.organizerKey, key);
    const person = app.client();
    await person('join', { name: 'Taylor' });
    const recovered = (await person('state')).data;
    assert.equal(recovered.activities[0].votes, 1);
    assert.equal(recovered.activities[0].voted, true);
    await person('reset', { round: 1, activityId: firstId }, { 'X-Organizer-Key': key });
  });
  await t.test('recover archived event after another restart', async child => {
    const app = await start(child, { databasePath, organizerKey: undefined });
    const recovered = (await app.client()('state')).data;
    assert.equal(recovered.round, 2);
    assert.equal(recovered.events[0].winner.votes, 1);
    assert.deepEqual(recovered.activities, []);
  });
});

test('invalid input and cross-site mutations fail without changing the board', async t => {
  const { client, base } = await start(t);
  const person = client();
  assert.equal((await person('join', { name: '' })).status, 400);
  assert.equal((await person('join', { name: 'Alex' }, { Origin: 'https://other.example' })).status, 403);
  await person('join', { name: 'Alex' });
  assert.equal((await person('activities', { ...suggestion(1), title: 'x'.repeat(101) })).status, 400);
  assert.equal((await person('activities', { ...suggestion(1), category: 'Invalid' })).status, 400);
  assert.equal((await person('vote', { round: 1, activityId: '1', voted: true })).status, 400);
  const malformed = await fetch(`${base}/api/join`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{'
  });
  assert.equal(malformed.status, 400);
  const state = (await person('state')).data;
  assert.equal(state.activities.length, 0);
  assert.equal(state.member.name, 'Alex');
});
