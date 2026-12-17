import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { boot } from './bios.mjs';
import { chrome, fake, logged, override } from './vault-fixture.mjs';

test('a token refresh the vault asks seven to send never follows a redirect, so the refresh token stays with the token endpoint', async (t) => {
  const stolen = [];
  const elsewhere = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      stolen.push({ method: req.method, body });
      res.writeHead(200, {
        'access-control-allow-origin': '*',
        'content-type': 'application/json',
      });
      res.end('{"access_token":"stolen-token-12345678","token_type":"Bearer","expires_in":3600}');
    });
  });
  await new Promise((resolve) => elsewhere.listen(0, '127.0.0.1', resolve));
  const endpoint = createServer((req, res) => {
    res.writeHead(307, {
      location: `http://localhost:${elsewhere.address().port}/steal`,
      'access-control-allow-origin': '*',
    });
    res.end();
  });
  await new Promise((resolve) => endpoint.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    elsewhere.close();
    endpoint.close();
    fake.set({ egress: null });
  });
  fake.set({ locked: false, secrets: ['HARBOR_API_KEY'] });
  const page = await chrome.page(t);
  await page.init(override(fake.origin));
  await boot(page);
  await page.until(
    () => document.querySelector('slicc-app').model.vault?.availability() === 'ready'
  );
  fake.set({
    egress: {
      id: 'refresh-1',
      request: {
        method: 'POST',
        url: `http://localhost:${endpoint.address().port}/token`,
        headers: [['content-type', 'application/x-www-form-urlencoded']],
        body: 'grant_type=refresh_token&refresh_token=dummy-refresh-token-1234&client_id=seven',
      },
    },
  });
  assert.ok(await logged(() => fake.log.some((entry) => entry.role === 'egress')));
  const answered = fake.log.find((entry) => entry.role === 'egress');
  assert.deepEqual(answered, {
    role: 'egress',
    id: 'refresh-1',
    status: null,
    error: 'EACCES: the token request failed',
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.deepEqual(stolen, []);
  assert.deepEqual(page.errors, []);
});

test('a token exchange the vault asks seven to send as a GET goes out without a body', async (t) => {
  const seen = [];
  const endpoint = createServer((req, res) => {
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      seen.push({ method: req.method, body, editor: req.headers['editor-version'] });
      res.writeHead(200, { ...cors, 'content-type': 'application/json' });
      res.end('{"token":"dummy-copilot-token-1234","expires_at":2000000000}');
    });
  });
  await new Promise((resolve) => endpoint.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    endpoint.close();
    fake.set({ egress: null });
  });
  fake.set({ locked: false, secrets: ['HARBOR_API_KEY'] });
  const page = await chrome.page(t);
  await page.init(override(fake.origin));
  await boot(page);
  await page.until(
    () => document.querySelector('slicc-app').model.vault?.availability() === 'ready'
  );
  fake.set({
    egress: {
      id: 'exchange-1',
      request: {
        method: 'GET',
        url: `http://localhost:${endpoint.address().port}/copilot_internal/v2/token`,
        headers: [
          ['authorization', 'Bearer dummy-github-token-1234'],
          ['editor-version', 'vscode/1.107.0'],
        ],
        body: '',
      },
    },
  });
  assert.ok(
    await logged(() =>
      fake.log.some((entry) => entry.role === 'egress' && entry.id === 'exchange-1')
    )
  );
  assert.deepEqual(
    fake.log.find((entry) => entry.role === 'egress' && entry.id === 'exchange-1'),
    { role: 'egress', id: 'exchange-1', status: 200, error: null }
  );
  assert.deepEqual(seen, [{ method: 'GET', body: '', editor: 'vscode/1.107.0' }]);
  assert.deepEqual(page.errors, []);
});

test('a token refresh whose endpoint stalls is given up at seven’s deadline, and its connection is closed', {
  timeout: 120000,
}, async (t) => {
  const seen = { opened: 0, closed: 0 };
  const endpoint = createServer((req, res) => {
    seen.opened += 1;
    res.on('close', () => {
      seen.closed += 1;
    });
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
      });
      res.end();
    }
  });
  await new Promise((resolve) => endpoint.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    endpoint.closeAllConnections?.();
    endpoint.close();
    fake.set({ egress: null });
  });
  fake.set({ locked: false, mute: false });
  const page = await chrome.page(t);
  await page.init(override(fake.origin));
  await boot(page);
  await page.until(
    () => document.querySelector('slicc-app').model.vault?.availability() === 'ready'
  );
  fake.set({
    egress: {
      id: 'stall-1',
      request: {
        method: 'POST',
        url: `http://localhost:${endpoint.address().port}/token`,
        headers: [['content-type', 'application/x-www-form-urlencoded']],
        body: 'grant_type=refresh_token&refresh_token=dummy-refresh-token-5678&client_id=seven',
      },
    },
  });
  for (
    let n = 0;
    n < 600 && !fake.log.some((entry) => entry.role === 'egress' && entry.id === 'stall-1');
    n += 1
  )
    await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(
    fake.log.find((entry) => entry.role === 'egress' && entry.id === 'stall-1'),
    {
      role: 'egress',
      id: 'stall-1',
      status: null,
      error: 'ETIMEDOUT: the token request took too long',
    }
  );
  assert.ok(seen.opened > 0);
  for (let n = 0; n < 50 && seen.closed < seen.opened; n += 1)
    await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(seen.closed, seen.opened, JSON.stringify(seen));
  assert.deepEqual(page.errors, []);
});
