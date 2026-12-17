import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, run, shows } from './bios.mjs';
import { chrome, elsewhere, fakeExtension, port, read } from './cdp-fixture.mjs';

const tides =
  '<!doctype html><title>Tide tables</title><style>body{font:16px system-ui;margin:0;color:#1d2b36}header{background:#0b5b7a;color:#fff;padding:18px 32px;font-size:22px}main{padding:24px 32px;display:grid;grid-template-columns:1fr 320px;gap:24px}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #d8e3ea;padding:8px;text-align:left}aside{background:#e8f3f8;border-radius:12px;padding:16px}input{font:inherit;padding:6px;width:180px}button{font:inherit;padding:6px 14px;background:#0b5b7a;color:#fff;border:0;border-radius:6px}</style><header>tidewatch.example · Harbor forecast</header><main><section><h1>Tide tables</h1><table><tr><th>Time</th><th>Height</th><th>Tide</th></tr><tr><td>04:12</td><td>3.4 m</td><td>High</td></tr><tr><td>10:31</td><td>0.6 m</td><td>Low</td></tr><tr><td>16:40</td><td>3.2 m</td><td>High</td></tr><tr><td>22:55</td><td>0.8 m</td><td>Low</td></tr></table></section><aside><p><input aria-label="Port" placeholder="Port"></p><p><button>Show forecast</button></p></aside></main>';

const lighthouse =
  '<!doctype html><title>Lighthouse log</title><style>body{font:16px system-ui;margin:0;color:#2b2416}header{background:#7a4b0b;color:#fff;padding:18px 32px;font-size:22px}main{padding:24px 32px}li{margin:8px 0}</style><header>lighthouse.example · Keeper’s log</header><main><h1>Lighthouse log</h1><ul><li>06:00 Lamp off, lens cleaned</li><li>12:00 Visibility 8 nm</li><li>18:30 Lamp on</li></ul></main>';

test('the browser port lists only the tabs the agent drives, holds them for a while, and shows them', async (t) => {
  const page = await chrome.page(t);
  const extension = await fakeExtension(page);
  t.after(extension.close);
  await boot(page);
  chrome.overrides.set(
    '/port.html',
    '<!doctype html><title>Tide tables</title><h1 style="font-size:96px">Tide tables</h1>'
  );
  const target = elsewhere('/port.html');
  const foreign = await (
    await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })
  ).json();
  t.after(() => fetch(`http://127.0.0.1:${port}/json/close/${foreign.id}`));

  await run(page, `playwright-cli open ${target} && echo opened-$?`);
  await shows(page, 'opened-0');
  const listed = () => document.querySelector('slicc-app').model.browser.list();
  const opened = () => {
    const tabs = document.querySelector('slicc-app').model.browser.list();
    const away = ({ url, title, status }) =>
      url &&
      url !== 'about:blank' &&
      title &&
      title !== 'about:blank' &&
      !url.endsWith(title) &&
      status === 'complete';
    return tabs.length > 0 && tabs.every(away) && tabs;
  };
  let tabs;
  try {
    tabs = await page.within(30000, opened);
  } catch (error) {
    throw new Error(
      `the agent's tab never left about:blank in the list: ${error.message}\nlast list: ${JSON.stringify(await page.evaluate(listed))}`
    );
  }
  assert.deepEqual(
    tabs.map(({ url, title, agentId }) => [url, title, agentId]),
    [[target, 'Tide tables', null]]
  );
  assert.equal(tabs[0].controlled, true);
  const shot = await page.evaluate(
    (id) => document.querySelector('slicc-app').model.browser.screenshot(id),
    tabs[0].id
  );
  assert.match(shot, /^data:image\/jpeg;base64,\/9j\//);
  const refused = await page.evaluate(
    (id) =>
      document
        .querySelector('slicc-app')
        .model.browser.screenshot(id)
        .then(
          () => 'shown',
          (error) => error.message
        ),
    foreign.id
  );
  assert.equal(refused, `not a tab SLICC is using: ${foreign.id}`);
  await page.within(
    20000,
    () => document.querySelector('slicc-app').model.browser.list()[0]?.controlled === false
  );
  assert.ok(extension.sent.includes('Page.captureScreenshot'));
  assert.ok(extension.sent.includes('Target.detachFromTarget'));
  assert.equal(extension.sent.filter((method) => method.startsWith('Slicc.')).length, 0);

  await run(page, 'playwright-cli close && echo closed-$?');
  await shows(page, 'closed-0');
  await page.until(() => document.querySelector('slicc-app').model.browser.list().length === 0);
  assert.deepEqual(page.errors, []);
});

test('playwright-cli’s reports become private action rows, and Stop closes the agent’s connection', async (t) => {
  const page = await chrome.page(t);
  const extension = await fakeExtension(page);
  t.after(extension.close);
  await boot(page);
  chrome.overrides.set(
    '/form.html',
    '<!doctype html><title>Tide form</title><input aria-label="Port"><button>Show forecast</button>'
  );
  const target = elsewhere('/form.html');
  await page.evaluate(() => {
    window.rows = [];
    document
      .querySelector('slicc-app')
      .model.browser.on('action', (row) => window.rows.push(JSON.stringify(row)));
  });
  const agent = 'SLICC_AGENT=cone:harbor';
  await run(
    page,
    `${agent} playwright-cli open '${target}?q=QUERYSECRET#FRAGSECRET' && ${agent} playwright-cli snapshot > /tmp/snap && ref=$(grep -o 'textbox "Port" \\[ref=[a-z0-9]*' /tmp/snap | sed 's/.*ref=//') && ${agent} playwright-cli fill $ref secret-text && ${agent} playwright-cli eval 'document.title + "-hidden-source"' && { ${agent} playwright-cli eval 'throw new Error("EVALSECRET")'; echo acted-$?; }`
  );
  await shows(page, 'acted-1');
  const rows = await page.until(() => {
    const rows = document.querySelector('slicc-app').model.browser.actions();
    return rows.length >= 5 && rows.every(({ status }) => status !== 'running') && rows;
  });
  assert.deepEqual(
    rows.map(({ kind, status, agentId }) => [kind, status, agentId]),
    [
      ['open', 'done', 'harbor'],
      ['snapshot', 'done', 'harbor'],
      ['fill', 'done', 'harbor'],
      ['eval', 'done', 'harbor'],
      ['eval', 'failed', 'harbor'],
    ]
  );
  assert.equal('error' in rows[4], false);
  const [opened, , filled] = rows;
  assert.equal(opened.value, target);
  assert.equal(filled.target, 'textbox "Port"');
  assert.equal(filled.length, 11);
  const everything = JSON.stringify([rows, await page.evaluate(() => window.rows)]);
  assert.equal(everything.includes('secret-text'), false);
  for (const secret of ['hidden-source', 'QUERYSECRET', 'FRAGSECRET', 'EVALSECRET']) {
    assert.equal(everything.includes(secret), false, secret);
  }
  const tabs = await page.evaluate(() => document.querySelector('slicc-app').model.browser.list());
  assert.deepEqual(
    tabs.map(({ id, agentId }) => [id, agentId]),
    [[opened.tabId, 'harbor']]
  );
  await run(
    page,
    `${agent} playwright-cli goto 'data:text/html,<p>DATASECRET</p>' > /dev/null 2>&1; ${agent} playwright-cli goto 'javascript:void("JSSECRET")' > /dev/null 2>&1; ${agent} playwright-cli goto 'host:8080/HOSTSECRET' > /dev/null 2>&1; ${agent} playwright-cli goto 'user:USERSECRET@host/x' > /dev/null 2>&1; echo opaque-done`
  );
  await shows(page, 'opaque-done');
  const opaque = await page.until(() => {
    const gone = document
      .querySelector('slicc-app')
      .model.browser.actions()
      .filter(({ kind }) => kind === 'goto');
    return gone.length === 4 && gone.every(({ status }) => status !== 'running') && gone;
  });
  assert.deepEqual(
    opaque.map(({ value }) => value),
    ['data:', 'javascript:', undefined, undefined]
  );
  const later = JSON.stringify([
    await page.evaluate(() => document.querySelector('slicc-app').model.browser.actions()),
    await page.evaluate(() => window.rows),
  ]);
  for (const secret of ['DATASECRET', 'JSSECRET', 'HOSTSECRET', 'USERSECRET']) {
    assert.equal(later.includes(secret), false, secret);
  }
  assert.equal(extension.sent.filter((method) => method.startsWith('Slicc.')).length, 0);

  const cone = 'cone';
  await run(
    page,
    `SLICC_AGENT=cone:${cone} playwright-cli eval 'new Promise(() => {})' > /tmp/held 2>&1; echo "held-$?"`
  );
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.browser.actions()
      .some(({ kind, status }) => kind === 'eval' && status === 'running')
  );
  await page.evaluate((cone) => document.querySelector('slicc-app').model.agent.stop(cone), cone);
  await shows(page, 'held-1');
  const stopped = await page.evaluate(() =>
    document.querySelector('slicc-app').model.browser.actions().at(-1)
  );
  assert.deepEqual([stopped.kind, stopped.status, stopped.error], ['eval', 'failed', 'Stopped']);
  await run(page, 'playwright-cli close && echo closed-$?');
  await shows(page, 'closed-0');
  assert.deepEqual(page.errors, []);
});

test('screenshots of the browser panel: a driven tab live, two driven tabs, the All tabs view kept when the dock switches to phone, Stop and its last frame', async (t) => {
  const page = await chrome.page(t);
  const extension = await fakeExtension(page);
  t.after(extension.close);
  await boot(page);
  chrome.overrides.set('/tidewatch/forecast.html', tides);
  chrome.overrides.set('/lighthouse/log.html', lighthouse);
  const forecast = elsewhere('/tidewatch/forecast.html');
  const log = elsewhere('/lighthouse/log.html');
  const harbor = 'SLICC_AGENT=cone:harbor';
  const keeper = 'SLICC_AGENT=cone:keeper';
  const wait = "eval 'new Promise((r) => setTimeout(r, 25000))'";
  const hold = "eval 'new Promise((r) => setTimeout(r, 25000))'";
  await run(
    page,
    `mkdir -p /tmp/keeper && cd /tmp/keeper && ${keeper} playwright-cli open ${log} > /tmp/k && ${keeper} playwright-cli snapshot > /dev/null && (for n in 1 2 3 4 5 6 7 8 9 10; do ${keeper} playwright-cli ${hold} > /dev/null 2>&1; done &) ; cd /home; ${harbor} playwright-cli open ${forecast} && ${harbor} playwright-cli snapshot > /tmp/snap && ref=$(grep -o 'textbox "Port" \\[ref=[a-z0-9]*' /tmp/snap | sed 's/.*ref=//') && ${harbor} playwright-cli fill $ref Lisbon && ${harbor} playwright-cli snapshot > /tmp/snap && button=$(grep -o 'button "Show forecast" \\[ref=[a-z0-9]*' /tmp/snap | sed 's/.*ref=//') && ${harbor} playwright-cli click $button && ${harbor} playwright-cli snapshot > /dev/null; ${harbor} playwright-cli click e99 > /dev/null 2>&1; echo acted-$?; (for n in 1 2 3 4 5 6 7 8; do echo "start $n $(date +%s)" >> /tmp/harbor; ${harbor} playwright-cli ${wait} >> /tmp/harbor 2>&1 || { echo "failed $n $(date +%s)" >> /tmp/harbor; break; }; echo "end $n $(date +%s)" >> /tmp/harbor; done &)`
  );
  await shows(page, 'acted-1');
  await page.until(
    () =>
      document
        .querySelector('slicc-app')
        .model.browser.list()
        .filter(({ controlled }) => controlled).length === 2
  );
  const live = () => !!window.panel()?.querySelector('figure[data-view="live"]');
  const color = (wanted) =>
    page.evaluate((wanted) => {
      const app = document.querySelector('slicc-app');
      if (app.color !== wanted) app.toggleColor();
    }, wanted);
  const shot = (name) => page.screenshot(new URL(`browser-${name}.png`, page.dir));
  const pointer = async (selector) => {
    const { x, y } = await page.evaluate((selector) => {
      const box = window.panel().querySelector(selector).getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    }, selector);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    }
  };
  const pick = async (title) => {
    await page.until(
      () => !!window.panel()?.querySelector('[data-action="all-tabs"], li[data-id] .window')
    );
    if (await page.evaluate(() => !!window.panel().querySelector('[data-action="all-tabs"]')))
      await pointer('[data-action="all-tabs"]');
    await page.until(() => window.panel().querySelectorAll('li[data-id] .window').length === 2);
    await page.evaluate(
      (title) =>
        [...window.panel().querySelectorAll('li[data-id]')]
          .find((card) => card.textContent.includes(title))
          .querySelector('.window')
          .click(),
      title
    );
  };

  await page.evaluate(() => {
    window.panel = () => document.querySelector('slicc-app').dock.content('browser')?.shadowRoot;
    document.querySelector('slicc-app').show('browser');
  });
  await color('light');
  await pick('Tide tables');
  await page.within(20000, live);
  await page.until(() =>
    window.panel().querySelector('[data-driving="agent"]')?.textContent.includes('Watching harbor')
  );
  await page.until(() => !!window.panel().querySelector('li[data-status="failed"]'));
  await shot('live-light');
  await page.evaluate((to) => {
    const box = window.panel().querySelector('.detail .actions');
    box.scrollTop = to === 'end' ? box.scrollHeight : 0;
  }, 'end');
  await shot('actions-light');
  await page.evaluate((to) => {
    const box = window.panel().querySelector('.detail .actions');
    box.scrollTop = to === 'end' ? box.scrollHeight : 0;
  }, 'top');
  await color('dark');
  await page.within(20000, live);
  await shot('live-dark');
  await page.evaluate((to) => {
    const box = window.panel().querySelector('.detail .actions');
    box.scrollTop = to === 'end' ? box.scrollHeight : 0;
  }, 'end');
  await shot('actions-dark');
  await page.evaluate((to) => {
    const box = window.panel().querySelector('.detail .actions');
    box.scrollTop = to === 'end' ? box.scrollHeight : 0;
  }, 'top');
  await pointer('[data-action="all-tabs"]');
  await page.until(() => window.panel().querySelectorAll('li[data-controlled]').length === 2);
  await page.until(() => window.panel().querySelectorAll('.thumb img').length === 2);
  await shot('overview-dark');
  await color('light');
  await shot('overview-light');

  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 420,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.until(() => document.querySelector('slicc-app').screen === 'phone');
  await page.evaluate(() => document.querySelector('slicc-app').show('browser'));
  await page.until(() => window.panel()?.querySelectorAll('li[data-controlled]').length === 2);
  assert.equal(await page.evaluate(live), false);
  await shot('overview-420');
  await page.evaluate(() =>
    [...window.panel().querySelectorAll('li[data-controlled]')]
      .find((card) => card.textContent.includes('Tide tables'))
      .querySelector('.window')
      .click()
  );
  await page.within(20000, live);
  await shot('live-420');
  await page.until(() =>
    [...window.panel().querySelectorAll('[data-action="stop-agent"]')].some((button) =>
      button.textContent.includes('harbor')
    )
  );
  const seen = async () => {
    const state = await page.evaluate(() => {
      const browser = document.querySelector('slicc-app').model.browser;
      return {
        now: Date.now(),
        tabs: browser.list().map(({ id, url, agentId, controlled, status }) => ({
          id,
          url,
          agentId,
          controlled,
          status,
        })),
        actions: browser
          .actions()
          .slice(-12)
          .map(({ agentId, kind, status, error, at, tabId }) => ({
            agentId,
            kind,
            status,
            error,
            at,
            tabId,
          })),
      };
    });
    return `${JSON.stringify(state)}\n/tmp/harbor:\n${await read(page, '/tmp/harbor').catch((error) => error.message)}`;
  };
  try {
    await page.within(30000, () => {
      const busy = document
        .querySelector('slicc-app')
        .model.browser.actions()
        .some(({ agentId, status }) => agentId === 'harbor' && status === 'running');
      const stop = [...window.panel().querySelectorAll('[data-action="stop-agent"]')].find(
        (button) => button.textContent.includes('harbor')
      );
      if (!busy || !stop) return false;
      stop.click();
      return true;
    });
  } catch (error) {
    throw new Error(
      `harbor never had a command in flight to stop while its Stop showed: ${error.message}\n${await seen()}`
    );
  }
  try {
    await page.within(20000, () =>
      document
        .querySelector('slicc-app')
        .model.browser.actions()
        .some(({ agentId, error }) => agentId === 'harbor' && error === 'Stopped')
    );
  } catch (error) {
    throw new Error(
      `Stop never landed on harbor’s command in flight: ${error.message}\n${await seen()}`
    );
  }
  await page.until(() => window.panel().textContent.includes('No agent is using this tab'));
  await shot('stopped-420');
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.until(() => document.querySelector('slicc-app').screen === 'desktop');
  await page.evaluate(() => document.querySelector('slicc-app').show('browser'));
  await pick('Tide tables');
  await page.until(() => window.panel()?.textContent.includes('No agent is using this tab'));
  await shot('stopped-light');
  await color('dark');
  await shot('stopped-dark');
  await color('light');
  const stopped = await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.browser.actions()
      .filter(({ agentId, error }) => agentId === 'harbor' && error === 'Stopped')
  );
  assert.deepEqual(
    stopped.map(({ kind, status }) => [kind, status]),
    [['eval', 'failed']]
  );
  await page.within(60000, () =>
    document
      .querySelector('slicc-app')
      .model.browser.actions()
      .some(
        ({ agentId, kind, status }) =>
          agentId === 'keeper' && kind === 'eval' && status !== 'running'
      )
  );
  const kept = await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.browser.actions()
      .filter(({ agentId, status }) => agentId === 'keeper' && status === 'failed')
      .map(({ kind, error, at }) => ({ kind, error, at }))
  );
  assert.deepEqual(kept, [], `keeper's holds failed: ${JSON.stringify(kept)}`);
  assert.deepEqual(page.errors, []);
});
