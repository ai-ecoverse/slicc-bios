import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExitRouter } from '../../src/seed/exits.js';
import { CONTROL, DATA, END, linkFacade, record } from '../../src/seed/facade.js';
import { createLeaders } from '../../src/seed/leaders.js';
import { CALLER_GONE, createLinks } from '../../src/seed/link.js';
import { createRemote } from '../../src/seed/remote.js';
import { TRAY_HUB_KEY } from '../../src/seed/tray.js';
import { FakePeer } from './fake-peer.mjs';

const HUB = 'https://hub.test';
const JOIN = `${HUB}/join/j1`;
const cone = { users: 'enforce', uid: 1000, groups: [27] };
const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function within(promise, what, ms = 5000) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} didn't happen within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

class HeldPeer extends FakePeer {
  held = Promise.withResolvers();
  holding = false;

  createDataChannel(label) {
    const local = super.createDataChannel(label);
    if (!this.holding) return local;
    const { remote } = local;
    const opens = [remote.open.bind(remote), local.open.bind(local)];
    local.open = () => undefined;
    remote.open = () => undefined;
    this.held.resolve(() => {
      for (const open of opens) open();
    });
    return local;
  }
}

function storage() {
  const kept = new Map([[TRAY_HUB_KEY, HUB]]);
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => kept.set(key, String(value)),
    removeItem: (key) => kept.delete(key),
  };
}

function leader() {
  const asked = [];
  const peer = new FakePeer();
  const remote = createRemote({
    control: async () => ({
      prompt: async ({ text }) => {
        asked.push(text);
        return { delivered: 'run', events: [] };
      },
      abort: async () => ({ aborted: false }),
      close() {},
    }),
    ownKernel: async () => false,
  });
  const links = createLinks({
    router: createExitRouter(),
    makePeer: () => peer,
    timers: globalThis,
    agent: {
      allowed: () => true,
      handle: (link, meta, s) => remote.handle(link, meta, s),
      identified: (link) => remote.identified(link),
    },
  });
  return { asked, peer, links };
}

async function linkedSevens() {
  const owner = leader();
  const peer = new HeldPeer();
  const offered = Promise.withResolvers();
  let started = false;
  const answers = {
    async answer({ answer }) {
      await owner.links.links.get('follower')?.offer.receive({ t: 'answer', sdp: answer.sdp });
    },
    async 'ice-candidate'() {},
    async poll() {
      if (!started) {
        started = true;
        owner.links.start({
          key: 'follower',
          mode: 'remote',
          send: (message) => {
            if (message.t === 'offer') offered.resolve(message.sdp);
          },
        });
      }
      const sdp = await offered.promise;
      return { events: [{ type: 'bootstrap.offer', offer: { sdp }, sequence: 1 }] };
    },
  };
  const leaders = createLeaders({
    storage: storage(),
    name: 'follower',
    makePeer: () => {
      peer.pair(owner.peer);
      return peer;
    },
    cert: async () => ({}),
    forget: async () => undefined,
    post: async (_url, body) => {
      if (!body.action)
        return { value: { result: { action: 'signal', bootstrap: { bootstrapId: 'b1' } } } };
      return { value: (await answers[body.action](body)) ?? {} };
    },
  });
  return {
    owner,
    peer,
    leaders,
    async close() {
      const [row] = leaders.status();
      if (row) await leaders.disconnect(row.id).catch(() => undefined);
      owner.links.drop('follower', 'done');
    },
  };
}

function caller(facade) {
  const conn = facade(cone);
  const told = [];
  const answered = Promise.withResolvers();
  conn.onmessage = (bytes) => {
    told.push(bytes);
    if (bytes[0] === CONTROL) answered.resolve(JSON.parse(decoder.decode(bytes.subarray(5))));
  };
  return { conn, told, answered: answered.promise };
}

const prompt = (open) => record(CONTROL, JSON.stringify({ v: 1, join: JOIN, open }));

function watched(leaders) {
  const opened = [];
  const tried = [];
  return {
    opened,
    tried,
    open(join, meta, signal) {
      opened.push(meta);
      const opening = leaders.open(join, meta, signal);
      tried.push(
        opening.then(
          () => 'opened',
          (error) => `${error.code}: ${error.message}`
        )
      );
      return opening;
    },
  };
}

test('a cone’s prompt through the link facade reaches the other seven’s agent, scrubbed', async () => {
  const sevens = await linkedSevens();
  const facade = linkFacade({
    check: async () => null,
    scrub: async (text) => text.replace('dummy-secret', 'fnox_proxy_1'),
    leaders: sevens.leaders,
  });
  const { conn, answered } = caller(facade);
  conn.send(prompt({ kind: 'agent', op: 'prompt', text: 'Keep dummy-secret' }));
  assert.deepEqual(await within(answered, 'the facade’s answer'), {
    opened: { delivered: 'run' },
  });
  assert.deepEqual(sevens.owner.asked, ['Keep fnox_proxy_1']);
  conn.close();
  await sevens.close();
});

test('a cone’s prompt whose caller hangs up while the vault is still scrubbing it never reaches the other seven', async () => {
  const sevens = await linkedSevens();
  for (const long of [false, true]) {
    const asked = Promise.withResolvers();
    const scrubbing = Promise.withResolvers();
    const leaders = watched(sevens.leaders);
    const facade = linkFacade({
      check: async () => null,
      scrub: (text) => {
        asked.resolve(text);
        return scrubbing.promise;
      },
      leaders,
    });
    const { conn, told } = caller(facade);
    const text = 'Keep dummy-secret';
    if (long) {
      const bytes = encoder.encode(text);
      conn.send(prompt({ kind: 'agent', op: 'prompt', length: bytes.length }));
      conn.send(record(DATA, bytes));
      conn.send(record(END));
    } else conn.send(prompt({ kind: 'agent', op: 'prompt', text }));
    assert.equal(await within(asked.promise, 'the vault scrub'), text);
    const before = told.length;
    conn.close();
    scrubbing.resolve('Keep fnox_proxy_1');
    await scrubbing.promise;
    assert.deepEqual(leaders.opened, [], long ? 'a long prompt' : 'a prompt');
    assert.equal(told.length, before);
  }
  assert.deepEqual(sevens.owner.asked, []);
  await sevens.close();
});

test('a cone’s prompt whose caller hangs up while its stream to the other seven is still opening never reaches that seven’s agent', async () => {
  const sevens = await linkedSevens();
  const warm = await within(
    sevens.leaders.open(JOIN, { kind: 'agent', op: 'abort' }),
    'an abort through the link to the other seven'
  );
  assert.deepEqual(warm.stream.info, { aborted: false });
  sevens.peer.holding = true;
  const leaders = watched(sevens.leaders);
  const facade = linkFacade({ check: async () => null, scrub: async (text) => text, leaders });
  const { conn } = caller(facade);
  conn.send(prompt({ kind: 'agent', op: 'prompt', text: 'Say hello' }));
  const release = await within(sevens.peer.held.promise, 'a stream channel to the other seven');
  conn.close();
  release();
  assert.deepEqual(await within(Promise.all(leaders.tried), 'the stream opening'), [CALLER_GONE]);
  assert.deepEqual(sevens.owner.asked, []);
  await sevens.close();
});
