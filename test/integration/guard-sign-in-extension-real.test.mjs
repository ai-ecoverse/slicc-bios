import assert from 'node:assert/strict';
import { createServer } from 'node:https';
import { test } from 'node:test';
import { eventually, ready } from './bios.mjs';
import {
  certificate,
  realExtension,
  SEVEN,
  SIGN_IN_BASELINE,
  SIGN_IN_RELEASE,
} from './real-extension.mjs';

for (const [row, extension] of [
  ['baseline', SIGN_IN_BASELINE],
  ['release', SIGN_IN_RELEASE],
]) {
  test(`real slicc-extension ${extension.version} (${row}): the owner holds seven's sign-in before the fixture IdP receives it`, {
    timeout: 5 * 60 * 1000,
  }, async (t) => {
    const steps = [];
    const client = 'fixture-sign-in-client';
    const idp = createServer(await certificate(), (req, res) => {
      const url = new URL(req.url, 'https://idp.invalid');
      if (url.pathname !== '/ims/authorize/v2') return res.writeHead(404).end();
      steps.push([req.method, req.headers.host, url.pathname, url.searchParams.get('client_id')]);
      res.writeHead(200, { 'content-type': 'text/html' }).end('<title>Fixture IdP</title>');
    });
    await new Promise((resolve) => idp.listen(0, '127.0.0.1', resolve));
    t.after(() => {
      idp.closeAllConnections();
      idp.close();
    });
    const real = await realExtension({
      extension,
      rules: [
        `MAP ims-na1-stg1.adobelogin.com:443 127.0.0.1:${idp.address().port}`,
        'EXCLUDE 127.0.0.1',
        'EXCLUDE localhost',
        'EXCLUDE cdn.jsdelivr.net',
        'EXCLUDE registry.npmjs.org',
        'EXCLUDE raw.githubusercontent.com',
        'MAP * ~NOTFOUND',
      ],
      args: ['--disable-popup-blocking', '--no-proxy-server'],
    });
    t.after(() => real.close());
    const seven = await real.page(t);
    await seven.init(() => {
      globalThis.sliccLoginDebug = true;
      globalThis.sliccTools = false;
    });
    await seven.goto(SEVEN);
    await ready(seven, undefined, { tools: false });
    assert.deepEqual(
      await seven.evaluate(() => [
        globalThis.sliccExtension?.version,
        document.querySelector('slicc-app').model.network.status().browser.via,
      ]),
      [extension.version, 'extension']
    );
    await seven.expose('fixtureReceipt', (receipt) => steps.push(receipt));
    await seven.evaluate((clientId) => {
      const channel = new BroadcastChannel('slicc-held');
      const holds = () => JSON.parse(localStorage.getItem('slicc-os.held-targets') ?? '[]');
      const before = new Set(holds());
      let asked;
      channel.onmessage = ({ data }) => {
        if (data.type === 'hold') asked = data.marker;
        if (!asked || data.marker !== asked || !['held', 'none', 'unheld'].includes(data.type))
          return;
        globalThis.fixtureReceipt(
          JSON.stringify([data.type, holds().filter((id) => !before.has(id)).length])
        );
        globalThis.fixtureDecision = data.type;
        channel.close();
      };
      void globalThis
        .sliccLogin('adobe', async () => ({ clientId, scopes: 'openid', imsEnvironment: 'stg1' }))
        .catch((error) => {
          globalThis.fixtureDecision = error.message;
        });
    }, client);
    assert.equal(await seven.within(20000, () => globalThis.fixtureDecision), 'held');
    await eventually(() =>
      assert.deepEqual(steps, [
        ['held', 1],
        ['GET', 'ims-na1-stg1.adobelogin.com', '/ims/authorize/v2', client],
      ])
    );
  });
}
