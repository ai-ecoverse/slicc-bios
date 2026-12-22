import assert from 'node:assert/strict';
import { test } from 'node:test';
import { biosApprovalId } from '../../src/seed/approvals.js';
import { withSecrets } from '../../src/seed/secrets.js';
import {
  AUTO,
  arriving,
  ask,
  broke,
  forwardable,
  forwarding,
  messages,
  named,
  owner,
  PLACEHOLDER,
  quiet,
  row,
  vaultTab,
  warnings,
  watched,
} from './access-subscribers-fixture.mjs';
import { eventually } from './bios.mjs';

function oauthTab(t) {
  let pair = { placeholders: [], scrub: null };
  const tab = vaultTab(t, {
    ...AUTO,
    placeholders: () => pair,
    status: () => ({
      status: { protocol: 1, version: '1.30.0', capabilities: { kernelOAuth: 1 }, locked: false },
    }),
    sealed: () => ({ reply: { v: 1, capabilities: { kernelOAuth: 1 } } }),
  });
  return {
    ...tab,
    async ready() {
      tab.load();
      tab.welcome();
      await eventually(() =>
        assert.deepEqual(
          tab.sent.map(({ op }) => op),
          ['list', 'placeholders']
        )
      );
      pair = { placeholders: [PLACEHOLDER], scrub: { needed: true, version: 1, ready: true } };
    },
    capabilities: () =>
      tab.vault.sealed({
        op: 'capabilities',
        caller: { pid: 7, uid: 0, user: 'root', tag: 'cone' },
      }),
  };
}

const secretAsk = (createdAt) => ({
  kind: 'ask',
  id: 7,
  name: 'INERT_NAME',
  uid: 1000,
  requester: { kind: 'agent', name: 'cone', where: 'cone' },
  createdAt,
  expiresAt: createdAt + 60_000,
});

test('a vault status subscriber that throws on the welcome, registered before a healthy one, leaves the healthy one hearing the status, and a call made before the welcome is still sent once and answered', async (t) => {
  const warned = quiet(t);
  const tab = vaultTab(t);
  const statuses = [];
  tab.vault.port.on('status', (status) => {
    if (status) broke();
  });
  tab.vault.port.on('status', (status) => statuses.push(status));
  tab.load();
  const early = watched(tab.vault.call('list'));
  tab.welcome();
  await eventually(() => assert.equal(early.state, 'resolved'));
  assert.deepEqual(early.value.list.secrets, []);
  assert.deepEqual(statuses, [null, { locked: false }]);
  assert.equal(tab.vault.port.availability(), 'ready');
  assert.equal(tab.ops('list').length, 2);
  assert.deepEqual(warnings(warned), ['vault: the panel broke']);
});

test('a call a vault status subscriber makes while the welcome is dispatched is posted to the vault once', async (t) => {
  const tab = vaultTab(t);
  let audit = null;
  tab.vault.port.on('status', (status) => {
    if (status && !audit) audit = watched(tab.vault.port.audit());
  });
  tab.load();
  tab.welcome();
  await eventually(() => assert.equal(audit?.state, 'resolved'));
  assert.equal(tab.ops('audit').length, 1);
});

test('a reconnect a vault status subscriber starts while the welcome is dispatched posts no call on the new port before that port is welcomed, and each call once after', async (t) => {
  const tab = vaultTab(t);
  let reconnected = false;
  tab.vault.port.on('status', (status) => {
    if (!status || reconnected) return;
    reconnected = true;
    void tab.vault.reconnect();
  });
  tab.load();
  const asked = watched(tab.vault.port.enter({ name: 'GITHUB_TOKEN' }));
  tab.welcome();
  await eventually(() => assert.equal(tab.frame.hellos, 2));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(tab.ops('enter'), []);
  tab.welcome();
  await eventually(() => assert.equal(tab.ops('enter').length, 1));
  assert.equal(tab.ops('enter')[0].hello, 2);
  assert.equal(asked.state, 'pending');
});

test('a vault status subscriber that throws when the vault reconnects or closes, registered before a healthy one, leaves the reconnect saying hello again and the close removing the frame', async (t) => {
  const warned = quiet(t);
  const tab = vaultTab(t);
  const statuses = [];
  tab.load();
  tab.welcome();
  await eventually(() => assert.deepEqual(tab.vault.port.status(), { locked: false }));
  tab.vault.port.on('status', (status) => {
    if (status === null) broke();
  });
  tab.vault.port.on('status', (status) => statuses.push(status));
  await tab.vault.reconnect();
  assert.equal(tab.frame.hellos, 2);
  tab.vault.close();
  assert.equal(tab.frame.removed, true);
  assert.deepEqual(statuses, [null, null]);
  assert.deepEqual(warnings(warned), ['vault: the panel broke']);
});

test('a vault status subscriber that throws when the vault locks, registered before an in-flight credentialed forward, still stops that forward', async (t) => {
  const warned = quiet(t);
  const tab = vaultTab(t);
  tab.load();
  tab.welcome(forwardable);
  await eventually(() => assert.equal(tab.vault.forwardEpoch(), 1));
  tab.vault.port.on('status', (status) => {
    if (status?.locked) broke();
  });
  const { running, entered } = forwarding(tab.vault);
  await entered;
  tab.post({ v: 1, event: 'status', status: { ...forwardable, locked: true } });
  await eventually(() => assert.equal(running.state, 'rejected'));
  assert.deepEqual(warnings(warned), ['vault: the panel broke']);
});

test("a vault placeholders subscriber that throws during a kernel OAuth op's scrub barrier, registered before a healthy one, keeps the op refused as ENOTCONN and never sends it to the vault, and the healthy one still gets the placeholders", async (t) => {
  const warned = quiet(t);
  const tab = oauthTab(t);
  const listed = [];
  tab.vault.port.on('placeholders', (list) => {
    if (list.includes(PLACEHOLDER)) broke();
  });
  tab.vault.port.on('placeholders', (list) => listed.push(list));
  await tab.ready();
  assert.deepEqual(await tab.capabilities(), {
    v: 1,
    error: { code: 'ENOTCONN', message: 'Vault is unavailable' },
  });
  assert.deepEqual(
    tab.sent.map(({ op }) => op),
    ['list', 'placeholders', 'status', 'placeholders']
  );
  assert.deepEqual(listed.at(-1), [PLACEHOLDER]);
  assert.deepEqual(tab.vault.placeholders(), [PLACEHOLDER]);
  assert.deepEqual(warnings(warned), ['vault: the panel broke']);
});

test('with every vault placeholders subscriber healthy, a kernel OAuth op passes the scrub barrier and reaches the vault', async (t) => {
  const tab = oauthTab(t);
  const listed = [];
  tab.vault.port.on('placeholders', (list) => listed.push(list));
  await tab.ready();
  assert.deepEqual(await tab.capabilities(), { v: 1, capabilities: { kernelOAuth: 1 } });
  assert.deepEqual(
    tab.sent.map(({ op }) => op),
    ['list', 'placeholders', 'status', 'placeholders', 'sealed']
  );
  assert.deepEqual(listed.at(-1), [PLACEHOLDER]);
});

test("a vault frame event subscriber that throws, registered before a healthy one, leaves the healthy one getting the frame's events", (t) => {
  const warned = quiet(t);
  const { frame, deliver } = messages(t);
  const heard = [];
  frame.listen(broke);
  frame.listen((event) => heard.push([event.event, event.width]));
  deliver({ type: 'slicc-vault', v: 1, event: 'size', width: 320, height: 48 });
  assert.deepEqual(heard, [['size', 320]]);
  assert.deepEqual(warnings(warned), ['vault: the panel broke']);
});

test("a secret ask's approvals and ended subscribers that throw, registered before healthy ones, leave the healthy ones hearing the ask come and go, and the vault's later status subscribers hearing the status", async (t) => {
  const warned = quiet(t);
  const tab = vaultTab(t);
  const asking = withSecrets({ list: () => [], on: () => () => {}, decide() {} }, tab.vault.port);
  const seen = [];
  const ended = [];
  const statuses = [];
  asking.port.on('approvals', (list) => {
    if (list.length) broke();
  });
  asking.port.on('approvals', (list) => seen.push(list.map((item) => item.id)));
  asking.port.on('ended', broke);
  asking.port.on('ended', (event) => ended.push(event));
  tab.vault.port.on('status', (status) => statuses.push(status?.waiting?.length ?? null));
  tab.load();
  const waiting = {
    kind: 'ask',
    id: 7,
    name: 'GITHUB_TOKEN',
    uid: 1000,
    requester: { kind: 'agent', name: 'cone' },
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
  };
  tab.welcome({ locked: false, waiting: [waiting] });
  await eventually(() => assert.deepEqual(statuses, [null, 1]));
  tab.post({ v: 1, event: 'status', status: { locked: false, waiting: [] } });
  await eventually(() => assert.deepEqual(statuses, [null, 1, 0]));
  assert.deepEqual(seen, [[], ['7'], []]);
  assert.deepEqual(ended, [{ id: '7', reason: 'answered' }]);
  assert.deepEqual(warnings(warned), ['secrets: the panel broke']);
});

for (const first of ['ask', 'sudo'])
  for (const gone of ['ask', 'sudo']) {
    const second = first === 'ask' ? 'sudo' : 'ask';
    const kept = gone === 'ask' ? 'sudo' : 'ask';
    test(`with ${arriving[first]} waiting and then ${arriving[second]}, the sudo request is listed first, and the program withdrawing ${named[gone]} ends only it, leaving ${named[kept]} listed and undecided`, async (t) => {
      const { approvals } = owner();
      const tab = vaultTab(t);
      const asking = withSecrets(approvals.port, tab.vault.port);
      const ended = [];
      asking.port.on('ended', (event) => ended.push(event));
      tab.load();
      tab.welcome({ locked: false, waiting: [] });
      const id = biosApprovalId('both');
      const leaving = new AbortController();
      const at = Date.now();
      let answer = null;
      const arrive = {
        sudo: (createdAt) => {
          answer = watched(
            approvals.approve(ask('both', { createdAt }), { signal: leaving.signal })
          );
        },
        ask: (createdAt) =>
          tab.post({
            v: 1,
            event: 'status',
            status: { locked: false, waiting: [secretAsk(createdAt)] },
          }),
      };
      const rows = { sudo: [id, 'sudo'], ask: ['7', 'secret'] };
      const listed = () => asking.port.list().map((item) => [item.id, item.kind]);
      arrive[first](at);
      await eventually(() => assert.deepEqual(listed(), [rows[first]]));
      arrive[second](at + 1000);
      await eventually(() => assert.deepEqual(listed(), [rows.sudo, rows.ask]));
      if (gone === 'sudo') leaving.abort();
      else {
        tab.post({ v: 1, event: 'cancelled', request: 7, state: 'withdrawn' });
        tab.post({ v: 1, event: 'status', status: { locked: false, waiting: [] } });
      }
      await eventually(() => assert.deepEqual(listed(), [rows[kept]]));
      const flushed = watched(tab.vault.call('list'));
      await eventually(() => assert.equal(flushed.state, 'resolved'));
      assert.deepEqual(tab.ops('cancel'), []);
      assert.deepEqual(ended, [{ id: rows[gone][0], reason: 'withdrawn' }]);
      assert.equal(
        row(approvals.port.history(), id).state,
        gone === 'sudo' ? 'withdrawn' : 'pending'
      );
      assert.deepEqual(
        answer,
        gone === 'sudo' ? { state: 'resolved', value: 'deny' } : { state: 'pending' }
      );
      assert.deepEqual(listed(), [rows[kept]]);
    });
  }
