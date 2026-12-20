import assert from 'node:assert/strict';

async function present(page, name) {
  try {
    const handle = await page.waitForFunction(
      (key) => Object.hasOwn(globalThis, key),
      { polling: 50, timeout: 10000 },
      name
    );
    await handle.dispose();
  } catch (error) {
    const seen = await page.evaluate((key) => [location.href, typeof globalThis[key]], name);
    throw new Error(`waiting for ${name}: saw ${JSON.stringify(seen)}: ${error.message}`);
  }
}

export async function stockStartup(page, run, ordinary, protectedUrl, refusal) {
  await run('open the ordinary registration page', () => page.goto(ordinary));
  const called = [];
  const { identifier } = await run('register startup code', () =>
    page.evaluateOnNewDocument(() => {
      globalThis.stockInit = (globalThis.stockInit ?? 0) + 1;
    })
  );
  assert.equal(await page.evaluate(() => typeof globalThis.stockInit), 'undefined');
  await run('expose the ordinary callback', () =>
    page.exposeFunction('stockExposed', (value) => {
      called.push(value);
      return value + 1;
    })
  );
  const invoke = (value) => page.evaluate((n) => globalThis.stockExposed(n), value);
  assert.equal(await run('call the binding in the registration document', () => invoke(1)), 2);
  await run('load a new ordinary document', () => page.reload());
  await run('wait for the startup mark', () => present(page, 'stockInit'));
  assert.equal(
    await run('read the startup mark', () => page.evaluate(() => globalThis.stockInit)),
    1
  );
  await run('wait for the exposed function', () => present(page, 'stockExposed'));
  assert.equal(await run('call the binding in the new document', () => invoke(2)), 3);
  await assert.rejects(
    run('navigate the registered page to the vault', () => page.goto(protectedUrl)),
    refusal
  );
  assert.deepEqual(called, [1, 2]);
  await run('remove the startup registration', () =>
    page.removeScriptToEvaluateOnNewDocument(identifier)
  );
  await run('remove the exposed function', () => page.removeExposedFunction('stockExposed'));
  await run('register the post-removal witness', () =>
    page.evaluateOnNewDocument(() => {
      globalThis.stockFence = true;
    })
  );
  await run('load an ordinary document after removal', () => page.goto(ordinary));
  await run('wait for the post-removal witness', () => present(page, 'stockFence'));
  assert.deepEqual(
    await page.evaluate(() => [
      typeof globalThis.stockInit,
      typeof globalThis.stockExposed,
      typeof globalThis.puppeteer_stockExposed,
    ]),
    ['undefined', 'undefined', 'undefined']
  );
}
