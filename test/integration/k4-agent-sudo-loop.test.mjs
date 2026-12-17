import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, connectAccount, listsAccount, ready, run, shows } from './bios.mjs';
import { chrome, find, KEY } from './k4-agent-fixture.mjs';

async function armed(page) {
  await page.evaluate(async () => {
    const walk = (root) => {
      const found = root.querySelector('slicc-approvals');
      if (found) return found;
      for (const element of root.querySelectorAll('*')) {
        const inner = element.shadowRoot && walk(element.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    const host = walk(document);
    const root = host.shadowRoot;
    const frames = () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const sig = () =>
      JSON.stringify([
        root.querySelector('dialog')?.dataset.approval,
        root.querySelector('dialog')?.dataset.gone,
        [...root.querySelectorAll('[slot=button]')].map((button) => {
          const { left, top, width, height } = button.getBoundingClientRect();
          return [
            button.dataset.action,
            button.textContent,
            button.hasAttribute('disabled'),
            button.hasAttribute('pending'),
            ...[left, top, width, height].map(Math.round),
          ];
        }),
      ]);
    await frames();
    let last = sig();
    let changed = performance.now();
    const deadline = performance.now() + 15000;
    while (performance.now() < deadline) {
      if (performance.now() - changed >= host.arming) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
      if (sig() !== last) {
        await frames();
        last = sig();
        changed = performance.now();
      }
    }
    throw new Error(`the approval buttons never stayed still for ${host.arming} ms: ${last}`);
  });
}

async function press(page, action) {
  await armed(page);
  const point = await page.evaluate(
    new Function(
      'action',
      `const button = (${find})('slicc-approvals').shadowRoot.querySelector('dialog [data-action="' + action + '"]');
      const { left, top, width, height } = button.getBoundingClientRect();
      return { x: left + width / 2, y: top + height / 2 };`
    ),
    action
  );
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
}

const rows = (page, id) =>
  page.evaluate(
    new Function(
      'id',
      `const dialog = (${find})('slicc-approvals')?.shadowRoot?.querySelector('dialog[data-approval="' + id + '"]');
      return Object.fromEntries(
        [...dialog.querySelectorAll('[slot=button][data-action]')].map((b) => {
          const { top, left } = b.getBoundingClientRect();
          return [b.dataset.action, { top: Math.round(top), left: Math.round(left) }];
        })
      );`
    ),
    id
  );

test('enforce: Deny and stop on a cone’s looping sudo ends the loop and the turn and closes the dialog without “answered elsewhere”, and a terminal’s sudo offers no Deny and stop', {
  timeout: 35 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.goto(`/#${new URLSearchParams({ users: 'enforce' })}`);
  await ready(page, ['slicc:/home# '], { tools: 'first' });
  await agentUp(page);
  await listsAccount(page, 'amazon-bedrock');
  await connectAccount(page, 'amazon-bedrock', KEY);
  await page.evaluate(() => {
    const app = document.querySelector('slicc-app');
    for (const notice of app.model.notices.list()) app.model.notices.dismiss(notice.id);
    window.asked = [];
    window.ended = [];
    window.gone = [];
    app.model.approvals.on('approvals', (list) => {
      for (const item of list)
        if (item.kind === 'sudo' && !window.asked.includes(item.id)) window.asked.push(item.id);
    });
    app.model.approvals.on('ended', (event) => window.ended.push(event));
    app.show('chat');
    void app.model.agent.send(app.model.agent.active(), 'Loop sudo');
  });
  const [looping] = await page.within(5 * 60 * 1000, () => {
    const list = document.querySelector('slicc-app').model.approvals.list();
    return list.length ? list : null;
  });
  assert.equal(looping.command, '/usr/bin/ls -la /root');
  assert.deepEqual([looping.requester.kind, looping.requester.agentId], ['agent', 'cone']);
  assert.equal(looping.stoppable, true);
  await page.until(
    new Function(
      'id',
      `const dialog = (${find})('slicc-approvals')?.shadowRoot?.querySelector('dialog[data-approval="' + id + '"]');
      return !!dialog?.querySelector('[data-action="stop"]');`
    ),
    looping.id
  );
  await page.evaluate(
    new Function(
      `const root = (${find})('slicc-approvals').shadowRoot;
      const seen = () => {
        const reason = root.querySelector('dialog')?.dataset.gone;
        if (reason) window.gone.push(reason);
      };
      new MutationObserver(seen).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-gone'] });`
    )
  );
  await armed(page);
  const layout = await rows(page, looping.id);
  const keys = Object.keys(layout).sort();
  assert.deepEqual(
    keys.filter((k) => k !== 'always'),
    ['deny', 'once', 'stop'],
    JSON.stringify(layout)
  );
  assert.ok(
    keys.every((k) => ['always', 'deny', 'once', 'stop'].includes(k)),
    JSON.stringify(layout)
  );
  assert.equal(layout.deny.top, layout.stop.top, JSON.stringify(layout));
  assert.ok(layout.deny.left < layout.stop.left, JSON.stringify(layout));
  assert.ok(
    (layout.once.top === layout.stop.top && layout.once.left > layout.stop.left) ||
      layout.once.top > layout.stop.top,
    JSON.stringify(layout)
  );
  const readingOrder = Object.entries(layout)
    .sort((a, b) => a[1].top - b[1].top || a[1].left - b[1].left)
    .map(([action]) => action);
  assert.equal(readingOrder.at(-1), 'once', JSON.stringify({ layout, readingOrder }));
  await press(page, 'stop');
  const listed = () =>
    page.evaluate(() => {
      const walk = (root) => {
        const found = root.querySelector('slicc-approvals');
        if (found) return found;
        for (const element of root.querySelectorAll('*')) {
          const inner = element.shadowRoot && walk(element.shadowRoot);
          if (inner) return inner;
        }
        return null;
      };
      const root = walk(document)?.shadowRoot;
      const dialog = root?.querySelector('dialog');
      const { dock } = document.querySelector('slicc-app');
      const terminalId = dock.api.panels
        .map((panel) => panel.id)
        .findLast((id) => id.startsWith('terminal:'));
      return {
        asked: window.asked,
        ended: window.ended,
        gone: window.gone,
        busy: document
          .querySelector('slicc-app')
          .model.agent.busy(document.querySelector('slicc-app').model.agent.active()),
        dialog: dialog
          ? { id: dialog.dataset.approval, gone: dialog.dataset.gone || null, open: dialog.open }
          : null,
        list: document
          .querySelector('slicc-app')
          .model.approvals.list()
          .map((item) => ({
            id: item.id,
            kind: item.kind,
            requester: item.requester,
            command: item.command,
            state: item.stoppable === true ? 'stoppable' : 'terminal',
          })),
        terminal: terminalId ? dock.content(terminalId).screen.textContent.slice(-500) : null,
      };
    });
  const cleared = (id) =>
    page
      .within(
        5 * 60 * 1000,
        new Function(
          'id',
          `const app = document.querySelector('slicc-app');
          const { agent } = app.model;
          const list = app.model.approvals.list();
          const walk = (root) => {
            const found = root.querySelector('slicc-approvals');
            if (found) return found;
            for (const element of root.querySelectorAll('*')) {
              const inner = element.shadowRoot && walk(element.shadowRoot);
              if (inner) return inner;
            }
            return null;
          };
          const dialog = walk(document)?.shadowRoot?.querySelector('dialog[data-approval="' + id + '"]');
          return (
            !agent.busy(agent.active()) &&
            !list.some((item) => item.id === id) &&
            !dialog
          );`
        ),
        id
      )
      .catch(async (error) => {
        throw new Error(
          `the stopped cone's approval never left the list with its dialog closed: ${error.message}\n${JSON.stringify(await listed())}`
        );
      });
  const quiet = async () => {
    const deadline = Date.now() + 5 * 60 * 1000;
    while (Date.now() < deadline) {
      const state = await listed();
      if (!state.busy && state.list.length === 0 && !state.dialog) return;
      if (state.dialog?.gone) {
        await page.evaluate(
          new Function(
            `const dialog = (${find})('slicc-approvals')?.shadowRoot?.querySelector('dialog');
            dialog?.querySelector('[data-action="close"]')?.click();`
          )
        );
        continue;
      }
      assert.equal(
        state.list.some(
          (item) =>
            item.requester?.kind === 'agent' &&
            item.state === 'stoppable' &&
            item.command === looping.command
        ),
        false,
        `Deny and stop left a cone sudo for the loop command askable: ${JSON.stringify(state)}`
      );
      await page
        .within(
          250,
          () =>
            document.querySelector('slicc-app').model.approvals.list().length === 0 &&
            !(function walk(root) {
              const found = root.querySelector('slicc-approvals');
              if (found) return found.shadowRoot?.querySelector('dialog');
              for (const element of root.querySelectorAll('*'))
                if (element.shadowRoot && walk(element.shadowRoot)) return true;
              return false;
            })(document)
        )
        .catch(() => {});
    }
    throw new Error(
      `approvals never went quiet after Deny and stop\n${JSON.stringify(await listed())}`
    );
  };
  await cleared(looping.id);
  const after = await page.evaluate(() => ({
    asked: window.asked,
    ended: window.ended,
    gone: window.gone,
  }));
  assert.deepEqual(after.asked, [looping.id], JSON.stringify(after));
  assert.deepEqual(after.gone, [], JSON.stringify(after));
  assert.equal(
    after.ended.some((event) => event.id === looping.id && event.reason !== 'answered'),
    false,
    JSON.stringify(after)
  );
  const stopLog = () =>
    page.evaluate(async () => {
      const tmp = await (await navigator.storage.getDirectory()).getDirectoryHandle('tmp');
      try {
        return await (await (await tmp.getFileHandle('stop-loop.log')).getFile()).text();
      } catch {
        return '';
      }
    });
  const log = await stopLog();
  assert.doesNotMatch(log, /try-2|loop-done/, log);
  for (const line of log.split('\n').filter((line) => line.startsWith('sudo:')))
    assert.equal(line, 'sudo: denied, and the owner stopped this turn', log);

  const terminalOf = (before, ms) =>
    page.within(
      ms,
      new Function(
        'before',
        `const walk = (root) => {
          const found = root.querySelector('slicc-approvals');
          if (found) return found;
          for (const element of root.querySelectorAll('*')) {
            const inner = element.shadowRoot && walk(element.shadowRoot);
            if (inner) return inner;
          }
          return null;
        };
        const dialog = walk(document)?.shadowRoot?.querySelector('dialog');
        if (dialog?.dataset.gone) {
          dialog.querySelector('[data-action="close"]')?.click();
          return null;
        }
        return (
          document
            .querySelector('slicc-app')
            .model.approvals.list()
            .find(
              (item) =>
                !before.includes(item.id) &&
                item.requester?.kind === 'user' &&
                item.requester?.where === 'a terminal' &&
                /id -un$/.test(item.command)
            ) ?? null
        );`
      ),
      before
    );
  await quiet();
  let before = await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.approvals.list()
      .map((item) => item.id)
  );
  await run(page, 'clear; cd /tmp; sudo -u cone sudo id -un; echo terminal=$?');
  let terminal = await terminalOf(before, 30 * 1000).catch(() => null);
  if (!terminal) {
    await quiet();
    before = await page.evaluate(() =>
      document
        .querySelector('slicc-app')
        .model.approvals.list()
        .map((item) => item.id)
    );
    await page.evaluate(() => {
      const app = document.querySelector('slicc-app');
      const { dock } = app;
      const id = dock.api.panels
        .map((panel) => panel.id)
        .findLast((id) => id.startsWith('terminal:'));
      dock.api.getPanel(id)?.api.setActive();
      dock.content(id).screen.focus();
    });
    await page.press('u', 'ctrl');
    await run(page, 'clear; cd /tmp; sudo -u cone sudo id -un; echo terminal=$?');
    terminal = await terminalOf(before, 5 * 60 * 1000).catch(async (error) => {
      throw new Error(
        `the terminal's sudo never reached approvals as a new user request: ${error.message}\nbefore=${JSON.stringify(before)}\n${JSON.stringify(await listed())}`
      );
    });
  }
  assert.equal(terminal.requester.kind, 'user');
  assert.notEqual(terminal.stoppable, true);
  await armed(page);
  assert.deepEqual(Object.keys(await rows(page, terminal.id)).sort(), ['deny', 'once']);
  await press(page, 'deny');
  await shows(page, 'terminal=1');
  const later = await stopLog();
  assert.doesNotMatch(later, /try-2|loop-done/, later);
  assert.deepEqual(page.errors, []);
});
