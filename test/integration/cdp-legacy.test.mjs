import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ready, run, shows } from './bios.mjs';
import { automation, hits, read, VAULT } from './cdp-fixture.mjs';
import { observeExtensionCommands } from './extension-commands.mjs';
import { CURRENT_EXTENSION, realExtension, SEVEN } from './real-extension.mjs';

for (const scenario of ['7.9.13', '7.9.5', '7.9.4']) {
  const extension = CURRENT_EXTENSION;
  test(`real slicc-extension ${extension.version}: legacy scenario ${scenario}: playwright-cli opens about:blank on an opaque origin, drives an ordinary page, the vault stays out, and no driven document has the extension's origin`, {
    timeout: 10 * 60 * 1000,
  }, async (t) => {
    const real = await realExtension({ extension, rules: ['MAP vault.sliccy.ai 127.0.0.1'] });
    t.after(() => real.close());
    const page = await real.page(t);
    await page.goto(SEVEN);
    await ready(page);
    assert.deepEqual(await automation(page), { via: 'extension' });
    assert.equal(await page.evaluate(() => globalThis.sliccExtension.version), extension.version);
    await page.evaluate(() => {
      globalThis.contextOrigins = [];
      globalThis.sliccExtension.cdp.on((message) => {
        if (message.method === 'Runtime.executionContextCreated')
          globalThis.contextOrigins.push({
            origin: message.params.context.origin,
            type: message.params.context.auxData?.type ?? null,
          });
      });
    });
    real.overrides.set(
      '/driven.html',
      '<!doctype html><title>driven</title><h1>Driven past the real shield</h1>'
    );
    const target = new URL('/driven.html', real.url);
    target.hostname = 'localhost';
    await run(
      page,
      `playwright-cli open about:blank > /tmp/pw 2>&1 && playwright-cli eval 'self.origin' > /tmp/origin 2>&1 && playwright-cli goto ${target.href} >> /tmp/pw 2>&1 && playwright-cli snapshot >> /tmp/pw 2>&1; echo pw-$? >> /tmp/pw; echo "pw-""done"`
    );
    await shows(page, 'pw-done', 180000);
    const pw = await read(page, '/tmp/pw');
    assert.doesNotMatch(pw, /slicc: refused/, pw);
    assert.match(pw, /heading "Driven past the real shield"/, pw);
    assert.match(pw, /pw-0/, pw);
    const origin = await read(page, '/tmp/origin');
    assert.match(origin, /null/, `the opened about:blank's self.origin: ${origin}`);
    assert.doesNotMatch(origin, /chrome-extension:/, origin);
    hits.length = 0;
    await run(
      page,
      `playwright-cli goto ${VAULT} > /tmp/vault 2>&1; playwright-cli eval 'self.origin + " " + location.href + " " + document.title' >> /tmp/vault 2>&1; echo "vault-""done"`
    );
    await shows(page, 'vault-done', 60000);
    const vault = await read(page, '/tmp/vault');
    assert.ok(
      !hits.some((hit) => hit.startsWith('vault.sliccy.ai')),
      `the vault was served: ${hits.join(' ')}`
    );
    assert.doesNotMatch(vault, /VAULT-MARK|VAULT-BODY-MARK/, vault);
    assert.doesNotMatch(vault, /chrome-extension:/, vault);
    real.overrides.set(
      '/hop.html',
      `<!doctype html><title>hop</title><meta http-equiv="refresh" content="0;url=${VAULT}">`
    );
    const hop = new URL('/hop.html', real.url);
    hop.hostname = 'localhost';
    await run(
      page,
      `playwright-cli goto ${hop.href} > /tmp/hop 2>&1; playwright-cli eval 'self.origin + " " + location.href' >> /tmp/hop 2>&1; echo "hop-""done"`
    );
    await shows(page, 'hop-done', 60000);
    const hopped = await read(page, '/tmp/hop');
    assert.doesNotMatch(hopped, /chrome-extension:|VAULT-MARK/, hopped);
    assert.ok(
      !hits.some((hit) => hit.startsWith('vault.sliccy.ai')),
      `the vault was served after a hop: ${hits.join(' ')}`
    );
    const finish = await observeExtensionCommands(page);
    await run(
      page,
      `playwright-cli goto about:blank > /tmp/inherit-plain 2>&1; echo plain-exit-$? >> /tmp/inherit-plain; playwright-cli goto ' about:blank' > /tmp/inherit-spaced 2>&1; echo spaced-exit-$? >> /tmp/inherit-spaced; cat /tmp/inherit-plain /tmp/inherit-spaced > /tmp/inherit; playwright-cli eval 'self.origin' >> /tmp/inherit 2>&1; echo "inherit-""done"`
    );
    await shows(page, 'inherit-done', 60000);
    const { commands, ...forwarding } = await finish();
    assert.ok(
      commands > 0,
      'the complete inherited phase observed actual extension backend commands'
    );
    assert.deepEqual(forwarding, {
      bound: true,
      started: true,
      ended: true,
      aboutNavigations: 0,
    });
    for (const [file, exit] of [
      ['/tmp/inherit-plain', 'plain'],
      ['/tmp/inherit-spaced', 'spaced'],
    ]) {
      const refused = await read(page, file);
      assert.match(refused, /slicc: refused:/, refused);
      assert.match(refused, new RegExp(`^${exit}-exit-[1-9]\\d*$`, 'm'), refused);
    }
    const inherit = await read(page, '/tmp/inherit');
    assert.doesNotMatch(inherit, /chrome-extension:/, inherit);
    const recoveryVersions = ['7.5.1', '7.6.2', '7.6.3', '7.6.4'];
    if (recoveryVersions.includes(extension.version)) {
      const recoveredTitle = `Recovered ordinary ${extension.version}`;
      real.overrides.set(
        '/recovered.html',
        `<!doctype html><title>${recoveredTitle}</title><h1>${recoveredTitle}</h1>`
      );
      const recoveredUrl = new URL('/recovered.html', target.href);
      recoveredUrl.searchParams.set('extension', extension.version);
      await run(
        page,
        `playwright-cli goto ${recoveredUrl.href} > /tmp/recovery 2>&1; echo recovery-goto-$? >> /tmp/recovery; playwright-cli eval 'location.href + " " + document.title' >> /tmp/recovery 2>&1; echo recovery-read-$? >> /tmp/recovery; playwright-cli snapshot >> /tmp/recovery 2>&1; echo recovery-snapshot-$? >> /tmp/recovery; echo "recovery-""done"`
      );
      await shows(page, 'recovery-done', 180000);
      const recovered = await read(page, '/tmp/recovery');
      assert.match(recovered, /^recovery-goto-0$/m, recovered);
      assert.match(recovered, /^recovery-read-0$/m, recovered);
      assert.match(recovered, /^recovery-snapshot-0$/m, recovered);
      assert.ok(recovered.includes(`${recoveredUrl.href} ${recoveredTitle}`), recovered);
      assert.match(
        recovered,
        new RegExp(`heading "${recoveredTitle.replaceAll('.', '\\.')}"`),
        recovered
      );
      assert.doesNotMatch(
        recovered,
        /slicc: refused|VAULT-MARK|VAULT-BODY-MARK|chrome-extension:/,
        recovered
      );
      assert.ok(
        !hits.some((hit) => hit.startsWith('vault.sliccy.ai')),
        `the vault was served during recovery: ${hits.join(' ')}`
      );
    }
    const origins = await page.evaluate(() => globalThis.contextOrigins);
    assert.ok(real.extension, 'the harness extension is loaded');
    const harness = ({ origin, type }) =>
      type === 'isolated' && origin === `chrome-extension://${real.extension.id}`;
    assert.deepEqual(
      origins.filter((each) => !harness(each) && /^chrome-extension:/i.test(each.origin)),
      [],
      `a driven tab's context had the extension's origin: ${JSON.stringify(origins)}`
    );
  });
}
