const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const categories = ['Food & drink', 'Adventure', 'Creative', 'Games', 'Give back', 'Other'];

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function text(value, label, max, required = true) {
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) {
    throw new RequestError(400, `${label} must be ${required ? '1' : '0'}–${max} characters.`);
  }
  return value.trim();
}

function validateActivity(body) {
  const title = text(body.title, 'Activity title', 100);
  const description = text(body.description, 'Description', 600, false);
  const location = text(body.location, 'Location', 100, false);
  const cost = text(body.cost, 'Cost', 60, false);
  if (!categories.includes(body.category)) throw new RequestError(400, 'Choose a valid category.');
  return { title, description, location, cost, category: body.category };
}

function requestProto(req) {
  if (req.socket.encrypted) return 'https';
  const forwarded = req.headers['x-forwarded-proto'];
  if (typeof forwarded === 'string') {
    const first = forwarded.split(',')[0].trim().toLowerCase();
    if (first === 'https' || first === 'http') return first;
  }
  return 'http';
}

function requestHost(req) {
  const forwarded = req.headers['x-forwarded-host'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.headers.host;
}

async function readBody(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) {
    throw new RequestError(415, 'Send application/json.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16384) throw new RequestError(413, 'Request is too large.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new RequestError(400, 'Invalid JSON object.');
  }
}

function resolveDatabasePath(databasePath) {
  if (databasePath) return databasePath;
  if (process.env.DATABASE_PATH) return process.env.DATABASE_PATH;
  if (process.env.DATA_DIR) return path.join(process.env.DATA_DIR, 'team.db');
  return path.join(__dirname, 'data', 'team.db');
}

function createApp({ databasePath, organizerKey } = {}) {
  databasePath = resolveDatabasePath(databasePath);
  if (databasePath !== ':memory:') fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new DatabaseSync(databasePath);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT OR IGNORE INTO settings VALUES ('round', '1');
    CREATE TABLE IF NOT EXISTS members (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, normalized_name TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, member_id INTEGER NOT NULL REFERENCES members(id)
    );
    CREATE TABLE IF NOT EXISTS activities (
      id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT NOT NULL,
      category TEXT NOT NULL, location TEXT NOT NULL, cost TEXT NOT NULL,
      member_id INTEGER NOT NULL REFERENCES members(id), created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS votes (
      member_id INTEGER NOT NULL REFERENCES members(id),
      activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
      PRIMARY KEY (member_id, activity_id)
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY, round INTEGER NOT NULL, decided_at TEXT NOT NULL,
      winner TEXT NOT NULL, results TEXT NOT NULL
    );
  `);
  let key = organizerKey || process.env.ORGANIZER_KEY;
  if (!key) {
    key = db.prepare("SELECT value FROM settings WHERE key = 'organizer_key'").get()?.value;
    if (!key) {
      key = randomBytes(24).toString('hex');
      db.prepare("INSERT INTO settings VALUES ('organizer_key', ?)").run(key);
    }
  }

  const sseClients = new Set();
  let version = 1;
  const heartbeat = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.write(': keepalive\n\n');
      } catch {
        sseClients.delete(client);
      }
    }
  }, 25000);
  heartbeat.unref();

  function round() {
    return Number(db.prepare("SELECT value FROM settings WHERE key = 'round'").get().value);
  }
  function broadcast(reason) {
    version++;
    const payload = `event: update\ndata: ${JSON.stringify({ reason, round: round(), version })}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  }
  function member(req) {
    const token = /(?:^|;\s*)team_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    return token ? db.prepare(`
      SELECT members.id, members.name FROM sessions
      JOIN members ON members.id = sessions.member_id WHERE token = ?
    `).get(token) : undefined;
  }
  function activities(user) {
    return db.prepare(`
      SELECT a.*, m.name AS suggested_by, COUNT(v.member_id) AS votes
      FROM activities a JOIN members m ON m.id = a.member_id
      LEFT JOIN votes v ON v.activity_id = a.id
      GROUP BY a.id ORDER BY votes DESC, a.id ASC
    `).all().map(({ member_id, ...a }) => ({
      ...a,
      can_manage: !!user && member_id === user.id,
      voted: !!user && !!db.prepare('SELECT 1 FROM votes WHERE member_id = ? AND activity_id = ?').get(user.id, a.id)
    }));
  }
  function state(req) {
    const user = member(req);
    return {
      member: user || null,
      round: round(),
      version,
      activities: activities(user),
      voters: db.prepare('SELECT COUNT(DISTINCT member_id) AS count FROM votes').get().count,
      events: db.prepare('SELECT * FROM events ORDER BY id DESC').all().map(e => ({
        ...e, winner: JSON.parse(e.winner), results: JSON.parse(e.results)
      }))
    };
  }
  function checkRound(value) {
    if (value !== round()) throw new RequestError(409, 'A new round has started. Refresh and try again.');
  }
  function checkOrganizer(req) {
    const supplied = Buffer.from(req.headers['x-organizer-key'] || '');
    const expected = Buffer.from(key);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new RequestError(403, 'The organizer key is incorrect.');
    }
  }
  function checkSameOrigin(req) {
    const host = requestHost(req);
    const expectedOrigin = `${requestProto(req)}://${host}`;
    if (req.headers.origin && req.headers.origin !== expectedOrigin) {
      throw new RequestError(403, 'Cross-site requests are not allowed.');
    }
  }
  function parseActivityId(pathname) {
    const match = /^\/api\/activities\/(\d+)$/.exec(pathname);
    return match ? Number(match[1]) : null;
  }
  function requireManagedActivity(activityId, user, actionLabel) {
    const existing = db.prepare('SELECT id, member_id FROM activities WHERE id = ?').get(activityId);
    if (!existing) throw new RequestError(404, 'This activity no longer exists.');
    if (existing.member_id !== user.id) {
      throw new RequestError(403, `You can only ${actionLabel} your own suggestions.`);
    }
    return existing;
  }
  function send(res, status, value) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value));
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/healthz') {
        return send(res, 200, { ok: true, round: round() });
      }
      if (req.method === 'GET' && url.pathname === '/api/state') return send(res, 200, state(req));
      if (req.method === 'GET' && url.pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no'
        });
        res.write(`event: connected\ndata: ${JSON.stringify({ round: round(), version })}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }
      const isMutation = req.method === 'POST' || req.method === 'PATCH' || req.method === 'DELETE';
      if (isMutation && url.pathname.startsWith('/api/')) {
        checkSameOrigin(req);
        const activityId = parseActivityId(url.pathname);
        if (req.method === 'POST' && url.pathname === '/api/join') {
          const body = await readBody(req);
          const name = text(body.name, 'Name', 50);
          const normalized = name.normalize('NFKC').toLowerCase();
          db.prepare('INSERT OR IGNORE INTO members (name, normalized_name) VALUES (?, ?)').run(name, normalized);
          const user = db.prepare('SELECT id FROM members WHERE normalized_name = ?').get(normalized);
          const token = randomBytes(32).toString('hex');
          db.prepare('INSERT INTO sessions VALUES (?, ?)').run(token, user.id);
          const secure = requestProto(req) === 'https' ? '; Secure' : '';
          res.setHeader('Set-Cookie', `team_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secure}`);
          req.headers.cookie = `team_session=${token}`;
        } else if (req.method === 'POST' && url.pathname === '/api/logout') {
          await readBody(req);
          const token = /(?:^|;\s*)team_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
          if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
          const secure = requestProto(req) === 'https' ? '; Secure' : '';
          res.setHeader('Set-Cookie', `team_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`);
          req.headers.cookie = '';
        } else if (req.method === 'POST' && url.pathname === '/api/activities') {
          const body = await readBody(req);
          const user = member(req);
          if (!user) throw new RequestError(401, 'Join with your name before suggesting an activity.');
          checkRound(body.round);
          const item = validateActivity(body);
          db.prepare(`
            INSERT INTO activities (title, description, category, location, cost, member_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `).run(item.title, item.description, item.category, item.location, item.cost, user.id, new Date().toISOString());
          broadcast('activity_created');
        } else if (req.method === 'PATCH' && activityId !== null) {
          const body = await readBody(req);
          const user = member(req);
          if (!user) throw new RequestError(401, 'Join with your name before editing a suggestion.');
          checkRound(body.round);
          requireManagedActivity(activityId, user, 'edit');
          const item = validateActivity(body);
          db.prepare(`
            UPDATE activities SET title = ?, description = ?, category = ?, location = ?, cost = ?
            WHERE id = ? AND member_id = ?
          `).run(item.title, item.description, item.category, item.location, item.cost, activityId, user.id);
          broadcast('activity_updated');
        } else if (req.method === 'DELETE' && activityId !== null) {
          const user = member(req);
          if (!user) throw new RequestError(401, 'Join with your name before deleting a suggestion.');
          const body = req.headers['content-type']?.startsWith('application/json') ? await readBody(req) : null;
          const requestedRound = body ? body.round : Number(url.searchParams.get('round'));
          checkRound(requestedRound);
          requireManagedActivity(activityId, user, 'delete');
          db.prepare('DELETE FROM activities WHERE id = ? AND member_id = ?').run(activityId, user.id);
          broadcast('activity_deleted');
        } else if (req.method === 'POST' && url.pathname === '/api/vote') {
          const body = await readBody(req);
          const user = member(req);
          if (!user) throw new RequestError(401, 'Join with your name before voting.');
          checkRound(body.round);
          if (!Number.isSafeInteger(body.activityId) || typeof body.voted !== 'boolean') {
            throw new RequestError(400, 'Provide an activity ID and vote selection.');
          }
          if (!db.prepare('SELECT id FROM activities WHERE id = ?').get(body.activityId)) {
            throw new RequestError(404, 'This activity no longer exists.');
          }
          if (body.voted) {
            db.prepare('INSERT OR IGNORE INTO votes VALUES (?, ?)').run(user.id, body.activityId);
          } else {
            db.prepare('DELETE FROM votes WHERE member_id = ? AND activity_id = ?').run(user.id, body.activityId);
          }
          broadcast('vote_updated');
        } else if (req.method === 'POST' && url.pathname === '/api/reset') {
          checkOrganizer(req);
          const body = await readBody(req);
          checkRound(body.round);
          const results = activities(null).map(({ voted, can_manage, ...a }) => a);
          const winner = results.find(a => a.id === body.activityId);
          if (!winner) throw new RequestError(400, 'Choose an activity to archive as the decided team builder.');
          db.exec('BEGIN IMMEDIATE');
          try {
            db.prepare('INSERT INTO events (round, decided_at, winner, results) VALUES (?, ?, ?, ?)')
              .run(round(), new Date().toISOString(), JSON.stringify(winner), JSON.stringify(results));
            db.exec("DELETE FROM votes; DELETE FROM activities; UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'round'; COMMIT;");
          } catch (error) {
            db.exec('ROLLBACK');
            throw error;
          }
          broadcast('round_reset');
        } else {
          throw new RequestError(404, 'Endpoint not found.');
        }
        return send(res, 200, state(req));
      }
      const staticFiles = {
        '/': ['index.html', 'text/html; charset=utf-8'],
        '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
        '/styles.css': ['styles.css', 'text/css; charset=utf-8']
      };
      const file = staticFiles[url.pathname];
      if (req.method !== 'GET' || !file) throw new RequestError(404, 'Page not found.');
      res.writeHead(200, { 'Content-Type': file[1], 'Cache-Control': 'no-cache' });
      res.end(fs.readFileSync(path.join(__dirname, 'public', file[0])));
    } catch (error) {
      if (!(error instanceof RequestError)) console.error('Request failed:', error);
      send(res, error instanceof RequestError ? error.status : 500,
        { error: error instanceof RequestError ? error.message : 'Something went wrong on the server. Please try again.' });
    }
  });
  const originalClose = server.close.bind(server);
  server.close = callback => {
    clearInterval(heartbeat);
    for (const client of sseClients) client.end();
    sseClients.clear();
    server.closeAllConnections?.();
    return originalClose(callback);
  };
  server.on('close', () => {
    clearInterval(heartbeat);
    db.close();
  });
  return { server, organizerKey: key };
}

if (require.main === module) {
  const { server, organizerKey } = createApp();
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1');
  server.listen(port, host, () => {
    console.log(`Team Together is ready at http://${host}:${port}`);
    console.log(`Organizer key (keep private): ${organizerKey}`);
  });
  server.on('error', error => { console.error('Unable to start:', error.message); process.exitCode = 1; });
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => server.close(() => process.exit(0)));
  }
}

module.exports = { createApp };
