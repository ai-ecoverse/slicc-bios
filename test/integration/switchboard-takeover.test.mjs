import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createSwitchboard, SWITCHBOARD_LOCK, serve } from '../../src/seed/switchboard.js';
import { joinSwitchboard, keepsStorage } from '../../src/seed/tabs.js';
import { eventually } from './bios.mjs';
import { bounded } from './full-storage-security-fixture.mjs';

const VERSIONS = { bios: '0123456789abcdef', agent: '10.18.0', run: 1 };

const kept = [];
after(() => {
  for (const port of kept) port.close();
});

function channel() {
  const { port1, port2 } = new MessageChannel();
  kept.push(port1, port2);
  return [port1, port2];
}

const apart = (scope) => ({
  request: (name, ...rest) => navigator.locks.request(`${scope} ${name}`, ...rest),
  query: () => navigator.locks.query(),
});

function current(locks) {
  const at = Object.assign(new EventTarget(), {
    navigator: { locks },
    closed: 0,
    close() {
      this.closed += 1;
    },
  });
  return {
    at,
    run: () => serve(at, { every: () => 0 }),
    take: (port) =>
      setImmediate(() => at.dispatchEvent(Object.assign(new Event('connect'), { ports: [port] }))),
  };
}

function older(locks) {
  const board = createSwitchboard({ locks, every: () => 0 });
  const forever = () => new Promise(() => {});
  return {
    run: () => locks.request(SWITCHBOARD_LOCK, forever).catch(() => {}),
    take: (port) => board.connect(port),
  };
}

function browser(locks) {
  let running = null;
  const open = () => {
    const [near, far] = channel();
    running.take(far);
    return near;
  };
  const tab = async (id, usable) => {
    const heard = [];
    const joined = await bounded(
      joinSwitchboard({ open, locks, id, retry: 25, usable }),
      `${id} to join`
    );
    joined.on('owner', ({ tab: owner }) => heard.push(owner));
    return Object.assign(joined, { heard });
  };
  return {
    tab,
    start(next) {
      running = next;
      next.run();
    },
  };
}

const owns = (tab, given) =>
  tab.own(async (from, names) => {
    given.push([from, ...names]);
    return { kernel: channel()[0] };
  }, VERSIONS);

for (const [name, make] of [
  ['an old switchboard', current],
  ['the switchboard of an older SLICC', older],
]) {
  test(`a new tab starts although ${name} the browser lost track of still runs, and all tabs meet at the new one`, async () => {
    const locks = apart(name);
    const tabs = browser(locks);
    const lost = make(locks);
    tabs.start(lost);
    const given = [];
    const owner = await tabs.tab('owner');
    owns(owner, given);
    const second = await tabs.tab('second');
    await eventually(() => assert.equal(second.owner().tab, owner.id));
    assert.ok((await bounded(second.ports(['kernel']), 'a port from the owner')).kernel);

    const next = current(locks);
    tabs.start(next);
    const fresh = await tabs.tab('fresh');
    for (const tab of [owner, second, fresh])
      await eventually(() => assert.deepEqual(tab.owner(), { tab: owner.id, versions: VERSIONS }));
    for (const tab of [owner, second]) {
      assert.equal(tab.heard.at(-1), owner.id);
      assert.ok(tab.heard.includes(null), `it hears that it lost the owner: ${tab.heard}`);
    }
    given.length = 0;
    for (const tab of [second, fresh])
      assert.ok((await bounded(tab.ports(['kernel']), `a port for ${tab.id}`)).kernel);
    assert.deepEqual(given, [
      [second.id, 'kernel'],
      [fresh.id, 'kernel'],
    ]);
    if (lost.at) await eventually(() => assert.equal(lost.at.closed, 1));
    assert.equal(next.at.closed, 0);

    const { held, pending } = await navigator.locks.query();
    const named = (list) =>
      list.filter((lock) => lock.name === `${name} ${SWITCHBOARD_LOCK}`).length;
    assert.deepEqual([named(held), named(pending)], [1, 3], 'every tab waits for the new one');
  });
}

for (const [message, name] of [
  ['Connection is lost', 'UnknownError'],
  ['The object is in an invalid state.', 'InvalidStateError'],
]) {
  test(`an owner whose storage says ${name} reloads and doesn’t offer itself to the new switchboard, while a tab that kept its storage joins it`, async () => {
    const locks = apart(`lost storage ${name}`);
    const tabs = browser(locks);
    tabs.start(current(locks));
    const root = (error) => ({
      getDirectoryHandle: async () => {
        if (error) throw error;
        return {};
      },
    });
    const reloads = [];
    const keeps = (id, error) => () => keepsStorage(root(error), () => reloads.push(id));
    const lost = new DOMException(message, name);
    const owner = await tabs.tab('owner', keeps('owner', lost));
    owns(owner, []);
    const other = await tabs.tab('other', keeps('other'));
    const empty = await tabs.tab(
      'empty',
      keeps('empty', new DOMException('gone', 'NotFoundError'))
    );
    await eventually(() => assert.equal(other.owner().tab, owner.id));

    tabs.start(current(locks));
    await eventually(() => assert.deepEqual(reloads, ['owner']));
    for (const tab of [other, empty])
      await eventually(() => assert.deepEqual(tab.heard.slice(-2), [null, null]));
    owns(other, []);
    await eventually(() => assert.equal(empty.owner().tab, other.id));
    assert.equal(owner.owner().tab, null);
    assert.deepEqual(reloads, ['owner']);
  });
}
