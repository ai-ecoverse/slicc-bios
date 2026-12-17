import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CLICK_DISMISSED, CLICK_LATE, createClicks } from '../../src/seed/clicks.js';
import { tabList } from '../../src/seed/live.js';
import {
  broke,
  click,
  lone,
  manual,
  quiet,
  warnings,
  watched,
} from './access-subscribers-fixture.mjs';
import { eventually } from './bios.mjs';

function tabs() {
  const open = new Set();
  return () => {
    const end = {
      posted: [],
      onmessage: null,
      postMessage(data) {
        end.posted.push(structuredClone(data));
        for (const other of open)
          if (other !== end) {
            const copy = structuredClone(data);
            setImmediate(() => other.onmessage?.({ data: copy }));
          }
      },
    };
    open.add(end);
    return end;
  };
}

function clicking(channel = lone(), tab = 'tab-1') {
  const timers = manual();
  const clicks = createClicks({ channel, tab, events: {}, notice: () => () => {}, timers });
  const seen = [];
  const ended = [];
  return {
    clicks,
    timers,
    seen,
    ended,
    healthy() {
      clicks.port.on('approvals', (list) => seen.push(list.map((item) => item.id)));
      clicks.port.on('ended', (event) => ended.push(event));
    },
  };
}

test('a clicks subscriber that throws on a new click request, registered before a healthy one, shows the healthy one the request, and the click is withdrawn and refused, as it was refused when the error reached it, and never offered to the other tabs', async (t) => {
  const warned = quiet(t);
  const channel = lone();
  const { clicks, seen, ended, healthy } = clicking(channel);
  clicks.port.on('approvals', broke);
  healthy();
  const asked = watched(clicks.ask(click));
  await eventually(() => assert.deepEqual(asked, { state: 'rejected', error: CLICK_DISMISSED }));
  assert.deepEqual(seen, [['click:tab-1:1'], []]);
  assert.deepEqual(ended, [{ id: 'click:tab-1:1', reason: 'withdrawn' }]);
  assert.equal(
    channel.posted.some((message) => message.list?.length),
    false
  );
  assert.deepEqual(warnings(warned), ['clicks: the panel broke']);
});

test('a click a subscriber allows while it is being shown, with a later subscriber failing to show it, is withdrawn and refused: the failed publication wins over the decision', async (t) => {
  const warned = quiet(t);
  const { clicks, ended, healthy } = clicking();
  clicks.port.on('approvals', (list) => {
    if (list.length) void clicks.port.decide(list[0].id, 'once');
  });
  clicks.port.on('approvals', (list) => {
    if (list.length) broke();
  });
  healthy();
  const asked = watched(clicks.ask(click));
  await eventually(() => assert.deepEqual(asked, { state: 'rejected', error: CLICK_DISMISSED }));
  assert.deepEqual(ended, [{ id: 'click:tab-1:1', reason: 'withdrawn' }]);
  assert.deepEqual(warnings(warned), ['clicks: the panel broke']);
});

test('a click a subscriber allows while it is being shown, with every subscriber showing it, is allowed once it has been shown', async () => {
  const { clicks, seen, healthy } = clicking();
  clicks.port.on('approvals', (list) => {
    if (list.length) void clicks.port.decide(list[0].id, 'once');
  });
  healthy();
  const asked = watched(clicks.ask(click));
  await eventually(() => assert.deepEqual(asked, { state: 'resolved', value: undefined }));
  assert.deepEqual(seen, [['click:tab-1:1'], []]);
});

test('a click whose program aborts it while it is being shown is withdrawn with the abort, even when a subscriber allowed it first', async () => {
  const { clicks } = clicking();
  const leaving = new AbortController();
  clicks.port.on('approvals', (list) => {
    if (!list.length) return;
    void clicks.port.decide(list[0].id, 'once');
    leaving.abort(new Error('the program went away'));
  });
  const asked = watched(clicks.ask({ ...click, signal: leaving.signal }));
  await eventually(() =>
    assert.deepEqual(asked, { state: 'rejected', error: 'the program went away' })
  );
});

test('a click allowed while a subscriber fails to take its end is withdrawn and refused, and the tab that asked and the other tabs agree it was withdrawn', async (t) => {
  const warned = quiet(t);
  const open = tabs();
  const asking = clicking(open(), 'tab-1');
  const other = clicking(open(), 'tab-2');
  other.healthy();
  let shown = false;
  asking.clicks.port.on('approvals', (list) => {
    if (list.length) shown = true;
    else if (shown) broke();
  });
  asking.healthy();
  const asked = watched(asking.clicks.ask(click));
  await eventually(() => assert.deepEqual(other.seen.at(-1), ['click:tab-1:1']));
  await asking.clicks.port.decide('click:tab-1:1', 'once');
  await eventually(() => assert.deepEqual(asked, { state: 'rejected', error: CLICK_DISMISSED }));
  await eventually(() =>
    assert.deepEqual(other.ended, [{ id: 'click:tab-1:1', reason: 'withdrawn' }])
  );
  assert.deepEqual(asking.ended, [{ id: 'click:tab-1:1', reason: 'withdrawn' }]);
  assert.deepEqual(warnings(warned), ['clicks: the panel broke']);
});

test("with every clicks subscriber healthy, the owner's click allows the request, and the other tabs hear it was answered", async () => {
  const open = tabs();
  const asking = clicking(open(), 'tab-1');
  const other = clicking(open(), 'tab-2');
  other.healthy();
  asking.healthy();
  const asked = watched(asking.clicks.ask(click));
  await eventually(() => assert.deepEqual(other.seen.at(-1), ['click:tab-1:1']));
  await asking.clicks.port.decide('click:tab-1:1', 'once');
  await eventually(() => assert.deepEqual(asked, { state: 'resolved', value: undefined }));
  await eventually(() =>
    assert.deepEqual(other.ended, [{ id: 'click:tab-1:1', reason: 'answered' }])
  );
});

test('a clicks ended subscriber that throws when a click request expires, registered before a healthy one, leaves the request refused as late and the healthy one hearing it expired', async (t) => {
  const warned = quiet(t);
  const { clicks, timers, ended, healthy } = clicking();
  clicks.port.on('ended', broke);
  healthy();
  const asked = watched(clicks.ask(click));
  timers.fire();
  await eventually(() => assert.deepEqual(asked, { state: 'rejected', error: CLICK_LATE }));
  assert.deepEqual(ended, [{ id: 'click:tab-1:1', reason: 'expired' }]);
  assert.deepEqual(warnings(warned), ['clicks: the panel broke']);
});

test("a subscriber of a tab's shared list that throws, registered before a healthy one, leaves set() returning, the healthy one hearing the change and the other tabs told", (t) => {
  const warned = quiet(t);
  const channel = lone();
  const shared = tabList({ channel, tab: 'tab-1', events: {} });
  let heard = 0;
  shared.on(broke);
  shared.on(() => {
    heard += 1;
  });
  shared.set([{ id: 'live:tab-1:9' }]);
  assert.equal(heard, 1);
  assert.deepEqual(channel.posted.at(-1), { from: 'tab-1', list: [{ id: 'live:tab-1:9' }] });
  assert.deepEqual(warnings(warned), ['live: the panel broke']);
});
