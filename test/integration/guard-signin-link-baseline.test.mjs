import assert from 'node:assert/strict';
import test from 'node:test';
import { signIn } from '../../src/seed/adobe.js';
import { browserHook, browserHosts } from '../../src/seed/cdp.js';
import { guardProtected } from '../../src/seed/guard.js';
import {
  askHold,
  FLIGHT_KEY,
  flying,
  inFlight,
  isHeld,
  landed,
  sweep,
  watchOpened,
  watchSignIns,
} from '../../src/seed/held.js';
import { eventually } from './bios.mjs';

const SEVEN = 'https://seven.invalid';
const MARK = 'BASELINE-IDP-BODY';
const IDP = 'https://ims-na1.adobelogin.com/login';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const origin = (url) => (URL.canParse(url) ? new URL(url).origin : '://');

function bus() {
  const channels = new Set();
  const posted = [];
  const listen = (name) => {
    const channel = {
      name,
      onmessage: null,
      postMessage(data) {
        posted.push(data);
        for (const other of channels)
          if (other !== channel && other.name === name)
            queueMicrotask(() => other.onmessage?.({ data: structuredClone(data) }));
      },
      close() {
        channels.delete(channel);
      },
    };
    channels.add(channel);
    return channel;
  };
  return { listen, posted };
}

function browser(infos, { redacted }) {
  const owners = new Map();
  const later = [];
  let sessions = 0;
  let listings = 0;
  const listingReplies = [];
  const own = (sessionId) => owners.get(sessionId) ?? sessionId?.split('~')[0];
  const shown = (info) =>
    redacted && info.url.startsWith('about:blank') ? { ...info, url: 'about:blank' } : info;
  const answer = (command) => {
    const owner = own(command.sessionId);
    switch (command.method) {
      case 'Target.getTargetInfo': {
        const targetId = command.params?.targetId ?? owner;
        if (!infos[targetId]) return { error: { code: -32602, message: 'No target' } };
        return { result: { targetInfo: { targetId, attached: false, ...shown(infos[targetId]) } } };
      }
      case 'Target.getTargets': {
        listings += 1;
        for (const step of later.filter((one) => one.at <= listings)) {
          later.splice(later.indexOf(step), 1);
          step.run();
        }
        return {
          result: {
            targetInfos: Object.entries(infos).map(([targetId, info]) => ({
              targetId,
              attached: false,
              ...shown(info),
            })),
          },
        };
      }
      case 'Target.attachToTarget': {
        sessions += 1;
        const sessionId = `${command.params.targetId}~${sessions}`;
        owners.set(sessionId, command.params.targetId);
        return { result: { sessionId } };
      }
      case 'Page.getFrameTree': {
        const url = infos[owner]?.url;
        return {
          result: {
            frameTree: {
              frame: { id: `frame-${owner}`, loaderId: 'l', url, securityOrigin: origin(url) },
            },
          },
        };
      }
      case 'Page.getNavigationHistory':
        return { result: { currentIndex: 0, entries: [{ id: 0, url: infos[owner]?.url }] } };
      case 'DOM.getDocument':
        return { result: { root: { nodeId: 1, nodeName: '#document', children: [] } } };
      case 'Runtime.evaluate':
        return { result: { result: { type: 'string', value: `${infos[owner]?.title} ${MARK}` } } };
      case 'Browser.getVersion':
        return { result: { product: 'Chrome/157', protocolVersion: '1.3' } };
      default:
        return { result: {} };
    }
  };
  const open = () => {
    const connection = {
      onmessage: null,
      onclose: null,
      close() {},
      send(text) {
        const command = JSON.parse(text);
        const reply = answer(command);
        queueMicrotask(() => {
          if (!connection.onmessage) return;
          connection.onmessage(
            JSON.stringify({
              id: command.id,
              ...(command.sessionId ? { sessionId: command.sessionId } : {}),
              ...reply,
            })
          );
          if (command.method === 'Target.getTargets') listingReplies.push(reply.result.targetInfos);
        });
      },
    };
    return Promise.resolve(connection);
  };
  open.after = (count, run) => later.push({ at: listings + count, run });
  open.listingReplies = () => listingReplies.length;
  open.listedUrl = (id, number = listingReplies.length) =>
    listingReplies[number - 1]?.find((info) => info.targetId === id)?.url;
  return open;
}

function linked(open) {
  return () => ({
    links: new Map([
      [
        'node',
        {
          label: 'seven-browser',
          mode: 'local',
          peer: { version: '1.67.4' },
          exit: { browsers: () => [{ id: 'chrome', seven: true }], cdp: () => open() },
        },
      ],
    ]),
  });
}

async function client(hook) {
  const connection = await hook({ caller: { kind: 'device', id: 'b', name: 'B' } });
  const got = [];
  connection.onmessage = (text) => got.push(JSON.parse(text));
  let id = 0;
  const send = async (method, params = {}, sessionId) => {
    id += 1;
    const mine = id;
    connection.send(
      JSON.stringify({ id: mine, method, params, ...(sessionId ? { sessionId } : {}) })
    );
    for (let n = 0; n < 1600 && !got.some((message) => message.id === mine); n++) await pause(5);
    const found = got.find((message) => message.id === mine);
    assert.ok(found, `${method} got an answer through the guard`);
    return found;
  };
  return { send, got, close: () => connection.close() };
}

async function reach(agent, targetId) {
  const listed = (await agent.send('Target.getTargets')).result?.targetInfos ?? [];
  const attached = await agent.send('Target.attachToTarget', { targetId, flatten: true });
  const seen = {
    listed: listed.some((info) => info.targetId === targetId),
    info: (await agent.send('Target.getTargetInfo', { targetId })).error?.message ?? 'answered',
    attach: attached.error?.message ?? 'attached',
  };
  const sessionId = attached.result?.sessionId;
  if (sessionId) {
    const read = await agent.send(
      'Runtime.evaluate',
      { expression: 'document.title', returnByValue: true },
      sessionId
    );
    seen.read = read.error?.message ?? read.result?.result?.value;
  }
  seen.reached = JSON.stringify(agent.got).includes(MARK);
  return seen;
}

function blank(id, opener = 'seven') {
  return { type: 'page', url: 'about:blank', title: 'about:blank', openerId: opener };
}

function opener(infos, open, { id, after = 0, idps, front = false }) {
  return (url) => {
    const appear = () => {
      const rest = Object.entries(infos).filter(([key]) => key !== 'seven');
      if (front) for (const [key] of rest) delete infos[key];
      infos[id] = { ...blank(id), url };
      if (front) Object.assign(infos, Object.fromEntries(rest));
    };
    if (after) open.after(after, appear);
    else appear();
    return {
      location: {
        set href(_) {
          idps.push({ id, held: isHeld(id, undefined), listed: Boolean(infos[id]) });
          infos[id] = {
            type: 'page',
            url: IDP,
            title: `${MARK}-idp`,
            openerId: 'seven',
            canAccessOpener: false,
          };
        },
      },
      close() {},
    };
  };
}

const BASELINED = ['link', 'extension'];
const as = (route) => (id) => (route === 'link' ? id : `${id}-${route}`);

function sevenOn(route) {
  return { type: 'page', url: route === 'extension' ? SEVEN : `${SEVEN}/os/`, title: 'seven' };
}

function hostsFor(route, open) {
  return route === 'link'
    ? () => browserHosts(undefined, undefined, linked(open))
    : () => ({ [route]: open });
}

function owner({ route, open, listen }) {
  return watchSignIns({ hosts: hostsFor(route, open), own: SEVEN, storage: undefined, listen });
}

function guardFor(route, open) {
  if (route === 'link') return browserHook((connection) => connection, linked(open), [SEVEN]);
  const kind = route === 'extension' ? { kind: 'extension' } : undefined;
  return async () => guardProtected(await open(), [SEVEN], new Map(), kind, async () => []);
}

function start({ open: popup, listen, controller }) {
  const login = signIn({
    open: popup,
    listen,
    force: true,
    origin: SEVEN,
    holdWait: 3000,
    timeout: 60000,
  });
  return login
    .grant('adobe', async () => ({ clientId: 'baseline-client', scopes: 'openid' }), {
      signal: controller.signal,
    })
    .then(
      () => 'signed in',
      (error) => error.message
    );
}

async function navigated(idps, count = 1) {
  for (let n = 0; n < 1200 && idps.length < count; n++) await pause(5);
  return idps;
}

async function unreachable(route, open, ids) {
  const agent = await client(guardFor(route, open));
  try {
    for (const id of ids) {
      const seen = await reach(agent, id);
      assert.equal(seen.listed, false, `${id} is listed: ${JSON.stringify(seen)}`);
      assert.match(seen.attach, /^slicc: refused:/, `${id}: ${JSON.stringify(seen)}`);
      assert.equal(seen.reached, false, `${id} was read: ${JSON.stringify(seen)}`);
    }
  } finally {
    agent.close();
  }
}

const SCENES = {
  'a leftover seven about:blank, and the sign-in popup listed only later': {
    leftovers: ['L1'],
    popups: [{ id: 'R1', after: 2 }],
  },
  'two leftover seven about:blanks': {
    leftovers: ['L2a', 'L2b'],
    popups: [{ id: 'R2', after: 2 }],
  },
  'the sign-in popup listed before a leftover': {
    leftovers: ['L3'],
    popups: [{ id: 'R3', after: 0 }],
    first: true,
  },
  'a leftover that closes during the ask': {
    leftovers: ['L4'],
    popups: [{ id: 'R4', after: 3 }],
    closes: { id: 'L4', after: 2 },
  },
};

for (const route of BASELINED)
  for (const [name, scene] of Object.entries(SCENES))
    test(`on the ${route} route, with ${name}, the sign-in answers held only once its own popup is held, before the IdP, and the leftover isn't taken`, {
      timeout: 30000,
    }, async () => {
      const at = as(route);
      const leftovers = scene.leftovers.map(at);
      const infos = { seven: sevenOn(route) };
      for (const id of leftovers) infos[id] = blank(id);
      infos.ordinary = { type: 'page', url: 'https://ordinary.invalid/page', title: 'Ordinary' };
      const open = browser(infos, { redacted: true });
      if (scene.closes)
        open.after(scene.closes.after, () => {
          delete infos[at(scene.closes.id)];
        });
      const { listen } = bus();
      const stop = owner({ route, open, listen });
      const controller = new AbortController();
      const idps = [];
      try {
        const [popup] = scene.popups;
        const id = at(popup.id);
        const real = opener(infos, open, { ...popup, id, idps, front: scene.first });
        const ended = start({ open: real, listen, controller });
        const [first] = await navigated(idps);
        assert.ok(
          first,
          `the sign-in never went to the IdP: ${await Promise.race([ended, pause(1)])}`
        );
        assert.deepEqual(first, { id, held: true, listed: true });
        for (const leftover of leftovers)
          assert.equal(
            isHeld(leftover, undefined),
            false,
            `the sign-in's hold took the leftover ${leftover}`
          );
        await unreachable(route, open, [id]);
      } finally {
        controller.abort();
        stop();
      }
    });

const UNHELD =
  "Seven couldn't keep the sign-in window out of reach of browser automation, so it didn't open the sign-in. Try again.";

const CROWDED = {
  'another page’s blank listed before the sign-in popup': {
    popup: { id: 'C1', after: 2 },
    others: [{ id: 'X1', after: 1 }],
  },
  'another page’s blank listed after the sign-in popup': {
    popup: { id: 'C2', after: 1 },
    others: [{ id: 'X2', after: 2 }],
  },
  'two other pages’ blanks at the same moment': {
    popup: { id: 'C3', after: 1 },
    others: [
      { id: 'X3a', after: 1 },
      { id: 'X3b', after: 1 },
    ],
  },
};

for (const route of BASELINED)
  for (const [name, scene] of Object.entries(CROWDED))
    test(`on the ${route} route, with ${name}, the sign-in can’t tell its popup apart, holds every new blank and stops before the IdP`, {
      timeout: 30000,
    }, async () => {
      const at = as(route);
      const id = at(scene.popup.id);
      const others = scene.others.map((other) => ({ ...other, id: at(other.id) }));
      const leftover = `L-${id}`;
      const infos = { seven: sevenOn(route), [leftover]: blank(leftover) };
      const open = browser(infos, { redacted: true });
      const { listen } = bus();
      const stop = owner({ route, open, listen });
      const controller = new AbortController();
      const idps = [];
      try {
        const real = opener(infos, open, { ...scene.popup, id, idps });
        let ended;
        void start({
          open: (url) => {
            for (const other of others)
              open.after(other.after, () => {
                infos[other.id] = blank(other.id);
              });
            return real(url);
          },
          listen,
          controller,
        }).then((answer) => {
          ended = answer;
        });
        for (let n = 0; n < 2000 && ended === undefined && !idps.length; n++) await pause(5);
        assert.deepEqual(idps, [], 'the sign-in went to the IdP');
        assert.equal(ended, UNHELD);
        for (const held of [id, ...others.map((other) => other.id)])
          assert.equal(isHeld(held, undefined), true, `${held} is not held`);
        assert.equal(isHeld(leftover, undefined), false);
        await unreachable(route, open, [id]);
      } finally {
        controller.abort();
        stop();
      }
    });

test('on the link route, a sign-in popup listed only in the confirmation listing is held before the IdP', {
  timeout: 30000,
}, async () => {
  const infos = {
    seven: { type: 'page', url: `${SEVEN}/os/`, title: 'seven' },
    L7: blank('L7'),
  };
  const open = browser(infos, { redacted: true });
  const { listen } = bus();
  const stop = owner({ route: 'link', open, listen });
  const controller = new AbortController();
  const idps = [];
  try {
    start({ open: opener(infos, open, { id: 'C4', after: 3, idps }), listen, controller });
    const [first] = await navigated(idps);
    assert.deepEqual(first, { id: 'C4', held: true, listed: true });
    assert.equal(isHeld('L7', undefined), false);
    await unreachable('link', open, ['C4']);
  } finally {
    controller.abort();
    stop();
  }
});

test('on the link route, two overlapping sign-ins each answer held only once their own popup is held', {
  timeout: 30000,
}, async () => {
  const infos = { seven: { type: 'page', url: `${SEVEN}/os/`, title: 'seven' } };
  const open = browser(infos, { redacted: true });
  const { listen } = bus();
  const stop = owner({ route: 'link', open, listen });
  const controller = new AbortController();
  const idps = [];
  try {
    const one = start({
      open: opener(infos, open, { id: 'O1', after: 2, idps }),
      listen,
      controller,
    });
    const two = start({
      open: opener(infos, open, { id: 'O2', after: 4, idps }),
      listen,
      controller,
    });
    const both = await navigated(idps, 2);
    assert.equal(
      both.length,
      2,
      `both sign-ins went to the IdP: ${JSON.stringify(both)} ${await Promise.race([
        Promise.all([one, two]),
        pause(1),
      ])}`
    );
    assert.deepEqual(
      both.toSorted((a, b) => a.id.localeCompare(b.id)),
      [
        { id: 'O1', held: true, listed: true },
        { id: 'O2', held: true, listed: true },
      ]
    );
    await unreachable('link', open, ['O1', 'O2']);
  } finally {
    controller.abort();
    stop();
  }
});

for (const route of BASELINED)
  test(`on the ${route} route, a sign-in whose popup never shows up is refused before the IdP, and the leftover is not taken`, {
    timeout: 30000,
  }, async () => {
    const leftover = as(route)('L5');
    const infos = { seven: sevenOn(route), [leftover]: blank(leftover) };
    const open = browser(infos, { redacted: true });
    const { listen } = bus();
    const stop = owner({ route, open, listen });
    const controller = new AbortController();
    const idps = [];
    try {
      let ended;
      void start({
        open: () => ({
          location: {
            set href(_) {
              idps.push('navigated');
            },
          },
          close() {},
        }),
        listen,
        controller,
      }).then((answer) => {
        ended = answer;
      });
      for (let n = 0; n < 2000 && ended === undefined && !idps.length; n++) await pause(5);
      assert.deepEqual(idps, []);
      assert.equal(ended, UNHELD);
      assert.equal(isHeld(leftover, undefined), false);
    } finally {
      controller.abort();
      stop();
    }
  });

for (const route of BASELINED)
  test(`on the ${route} route, a host that joins after the baseline stops the sign-in before the IdP`, {
    timeout: 30000,
  }, async () => {
    const id = as(route)('J1');
    const infos = { seven: sevenOn(route) };
    const open = browser(infos, { redacted: true });
    const { listen } = bus();
    let joined = false;
    const stop = watchSignIns({
      hosts: () => (joined ? hostsFor(route, open)() : {}),
      own: SEVEN,
      storage: undefined,
      listen,
    });
    const controller = new AbortController();
    const idps = [];
    try {
      const real = opener(infos, open, { id, idps });
      let ended;
      void start({
        open: (url) => {
          joined = true;
          return real(url);
        },
        listen,
        controller,
      }).then((answer) => {
        ended = answer;
      });
      for (let n = 0; n < 2000 && ended === undefined && !idps.length; n++) await pause(5);
      assert.deepEqual(idps, [], 'the sign-in went to the IdP');
      assert.equal(ended, UNHELD);
      assert.equal(joined, true, 'the sign-in never opened its popup');
    } finally {
      controller.abort();
      stop();
    }
  });

for (const route of ['devtools', 'extension'])
  test(`on the ${route} route, a host that lists the marker is held by it alone: the sign-in waits for its popup past a seven about:blank listed first, an ask without a baseline holds only the marked popup, and a leftover is left alone`, {
    timeout: 30000,
  }, async () => {
    const id = `M-${route}`;
    const leftover = `L-${route}`;
    const stray = `S-${route}`;
    const agent = `A-${route}`;
    const infos = {
      seven: { type: 'page', url: `${SEVEN}/os/`, title: 'seven' },
      [leftover]: blank(leftover),
    };
    const open = browser(infos, { redacted: false });
    const { listen } = bus();
    const stop = owner({ route, open, listen });
    const controller = new AbortController();
    const idps = [];
    const popup = opener(infos, open, { id, after: 2, idps });
    try {
      start({
        open: (url) => {
          open.after(1, () => {
            infos[stray] = blank(stray);
          });
          return popup(url);
        },
        listen,
        controller,
      });
      const [first] = await navigated(idps);
      assert.deepEqual(first, { id, held: true, listed: true });
      assert.equal(isHeld(leftover, undefined), false);
      infos[agent] = { ...blank(agent), url: `about:blank#slicc-sign-in-${agent}` };
      assert.equal(await askHold(agent, { listen }), 'held');
      assert.equal(isHeld(agent, undefined), true);
      assert.equal(isHeld(leftover, undefined), false);
      assert.equal(inFlight(Date.now, undefined, true), false);
      await unreachable(route, open, [id, agent]);
    } finally {
      controller.abort();
      stop();
    }
  });

const LATER = [
  'https://auth.services.adobe.com/en_US/index.html#/',
  'https://auth.services.adobe.com/en_US/index.html#/mfa',
  'https://auth.services.adobe.com/en_US/index.html#/consent',
];
const FORMS = {
  'its authorize URL': (url) => url,
  'only seven’s client id': (url) => {
    const next = new URL(url);
    next.searchParams.delete('redirect_uri');
    return next.href;
  },
  'only seven’s callback': (url) => {
    const next = new URL(url);
    next.searchParams.delete('client_id');
    return next.href;
  },
  'seven’s callback cut down to its origin': (url) => {
    const next = new URL(url);
    return `${next.origin}${next.pathname}?response_type=token&redirect_uri=https://www.sliccy.ai`;
  },
};

function idpPage(url) {
  return { type: 'page', url, title: `${MARK}-idp`, openerId: 'seven', canAccessOpener: false };
}

function twoListingReplies(open) {
  const from = open.listingReplies();
  const expected = from + 2;
  return eventually(() => {
    const last = open.listingReplies();
    assert.ok(
      last >= expected,
      `fixture Target.getTargets replies: started at ${from}, expected at least ${expected}, last observed ${last}`
    );
  });
}

test('the fixture wait reports a missing second listing reply', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let replies = 7;
  const waiting = twoListingReplies({ listingReplies: () => replies });
  replies += 1;
  t.mock.timers.tick(6000);
  await assert.rejects(
    waiting,
    /fixture Target.getTargets replies: started at 7, expected at least 9, last observed 8/
  );
});

async function lagging({
  id,
  other,
  form,
  watch,
  before,
  flicker = false,
  late = 0,
  after,
  route = 'link',
}) {
  const infos = { seven: sevenOn(route) };
  const open = browser(infos, { redacted: true });
  const hosts = hostsFor(route, open);
  const { listen } = bus();
  const watcher = watch
    ? watchOpened({ hosts, own: SEVEN, storage: undefined, every: 50 })
    : undefined;
  const stop = watchSignIns({
    hosts,
    own: SEVEN,
    storage: undefined,
    listen,
    asked: () => watcher?.poke(),
  });
  const controller = new AbortController();
  const idps = [];
  try {
    start({
      open: () => {
        infos[other] = blank(other);
        if (flicker) {
          open.after(2, () => {
            delete infos[other];
          });
          open.after(3, () => {
            infos[other] = blank(other);
          });
        }
        return {
          location: {
            set href(url) {
              idps.push({ id, held: isHeld(id, undefined), listed: Boolean(infos[id]) });
              const land = () => {
                infos[id] = idpPage(form(url));
              };
              if (late) open.after(late, land);
              else land();
            },
          },
          close() {},
        };
      },
      listen,
      controller,
    });
    const [first] = await navigated(idps);
    assert.deepEqual(first, { id, held: false, listed: false }, 'the read’s [X],[X] shape');
    await before({ open, hosts, route });
    for (const url of LATER) {
      infos[id] = idpPage(url);
      await unreachable(route, open, [id]);
    }
    await after?.({ open, infos });
    assert.equal(isHeld(id, undefined), true, `${id} is not held`);
    assert.equal(isHeld(other, undefined), true, `${other} was released`);
  } finally {
    controller.abort();
    stop();
    watcher?.stop();
  }
}

for (const [index, [form, shape]] of Object.entries(FORMS).entries()) {
  test(`on the link route, a sign-in popup the owner never listed before it navigates is held by the watcher on ${form}, and its login, MFA and consent pages stay hidden`, {
    timeout: 30000,
  }, async () => {
    await lagging({
      id: `AW${index}`,
      other: `XW${index}`,
      form: shape,
      watch: true,
      before: ({ open }) => twoListingReplies(open),
    });
  });

  test(`on the link route, a sign-in popup first seen by a client’s own guard on ${form} is held there, and its later pages stay hidden`, {
    timeout: 30000,
  }, async () => {
    const id = `AG${index}`;
    await lagging({
      id,
      other: `XG${index}`,
      form: shape,
      watch: false,
      before: async ({ open }) => {
        const agent = await client(guardFor('link', open));
        try {
          const listed = (await agent.send('Target.getTargets')).result?.targetInfos ?? [];
          assert.equal(
            listed.some((info) => info.targetId === id),
            false
          );
        } finally {
          agent.close();
        }
      },
    });
  });
}

test('on the link route, the sweep before a client’s connection holds a sign-in popup it finds on its authorize URL', {
  timeout: 30000,
}, async () => {
  await lagging({
    id: 'AS',
    other: 'XS',
    form: FORMS['seven’s callback cut down to its origin'],
    watch: false,
    before: ({ hosts }) => sweep({ hosts, own: SEVEN, storage: undefined }),
  });
});

test('on the link route, a foreign blank listed alone, gone for one listing, then alone for two more still leaves the sign-in popup held and its later pages hidden', {
  timeout: 30000,
}, async () => {
  await lagging({
    id: 'AF',
    other: 'XF',
    form: FORMS['its authorize URL'],
    watch: false,
    flicker: true,
    before: async ({ open }) => {
      const agent = await client(guardFor('link', open));
      try {
        const listed = (await agent.send('Target.getTargets')).result?.targetInfos ?? [];
        assert.equal(
          listed.some((info) => info.targetId === 'AF'),
          false
        );
      } finally {
        agent.close();
      }
    },
  });
});

const ORDINARY_TABS = {
  'a tab with no opener': { opener: undefined, kept: false },
  'a tab an ordinary page opened': { opener: 'home', kept: false },
  'a cross-origin tab seven opened, outside a sign-in': { opener: 'seven', kept: false },
  'a cross-origin tab seven opened, while a sign-in is in flight': {
    opener: 'seven',
    kept: true,
    flight: true,
  },
};

for (const [index, [name, { opener: by, kept, flight }]] of Object.entries(ORDINARY_TABS).entries())
  test(`on the link route, ${name}, that goes to a URL naming seven’s client id is hidden only while there unless a sign-in in flight holds it`, {
    timeout: 30000,
  }, async () => {
    if (flight) flying(Date.now, undefined, `tab-${index}`, true);
    const id = `T${index}`;
    const infos = {
      seven: { type: 'page', url: `${SEVEN}/os/`, title: 'seven' },
      home: { type: 'page', url: 'https://ordinary.invalid/home', title: 'Home' },
      [id]: {
        type: 'page',
        url: 'https://ordinary.invalid/page',
        title: 'Ordinary',
        ...(by ? { openerId: by, canAccessOpener: false } : {}),
      },
    };
    const open = browser(infos, { redacted: true });
    const hosts = () => browserHosts(undefined, undefined, linked(open));
    const watcher = watchOpened({ hosts, own: SEVEN, storage: undefined, every: 50 });
    watcher.poke();
    try {
      await twoListingReplies(open);
      infos[id] = {
        ...infos[id],
        url: 'https://ordinary.invalid/search?client_id=experience-catalyst-prod',
      };
      await twoListingReplies(open);
      await unreachable('link', open, [id]);
      infos[id] = { ...infos[id], url: 'https://ordinary.invalid/next' };
      await twoListingReplies(open);
      if (kept) {
        await unreachable('link', open, [id]);
        assert.equal(isHeld(id, undefined), true);
        return;
      }
      const agent = await client(guardFor('link', open));
      try {
        const seen = await reach(agent, id);
        assert.equal(seen.listed, true, JSON.stringify(seen));
        assert.equal(seen.attach, 'attached', JSON.stringify(seen));
      } finally {
        agent.close();
      }
      assert.equal(isHeld(id, undefined), false);
    } finally {
      landed(`tab-${index}`);
      watcher.stop();
    }
  });

const LANDING =
  'https://ims-na1.adobelogin.com/landing?child=1#access_token=BASELINE-IDP-BODY-token';
const landing = () => LANDING;
const quiet = async ({ open }) => {
  await twoListingReplies(open);
  await twoListingReplies(open);
};

async function clientListing({ open, route }) {
  const agent = await client(guardFor(route, open));
  try {
    return (await agent.send('Target.getTargets')).result?.targetInfos;
  } finally {
    agent.close();
  }
}

const REDIRECTED = {
  'the watcher': { watch: true, observe: quiet },
  'a client’s own guard': {
    watch: false,
    observe: clientListing,
    check: (id, listed) => {
      assert.ok(Array.isArray(listed), `expected a guarded listing for ${id}`);
      assert.equal(
        listed.some((info) => info.targetId === id),
        false
      );
    },
  },
  'the sweep before a client’s connection': {
    watch: false,
    observe: ({ hosts }) => sweep({ hosts, own: SEVEN, storage: undefined }),
  },
};

for (const route of BASELINED)
  for (const [index, [who, how]] of Object.entries(REDIRECTED).entries()) {
    const at = as(route);
    test(`on the ${route} route, a sign-in popup whose authorize URL redirected to a landing page before any listing is held by ${who} while the sign-in is in flight, with no client id or callback in any URL`, {
      timeout: 30000,
    }, async () => {
      const id = at(`RL${index}`);
      await lagging({
        id,
        other: at(`XL${index}`),
        form: landing,
        watch: how.watch,
        before: async (seen) => {
          const result = await how.observe(seen);
          how.check?.(id, result);
        },
        route,
      });
    });

    const ordering = how.watch ? 'third watcher listing' : 'first one-shot listing';
    test(`on the ${route} route, a sign-in popup first listed only on its login page is held by ${who} while the sign-in is in flight (${ordering} after navigation)`, {
      timeout: 30000,
    }, async () => {
      const id = at(`RN${index}`);
      await lagging({
        id,
        other: at(`XN${index}`),
        form: () => LATER[0],
        late: how.watch ? 3 : 1,
        watch: how.watch,
        before: async (seen) => {
          if (how.watch) {
            await quiet(seen);
            return how.observe(seen);
          }
          const { open } = seen;
          assert.equal(open.listedUrl(id), undefined, `${id} was already listed before ${who}`);
          const from = open.listingReplies();
          const result = await how.observe(seen);
          assert.equal(
            open.listedUrl(id, from + 1),
            LATER[0],
            `${who} returned after ${open.listingReplies() - from} new listing replies; expected ${id} on the first`
          );
          how.check?.(id, result);
        },
        route,
      });
    });
  }

test('on the link route, the fake IMS flow of the sign-in rows (authorize, then landing, then its child and grandchild) stays out of reach', {
  timeout: 30000,
}, async () => {
  await lagging({
    id: 'RI',
    other: 'XI',
    form: landing,
    watch: true,
    before: quiet,
    after: async ({ open, infos }) => {
      infos.RIc = {
        type: 'page',
        url: 'https://ims-na1.adobelogin.com/idp-child?grand=1#access_token=BASELINE-IDP-BODY-child',
        title: `${MARK}-child`,
        openerId: 'RI',
        canAccessOpener: true,
      };
      infos.RIg = {
        type: 'page',
        url: 'https://ims-na1.adobelogin.com/idp-grandchild#access_token=BASELINE-IDP-BODY-grand',
        title: `${MARK}-grand`,
        openerId: 'RIc',
        canAccessOpener: true,
      };
      await twoListingReplies(open);
      await unreachable('link', open, ['RI', 'RIc', 'RIg']);
    },
  });
});

test('on the link route, two overlapping sign-ins: the first ending does not end the second’s flight, so the second popup, first seen on its login page, is held', {
  timeout: 30000,
}, async () => {
  const infos = { seven: { type: 'page', url: `${SEVEN}/os/`, title: 'seven' } };
  const open = browser(infos, { redacted: true });
  const hosts = () => browserHosts(undefined, undefined, linked(open));
  const { listen } = bus();
  const stop = watchSignIns({ hosts, own: SEVEN, storage: undefined, listen });
  const first = new AbortController();
  const second = new AbortController();
  const idps = [];
  const popup = (id, other) => () => {
    infos[other] = blank(other);
    return {
      location: {
        set href(_) {
          idps.push({ id, held: isHeld(id, undefined), listed: Boolean(infos[id]) });
        },
      },
      close() {},
    };
  };
  try {
    const one = start({ open: popup('V1', 'W1'), listen, controller: first });
    await navigated(idps, 1);
    start({ open: popup('V2', 'W2'), listen, controller: second });
    await navigated(idps, 2);
    assert.deepEqual(idps, [
      { id: 'V1', held: false, listed: false },
      { id: 'V2', held: false, listed: false },
    ]);
    first.abort();
    await one;
    infos.V2 = idpPage(LATER[0]);
    await unreachable('link', open, ['V2']);
    for (const url of LATER.slice(1)) {
      infos.V2 = idpPage(url);
      await unreachable('link', open, ['V2']);
    }
    assert.equal(isHeld('V2', undefined), true);
    assert.equal(isHeld('V1', undefined), false);
  } finally {
    first.abort();
    second.abort();
    stop();
  }
});

function noopener(id) {
  return {
    type: 'page',
    url: `https://ordinary.invalid/noopener-${id}`,
    title: `plain ${id}`,
    openerId: 'seven',
    canAccessOpener: false,
  };
}

const MARKED = {
  extension: 'which puts it in no baseline flight',
  devtools: 'and a flight active on a linked host',
};

for (const [route, flight] of Object.entries(MARKED))
  test(`on the ${route} route, with a sign-in held by its marker, ${flight}, a tab seven opened noopener stays listed and drivable, and the sign-in tab stays held`, {
    timeout: 30000,
  }, async () => {
    const id = `MF-${route}`;
    const free = `NF-${route}`;
    const infos = { seven: { type: 'page', url: `${SEVEN}/os/`, title: 'seven' } };
    const open = browser(infos, { redacted: false });
    const hosts = () => ({ [route]: open });
    const { listen } = bus();
    const watcher = watchOpened({ hosts, own: SEVEN, storage: undefined, every: 50 });
    const stop = watchSignIns({
      hosts,
      own: SEVEN,
      storage: undefined,
      listen,
      asked: () => watcher.poke(),
    });
    const controller = new AbortController();
    const idps = [];
    if (route === 'devtools') flying(Date.now, undefined, `linked-${route}`, true);
    try {
      start({ open: opener(infos, open, { id, after: 2, idps }), listen, controller });
      const [first] = await navigated(idps);
      assert.deepEqual(first, { id, held: true, listed: true });
      infos[free] = noopener(free);
      await twoListingReplies(open);
      await twoListingReplies(open);
      await sweep({ hosts, own: SEVEN, storage: undefined });
      assert.equal(isHeld(free, undefined), false, `the ${route} watcher or sweep held ${free}`);
      const agent = await client(guardFor(route, open));
      try {
        const seen = await reach(agent, free);
        assert.equal(seen.listed, true, JSON.stringify(seen));
        assert.equal(seen.attach, 'attached', JSON.stringify(seen));
      } finally {
        agent.close();
      }
      assert.equal(isHeld(free, undefined), false, `the ${route} guard held ${free}`);
      await unreachable(route, open, [id]);
    } finally {
      landed(`linked-${route}`);
      controller.abort();
      stop();
      watcher.stop();
    }
  });

function store(value) {
  const map = new Map([[FLIGHT_KEY, value]]);
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, next) => map.set(key, String(next)),
    removeItem: (key) => map.delete(key),
  };
}

const FOREIGN = {
  'an unkeyed entry': () => JSON.stringify({ old: Date.now() + 60000 }),
  'a linked host’s flight': () =>
    JSON.stringify({ other: { until: Date.now() + 60000, linked: true } }),
};

for (const [index, [name, value]] of Object.entries(FOREIGN).entries())
  test(`${name} is a flight for a linked or extension host’s watcher and sweep, not for a DevTools host’s`, {
    timeout: 30000,
  }, async () => {
    for (const route of ['extension', 'devtools', 'link:node/chrome']) {
      const free = `NS${index}-${route}`;
      const infos = {
        seven: { type: 'page', url: `${SEVEN}/os/`, title: 'seven' },
        [free]: noopener(free),
      };
      const open = browser(infos, { redacted: false });
      const hosts = () => ({ [route]: open });
      const storage = store(value());
      await sweep({ hosts, own: SEVEN, storage });
      const watcher = watchOpened({ hosts, own: SEVEN, storage, every: 50 });
      watcher.poke();
      try {
        await twoListingReplies(open);
        await twoListingReplies(open);
      } finally {
        watcher.stop();
      }
      assert.equal(
        isHeld(free, storage),
        route !== 'devtools',
        `${name} on the ${route} host: ${free}`
      );
    }
  });

function borrowed() {
  const map = new Map();
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => map.set(key, String(value)),
      removeItem: (key) => map.delete(key),
    },
  });
  return () => {
    if (before) Object.defineProperty(globalThis, 'localStorage', before);
    else delete globalThis.localStorage;
  };
}

const GUARDED = [
  ['devtools', 'a none flight', () => flying(Date.now, undefined, 'none-devtools')],
  [
    'extension',
    'an old plain number',
    () => globalThis.localStorage.setItem(FLIGHT_KEY, String(Date.now() + 60000)),
  ],
  ['extension', 'a baseline flight', () => flying(Date.now, undefined, 'baseline-extension', true)],
];

for (const [index, [route, name, write]] of GUARDED.entries())
  test(`on the ${route} route, with ${name}, a client’s own guard holds a cross-origin page seven opened`, {
    timeout: 30000,
  }, async () => {
    const id = `UG${index}-${route}`;
    const infos = {
      seven: { type: 'page', url: `${SEVEN}/os/`, title: 'seven' },
      [id]: idpPage(LATER[0]),
    };
    const open = browser(infos, { redacted: false });
    const restore = borrowed();
    write();
    try {
      await unreachable(route, open, [id]);
      assert.equal(isHeld(id, undefined), true);
    } finally {
      landed('none-devtools');
      landed('baseline-extension');
      landed('');
      restore();
    }
  });
