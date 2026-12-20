import { createExitRouter } from '../../src/seed/exits.js';
import { CONTROL, record } from '../../src/seed/facade.js';
import { createLeaders } from '../../src/seed/leaders.js';
import { createLinks } from '../../src/seed/link.js';
import { createRemote } from '../../src/seed/remote.js';
import { TRAY_HUB_KEY } from '../../src/seed/tray.js';
import { FakePeer } from './fake-peer.mjs';

const HUB = 'https://hub.test';
export const JOIN = `${HUB}/join/j1`;
const cone = { users: 'enforce', uid: 1000, groups: [27] };
const decoder = new TextDecoder();

export async function within(promise, what, ms = 5000) {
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

function leader(hold) {
  const asked = [];
  const heard = Promise.withResolvers();
  const peer = new FakePeer();
  const remote = createRemote({
    control: async () => ({
      prompt: async ({ text }) => {
        asked.push(text);
        heard.resolve(text);
        await hold;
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
  return { asked, heard: heard.promise, peer, links };
}

export async function linkedSevens({ hold } = {}) {
  const owner = leader(hold);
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
    async up() {
      const warm = await within(
        leaders.open(JOIN, { kind: 'agent', op: 'abort' }),
        'an abort through the link to the other seven'
      );
      peer.holding = true;
      return warm.stream.info;
    },
    async close() {
      const [row] = leaders.status();
      if (row) await leaders.disconnect(row.id).catch(() => undefined);
      owner.links.drop('follower', 'done');
    },
  };
}

export function caller(facade) {
  const conn = facade(cone);
  const told = [];
  const answered = Promise.withResolvers();
  const closed = Promise.withResolvers();
  conn.onmessage = (bytes) => {
    told.push(bytes);
    if (bytes[0] === CONTROL) answered.resolve(JSON.parse(decoder.decode(bytes.subarray(5))));
  };
  conn.onclose = () => closed.resolve(true);
  return { conn, told, answered: answered.promise, closed: closed.promise };
}

export const prompt = (open) => record(CONTROL, JSON.stringify({ v: 1, join: JOIN, open }));

export function watched(leaders) {
  const opened = [];
  const tried = [];
  const resets = [];
  return {
    opened,
    tried,
    resets,
    open(join, meta, options) {
      opened.push(meta);
      const opening = leaders.open(join, meta, options).then((linked) => {
        const reset = linked.stream.reset.bind(linked.stream);
        linked.stream.reset = (code) => {
          resets.push(code);
          reset(code);
        };
        return linked;
      });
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

export function clock() {
  let at = 1_000_000;
  let serial = 0;
  const pending = new Map();
  return {
    pending,
    now: () => at,
    setTimeout(run, ms) {
      pending.set(++serial, { run, ms });
      return serial;
    },
    clearTimeout(key) {
      pending.delete(key);
    },
    pass(ms) {
      at += ms;
      for (const [key, { run }] of [...pending]) {
        pending.delete(key);
        run();
      }
    },
  };
}
