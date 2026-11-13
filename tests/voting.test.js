const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { start, suggestion } = require('./helpers');

test('members suggest and vote on multiple activities, once per activity, with removable shared votes', async t => {
  const { client } = await start(t);
  const alex = client();
  const sam = client();
  assert.equal((await alex('activities', suggestion(1))).status, 401);
  assert.equal((await sam('vote', { round: 1, activityId: 1, voted: true })).status, 401);
  await alex('join', { name: 'Alex' });
  await sam('join', { name: 'Sam' });
  let response = await alex('activities', suggestion(1));
  const first = response.data.activities[0].id;
  response = await sam('activities', suggestion(1, 'Team lunch'));
  const second = response.data.activities.find(a => a.title === 'Team lunch').id;
  for (const activityId of [first, second, first]) {
    assert.equal((await alex('vote', { round: 1, activityId, voted: true })).status, 200);
  }
  await sam('vote', { round: 1, activityId: first, voted: true });
  const shared = (await sam('state')).data;
  assert.equal(shared.voters, 2);
  assert.equal(shared.activities.find(a => a.id === first).votes, 2);
  assert.equal(shared.activities.find(a => a.id === second).votes, 1);
  assert.equal(shared.activities.find(a => a.id === second).voted, false);
  const myVotes = (await alex('state')).data.activities.filter(a => a.voted);
  assert.equal(myVotes.length, 2);
  await alex('vote', { round: 1, activityId: first, voted: false });
  await alex('vote', { round: 1, activityId: second, voted: false });
  assert.equal((await alex('state')).data.voters, 1);
  const returningAlex = client();
  await returningAlex('join', { name: '  ALEX  ' });
  assert.equal((await returningAlex('state')).data.member.name, 'Alex');
  await sam('logout', {});
  assert.equal((await sam('state')).data.member, null);
  assert.equal((await sam('vote', { round: 1, activityId: first, voted: true })).status, 401);
});

test('joining preserves a Unicode name split across incoming request chunks', async t => {
  const { base } = await start(t);
  const name = '李 Alex';
  const body = Buffer.from(JSON.stringify({ name }));
  const split = body.indexOf(Buffer.from('李')) + 1;
  const response = await new Promise((resolve, reject) => {
    const request = http.request(`${base}/api/join`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, data: JSON.parse(Buffer.concat(chunks)) }));
      response.on('error', reject);
    });
    request.on('error', reject);
    request.write(body.subarray(0, split));
    setTimeout(() => request.end(body.subarray(split)), 20);
  });
  assert.equal(response.status, 200);
  assert.equal(response.data.member.name, name);
});
