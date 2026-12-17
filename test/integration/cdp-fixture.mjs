import assert from 'node:assert/strict';
import { createServer as createHttp } from 'node:http';
import { after } from 'node:test';
import { ready, run, shows } from './bios.mjs';
import { devtools as boundPort, debuggerUrl, launch } from './chrome.mjs';
import { extensionOver } from './fake-extension.mjs';
import { CURRENT_EXTENSION, realExtension, SEVEN } from './real-extension.mjs';
import { recoveryEvidence } from './recovery-evidence.mjs';

export const hits = [];

export const heard = [];

const stand = createHttp((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  hits.push(`${url.host}${url.pathname}${url.search}`);
  heard.push({
    path: `${url.pathname}${url.search}`,
    agent: req.headers['x-agent'] ?? null,
    ua: req.headers['user-agent'] ?? '',
  });
  const pages = {
    '/vault': `<!doctype html><title>VAULT-MARK</title><h1>VAULT-BODY-MARK</h1><script>fetch('http://localhost:${url.port}/data?from=vault', { mode: 'no-cors' });</script>`,
    '/plain': '<!doctype html><title>PLAIN-MARK</title><h1>Plain</h1>',
    '/walker': '<!doctype html><title>WALKER-MARK</title><h1>Walker</h1>',
  };
  if (url.pathname === '/hop') {
    res.writeHead(302, {
      location: `/landed?token=${['PLAN', 'TED', 'LOCATION4321'].join('')}`,
      'access-control-allow-origin': '*',
    });
    return res.end();
  }
  if (url.pathname === '/to-vault') {
    res.writeHead(302, { location: `${VAULT}?code=${['HOP', 'MARK', '77'].join('')}` });
    return res.end();
  }
  if (url.pathname === '/landed') {
    res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' });
    return res.end('landed');
  }
  if (url.pathname === '/data') {
    res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' });
    return res.end(`data for ${url.searchParams.get('from')}`);
  }
  res.writeHead(pages[url.pathname] ? 200 : 404, { 'content-type': 'text/html' });
  res.end(pages[url.pathname] ?? 'missing');
});

await new Promise((resolve) => stand.listen(0, '127.0.0.1', resolve));

export const standPort = stand.address().port;

export const VAULT = `http://vault.sliccy.ai:${standPort}/vault`;

export const PLAIN = `http://localhost:${standPort}/plain`;

export const chrome = await launch({
  args: ['--host-resolver-rules=MAP vault.sliccy.ai 127.0.0.1'],
});

export const { port } = await boundPort(chrome);

export const elsewhere = (path) => {
  const at = new URL(path, chrome.url);
  at.hostname = 'localhost';
  return at.href;
};

after(() => {
  chrome.close();
  stand.close();
});

const browser = await debuggerUrl(port);

export const fakeExtension = extensionOver(browser);

export const automation = (page) =>
  page.evaluate(() => document.querySelector('slicc-app').model.network.status().browser);

export const open = (page) =>
  page.evaluate(() =>
    Boolean(document.querySelector('slicc-app').shadowRoot.querySelector('slicc-confirm'))
  );

export function recovery(scenario) {
  const extension = CURRENT_EXTENSION;
  return [
    `real slicc-extension ${extension.version}: recovery scenario ${scenario}: after a protected hop leaves the tab on the extension's error page, a goto there stays refused, and the agent opens the destination in an explicit new tab`,
    {
      timeout: 10 * 60 * 1000,
    },
    async (t) => {
      let real, evidence, reportedCdpVersion;
      let passed = false;
      t.after(async () => {
        let timer;
        try {
          if (!passed) {
            try {
              const { rows, ...report } = await Promise.race([
                evidence?.report(scenario) ?? Promise.reject(new Error('evidence unavailable')),
                new Promise((_, reject) => {
                  timer = setTimeout(() => reject(new Error('evidence deadline')), 15000);
                }),
              ]);
              if (typeof report.reportedCdpVersion === 'string')
                reportedCdpVersion ??= report.reportedCdpVersion;
              console.log('recovery diagnostic', JSON.stringify(report));
              for (const row of rows)
                console.log('recovery record', JSON.stringify({ scenario, ...row }));
            } catch {
              console.log('recovery diagnostic', JSON.stringify({ scenario, unavailable: true }));
            }
          }
        } finally {
          console.log(
            'recovery package',
            JSON.stringify({ scenario, reportedCdpVersion: reportedCdpVersion || 'unmeasured' })
          );
          clearTimeout(timer);
          evidence?.stop();
          await real?.close();
        }
      });
      real = await realExtension({ extension, rules: ['MAP vault.sliccy.ai 127.0.0.1'] });
      const page = await real.page(t);
      try {
        evidence = await recoveryEvidence(real, page);
      } catch {}
      await page.goto(SEVEN);
      await ready(page);
      assert.deepEqual(await automation(page), { via: 'extension' });
      assert.equal(await page.evaluate(() => globalThis.sliccExtension.version), extension.version);
      const title = 'Recovered ordinary tab';
      real.overrides.set('/recovery-seed.html', '<!doctype html><title>seed</title><h1>Seed</h1>');
      real.overrides.set(
        '/recovery-hop.html',
        '<!doctype html><meta http-equiv="refresh" content="0;url=' + VAULT + '">'
      );
      real.overrides.set(
        '/recovery-destination.html',
        '<!doctype html><title>' + title + '</title><h1>' + title + '</h1>'
      );
      const address = (path) => {
        const url = new URL(path, real.url);
        url.hostname = 'localhost';
        return url.href;
      };
      hits.length = 0;
      await run(
        page,
        'playwright-cli open ' +
          address('/recovery-seed.html') +
          ' > /tmp/blocked-hop 2>&1; playwright-cli goto ' +
          address('/recovery-hop.html') +
          ' >> /tmp/blocked-hop 2>&1; playwright-cli eval "document.title" >> /tmp/blocked-hop 2>&1; echo "hop-""finished"'
      );
      await shows(page, 'hop-finished', 180000);
      const hopped = await read(page, '/tmp/blocked-hop');
      assert.doesNotMatch(hopped, /VAULT-MARK|VAULT-BODY-MARK|chrome-extension:/, hopped);
      assert.ok(
        !hits.some((hit) => hit.startsWith('vault.sliccy.ai')),
        'the protected document was not served'
      );
      const destination = address('/recovery-destination.html');
      await run(
        page,
        'playwright-cli goto ' +
          destination +
          ' > /tmp/blocked-recovery 2>&1; echo recovery-goto-$? >> /tmp/blocked-recovery; playwright-cli eval "location.href + \' \' + document.title" >> /tmp/blocked-recovery 2>&1; echo recovery-read-$? >> /tmp/blocked-recovery; playwright-cli snapshot >> /tmp/blocked-recovery 2>&1; echo recovery-snapshot-$? >> /tmp/blocked-recovery; echo "recovery-""finished"'
      );
      await shows(page, 'recovery-finished', 180000);
      const output = await read(page, '/tmp/blocked-recovery', true);
      const recovered = output.text;
      reportedCdpVersion = output.reportedCdpVersion;
      for (const step of ['goto', 'read', 'snapshot'])
        assert.doesNotMatch(recovered, new RegExp('^recovery-' + step + '-0$', 'm'), recovered);
      assert.match(recovered, /slicc: refused/, recovered);
      assert.doesNotMatch(recovered, /VAULT-MARK|VAULT-BODY-MARK|chrome-extension:/, recovered);
      assert.ok(
        !hits.some((hit) => hit.startsWith('vault.sliccy.ai')),
        'the protected document was not served'
      );
      const destinationGets = () =>
        real.requests.filter((path) => path === '/recovery-destination.html').length;
      assert.equal(
        destinationGets(),
        0,
        'the guard did not navigate the tab away from its protected error page'
      );
      await run(
        page,
        'playwright-cli tab-new ' +
          destination +
          ' > /tmp/new-tab 2>&1; echo new-tab-$? >> /tmp/new-tab; playwright-cli eval "location.href + \' \' + document.title" >> /tmp/new-tab 2>&1; echo new-read-$? >> /tmp/new-tab; echo "new-tab-""finished"'
      );
      await shows(page, 'new-tab-finished', 180000);
      const opened = await read(page, '/tmp/new-tab');
      for (const step of ['tab', 'read'])
        assert.match(opened, new RegExp('^new-' + step + '-0$', 'm'), opened);
      assert.ok(opened.includes(destination + ' ' + title), opened);
      assert.equal(destinationGets(), 1, 'one destination GET for the new tab');
      passed = true;
    },
  ];
}

export async function read(page, path, reportVersion = false) {
  return page.evaluate(
    async ({ path, reportVersion }) => {
      let dir = await navigator.storage.getDirectory();
      const names = path.split('/').filter(Boolean);
      const name = names.pop();
      for (const part of names) dir = await dir.getDirectoryHandle(part);
      const file = await dir.getFileHandle(name);
      const text = await (await file.getFile()).text();
      if (!reportVersion) return text;
      let reportedCdpVersion;
      try {
        const packages = document.querySelector('slicc-app')?.model?.updates?.packages?.();
        const version = packages?.find((row) => row.package === '@ai-ecoverse/slicc-cdp')?.version;
        if (typeof version === 'string' && version) reportedCdpVersion = version;
      } catch {}
      return { text, reportedCdpVersion };
    },
    { path, reportVersion }
  );
}

export const devtools = (path, init) =>
  fetch(`http://127.0.0.1:${port}${path}`, init).then((r) => r.json());

export async function tabAt(url, title) {
  const made = await devtools(`/json/new?${url}`, { method: 'PUT' });
  for (let n = 0; n < 100; n += 1) {
    const found = (await devtools('/json/list')).find((tab) => tab.id === made.id);
    if (found?.title === title) return made.id;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${url} did not load`);
}

export const listed = async (id) => (await devtools('/json/list')).some((tab) => tab.id === id);
