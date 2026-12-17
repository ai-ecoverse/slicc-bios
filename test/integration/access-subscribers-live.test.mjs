import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCdpIn, VERSION_ID } from '../../src/seed/cdp-in.js';
import { createLive } from '../../src/seed/live.js';
import { captures, plugged } from '../../src/seed/requests.js';
import { serialLive } from '../../src/seed/serial.js';
import { createPreviews, serveRequests } from '../../src/seed/serve.js';
import { snapshotStore } from '../../src/seed/snapshot.js';
import { deviceLive } from '../../src/seed/usb.js';
import {
  broke,
  lone,
  manual,
  memory,
  quiet,
  warnings,
  watched,
} from './access-subscribers-fixture.mjs';
import { eventually } from './bios.mjs';

const UNSHOWN = "SLICC couldn't show that this is live, so it didn't start";

const DRIVING_UNSHOWN = "EACCES: SLICC couldn't show that this browser is being driven";

function living(channel = lone()) {
  const live = createLive({ channel, tab: 'tab-2', events: {}, timers: manual() });
  const items = [];
  return {
    live,
    channel,
    items,
    breaking() {
      live.port.on('items', (list) => {
        if (list.length) broke();
      });
    },
    healthy() {
      live.port.on('items', (list) => items.push(list.map((item) => item.id)));
    },
  };
}

const chip = (run = () => {}) => ({
  kind: 'camera',
  label: 'Camera',
  action: { label: 'Stop', run },
});

function camera(live) {
  const state = { handled: 0 };
  const guard = captures({ live, agent: () => null, clicks: null });
  const handlers = plugged(
    {
      kinds: { 'capture.camera': {} },
      handle: async () => {
        state.handled += 1;
        return {};
      },
    },
    { 'capture.camera': async () => null },
    undefined,
    guard
  );
  state.asked = watched(
    handlers['capture.camera'](
      { kind: 'capture.camera', options: {}, stamp: { uid: 0 } },
      { gesture: async () => {} }
    )
  );
  return state;
}

function cdpStream() {
  const stream = {
    resets: [],
    versions: [],
    reads: 0,
    settled: new Promise(() => {}),
    reset(text) {
      stream.resets.push(text);
    },
    accepted(info) {
      stream.versions.push(info);
    },
    read() {
      stream.reads += 1;
      return new Promise(() => {});
    },
    write: async () => {},
    closeWrite() {},
  };
  return stream;
}

function previewsOf() {
  const stops = [];
  const hub = {
    connect: async () => {},
    hostId: () => 'host-1',
    mint: async () => ({
      status: 200,
      value: { previewToken: 'tok-1', url: 'https://preview.example/p/1/' },
    }),
    async stop(token) {
      stops.push(token);
      return { ok: true, status: 200 };
    },
    list: async () => ({ ok: true, value: { previews: [] } }),
    send: () => true,
  };
  const previews = createPreviews({
    hub,
    dial: async () => {
      throw new Error('nothing dials here');
    },
    timers: manual(),
    store: snapshotStore({ storage: memory() }),
    warn: () => {},
  });
  return { previews, stops };
}

function devices({ refusing = false } = {}) {
  const watchers = [];
  const closed = [];
  return {
    closed,
    watch(listener) {
      watchers.push(listener);
      return () => {};
    },
    close(handle) {
      closed.push(handle);
      if (refusing) throw new Error('the device would not close');
    },
    opened(handle) {
      for (const listener of watchers)
        listener({ type: 'open', handle, stamp: { uid: 0 }, since: 0, info: {} });
    },
  };
}

test('a live subscriber that throws when a live chip is shown makes add() refuse, and the chip is taken back from the healthy subscriber and never offered to the other tabs', (t) => {
  const warned = quiet(t);
  const { live, channel, items, breaking, healthy } = living();
  breaking();
  healthy();
  assert.throws(() => live.add(chip()), { name: 'NotAllowedError', message: UNSHOWN });
  assert.deepEqual(items, [['live:tab-2:1'], []]);
  assert.deepEqual(live.port.items(), []);
  assert.equal(
    channel.posted.some((message) => message.list?.length),
    false
  );
  assert.equal(live.port.act('live:tab-2:1'), undefined);
  assert.deepEqual(warnings(warned), ['live: the panel broke']);
});

test('a live subscriber that throws when a chip ends or goes, registered before a healthy one, leaves the healthy one hearing it and the other tabs told', (t) => {
  const warned = quiet(t);
  const { live, channel, items, healthy } = living();
  healthy();
  const remove = live.add(chip());
  live.port.on('items', broke);
  remove.end('Took a photo');
  remove();
  assert.deepEqual(items, [['live:tab-2:1'], ['live:tab-2:1'], []]);
  assert.deepEqual(channel.posted.at(-1), { from: 'tab-2', list: [] });
  assert.deepEqual(warnings(warned), ['live: the panel broke']);
});

test('with the live chip shown, a camera capture starts and its chip shows what it took', async () => {
  const { live } = living();
  const shot = camera(live);
  await eventually(() => assert.deepEqual(shot.asked, { state: 'resolved', value: {} }));
  assert.equal(shot.handled, 1);
  assert.deepEqual(
    live.port.items().map((item) => item.label),
    ['Took a photo']
  );
});

test('a camera capture whose live chip a subscriber fails to show never starts, is refused, and leaves no chip', async (t) => {
  quiet(t);
  const { live, breaking } = living();
  breaking();
  const shot = camera(live);
  await eventually(() => assert.deepEqual(shot.asked, { state: 'rejected', error: UNSHOWN }));
  assert.equal(shot.handled, 0);
  assert.deepEqual(live.port.items(), []);
});

test('a browser drive from a linked device whose "Driving this browser" chip a subscriber fails to show is reset before it is accepted, and no command from the device is relayed', async (t) => {
  quiet(t);
  const { live, breaking } = living();
  breaking();
  const sent = [];
  const connection = {
    onmessage: null,
    onclose: null,
    send(text) {
      sent.push(JSON.parse(text));
      queueMicrotask(() =>
        connection.onmessage(JSON.stringify({ id: VERSION_ID, result: { product: 'Chrome' } }))
      );
    },
    close() {},
  };
  const cdpIn = createCdpIn({ hook: async () => connection, allowed: () => true, live });
  const stream = cdpStream();
  void cdpIn.accept({ kind: 'cli', id: 'laptop', peer: { name: 'laptop' } }).handle(stream);
  await eventually(() => assert.deepEqual(stream.resets, [DRIVING_UNSHOWN]));
  assert.deepEqual(stream.versions, []);
  assert.equal(stream.reads, 0);
  assert.deepEqual(
    sent.map((message) => message.method),
    ['Browser.getVersion']
  );
  assert.deepEqual(live.port.items(), []);
});

test('with the live chip shown, a browser drive from a linked device is accepted and relays the device', async () => {
  const { live } = living();
  const connection = {
    onmessage: null,
    onclose: null,
    send() {
      queueMicrotask(() =>
        connection.onmessage(JSON.stringify({ id: VERSION_ID, result: { product: 'Chrome' } }))
      );
    },
    close() {},
  };
  const cdpIn = createCdpIn({ hook: async () => connection, allowed: () => true, live });
  const stream = cdpStream();
  void cdpIn.accept({ kind: 'cli', id: 'laptop', peer: { name: 'laptop' } }).handle(stream);
  await eventually(() => assert.equal(stream.reads, 1));
  assert.deepEqual(stream.versions, [{ version: { product: 'Chrome' } }]);
  assert.deepEqual(stream.resets, []);
  assert.equal(live.port.items().length, 1);
});

test('a public preview whose live chip a subscriber fails to show is stopped and revoked on the serve hub, and the publish is refused', async (t) => {
  quiet(t);
  const { previews, stops } = previewsOf();
  const { live, breaking } = living();
  breaking();
  const handlers = serveRequests({ previews: () => previews, on: () => true, live });
  const published = watched(
    handlers['serve.publish'](
      { options: { port: 8080 }, stamp: { uid: 0 } },
      { gesture: async () => {} }
    )
  );
  await eventually(() => assert.deepEqual(published, { state: 'rejected', error: UNSHOWN }));
  await eventually(() => assert.deepEqual(stops, ['tok-1']));
  assert.deepEqual(previews.list(), []);
  assert.deepEqual(live.port.items(), []);
});

test('a USB device or serial port whose live chip a subscriber fails to show is closed, and leaves no chip', async (t) => {
  quiet(t);
  const { live, breaking } = living();
  breaking();
  const usb = devices({ refusing: true });
  const serial = devices();
  deviceLive(usb, live, { kind: 'usb', label: 'Using a USB device' });
  serialLive(serial, live);
  usb.opened('usb-1');
  serial.opened('tty-1');
  await eventually(() => assert.deepEqual([usb.closed, serial.closed], [['usb-1'], ['tty-1']]));
  assert.deepEqual(live.port.items(), []);
});

test('with the live chip shown, an open USB device stays open and is listed', async () => {
  const { live } = living();
  const usb = devices();
  deviceLive(usb, live, { kind: 'usb', label: 'Using a USB device' });
  usb.opened('usb-1');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(usb.closed, []);
  assert.equal(live.port.items().length, 1);
});
