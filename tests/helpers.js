const { once } = require('node:events');
const { createApp } = require('../server');

async function start(t, options = {}) {
  const app = createApp({ databasePath: ':memory:', organizerKey: 'test-organizer-key', ...options });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => new Promise((resolve, reject) => app.server.close(error => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  function client() {
    let cookie = '';
    return async (endpoint, body, headers = {}, method) => {
      const httpMethod = method || (body !== undefined ? 'POST' : 'GET');
      const response = await fetch(`${base}/api/${endpoint}`, {
        method: httpMethod,
        headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), cookie, ...headers },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      });
      const setCookie = response.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0];
      return { status: response.status, data: await response.json() };
    };
  }
  return { ...app, client, base };
}

function suggestion(round, title = 'Mini golf') {
  return { round, title, description: 'An afternoon together', category: 'Games', cost: '$20 / person', location: 'Downtown' };
}

module.exports = { start, suggestion };
