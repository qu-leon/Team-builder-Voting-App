const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { start, suggestion } = require('./helpers');

function openSse(base, t) {
  const controller = new AbortController();
  t.after(() => controller.abort());
  const events = [];
  let buffer = '';
  const waiters = [];

  function notifyWaiters() {
    for (let i = waiters.length - 1; i >= 0; i--) {
      const { predicate, resolve } = waiters[i];
      const match = events.find(predicate);
      if (match) {
        waiters.splice(i, 1);
        resolve(match);
      }
    }
  }

  const ready = fetch(`${base}/api/events`, { signal: controller.signal }).then(async response => {
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/event-stream/);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop();
          for (const frame of frames) {
            if (!frame.trim() || frame.startsWith(':')) continue;
            let eventName = 'message';
            let dataLine = '';
            for (const line of frame.split('\n')) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              if (line.startsWith('data:')) dataLine += line.slice(5).trim();
            }
            if (dataLine) {
              events.push({ event: eventName, data: JSON.parse(dataLine) });
              notifyWaiters();
            }
          }
        }
      } catch (error) {
        if (error.name !== 'AbortError') throw error;
      }
    })();
  });

  function waitFor(predicate, timeoutMs = 2000) {
    const existing = events.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for SSE event')), timeoutMs);
      waiters.push({
        predicate,
        resolve: match => {
          clearTimeout(timer);
          resolve(match);
        }
      });
    });
  }

  return { ready, waitFor, events, close: () => controller.abort() };
}

test('teammates can edit and delete only their own suggestions, with vote cleanup and stale-round protection', async t => {
  const { client } = await start(t);
  const alex = client();
  const sam = client();

  await alex('join', { name: 'Alex' });
  await sam('join', { name: 'Sam' });

  const created = await alex('activities', suggestion(1, 'Potluck'));
  const id = created.data.activities[0].id;
  assert.equal(created.data.activities[0].can_manage, true);

  const samState = (await sam('state')).data;
  assert.equal(samState.activities[0].can_manage, false);

  // Sam cannot edit or delete Alex's idea, and removed 'Give back' category is rejected
  assert.equal((await sam(`activities/${id}`, { ...suggestion(1, 'Hacked'), category: 'Creative' }, {}, 'PATCH')).status, 403);
  assert.equal((await sam(`activities/${id}`, { round: 1 }, {}, 'DELETE')).status, 403);
  assert.equal((await alex(`activities/${id}`, { ...suggestion(1, 'Bad cat'), category: 'Give back' }, {}, 'PATCH')).status, 400);

  // Sam votes on Alex's idea, then Alex edits it
  await sam('vote', { round: 1, activityId: id, voted: true });
  const updated = await alex(`activities/${id}`, {
    round: 1,
    title: 'Escape room challenge',
    description: 'Team puzzle adventure',
    category: 'Adventure',
    cost: '$35 / person',
    location: 'Downtown'
  }, {}, 'PATCH');
  assert.equal(updated.status, 200);
  assert.equal(updated.data.activities[0].title, 'Escape room challenge');
  assert.equal(updated.data.activities[0].category, 'Adventure');
  assert.equal(updated.data.activities[0].votes, 1);

  // Stale round edit/delete rejected
  assert.equal((await alex(`activities/${id}`, { ...suggestion(99, 'Stale') }, {}, 'PATCH')).status, 409);
  assert.equal((await alex(`activities/${id}`, { round: 99 }, {}, 'DELETE')).status, 409);

  // Alex deletes their idea; Sam's vote cascades away
  const deleted = await alex(`activities/${id}`, { round: 1 }, {}, 'DELETE');
  assert.equal(deleted.status, 200);
  assert.equal(deleted.data.activities.length, 0);
  assert.equal(deleted.data.voters, 0);
});

test('real-time SSE broadcasts board updates across connected screens', async t => {
  const { client, base } = await start(t);
  const sse = openSse(base, t);
  await sse.ready;

  const connected = await sse.waitFor(e => e.event === 'connected');
  assert.equal(connected.data.round, 1);
  let lastVersion = connected.data.version;

  const alex = client();
  await alex('join', { name: 'Alex' });
  const created = await alex('activities', suggestion(1, 'Board games'));
  const id = created.data.activities[0].id;

  const createEvt = await sse.waitFor(e => e.event === 'update' && e.data.reason === 'activity_created');
  assert.ok(createEvt.data.version > lastVersion);
  lastVersion = createEvt.data.version;

  await alex('vote', { round: 1, activityId: id, voted: true });
  const voteEvt = await sse.waitFor(e => e.event === 'update' && e.data.reason === 'vote_updated');
  assert.ok(voteEvt.data.version > lastVersion);
  lastVersion = voteEvt.data.version;

  await alex(`activities/${id}`, { ...suggestion(1, 'Trivia night') }, {}, 'PATCH');
  const editEvt = await sse.waitFor(e => e.event === 'update' && e.data.reason === 'activity_updated');
  assert.ok(editEvt.data.version > lastVersion);
  lastVersion = editEvt.data.version;

  await alex('reset', { round: 1, activityId: id }, { 'X-Organizer-Key': 'test-organizer-key' });
  const resetEvt = await sse.waitFor(e => e.event === 'update' && e.data.reason === 'round_reset');
  assert.equal(resetEvt.data.round, 2);
  assert.ok(resetEvt.data.version > lastVersion);
  sse.close();
});

test('healthcheck, TLS reverse-proxy origin/cookie handling, and DATA_DIR env var work for cloud hosting', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'team-cloud-'));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dir;
  t.after(() => {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    rmSync(dir, { recursive: true, force: true });
  });

  await t.test('serves healthcheck and handles forwarded https headers', async child => {
    const { base } = await start(child, { databasePath: undefined });
    assert.equal(existsSync(path.join(dir, 'team.db')), true);

    const health = await fetch(`${base}/healthz`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, round: 1 });

    // Simulate cloud TLS proxy forwarding https Origin & X-Forwarded-Proto
    const proxiedJoin = await fetch(`${base}/api/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'team.example.com',
        Origin: 'https://team.example.com'
      },
      body: JSON.stringify({ name: 'Cloud User' })
    });
    assert.equal(proxiedJoin.status, 200);
    assert.match(proxiedJoin.headers.get('set-cookie'), /; Secure/);

    // Cross-site request behind TLS proxy is still blocked
    const crossSite = await fetch(`${base}/api/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'team.example.com',
        Origin: 'https://evil.example.com'
      },
      body: JSON.stringify({ name: 'Attacker' })
    });
    assert.equal(crossSite.status, 403);
  });
});
