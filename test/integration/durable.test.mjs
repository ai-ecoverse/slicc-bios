import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBetas, DEVELOPER } from '../../src/seed/beta.js';
import {
  KNOWN,
  MARKER,
  mayStart,
  OLDER,
  PROFILED,
  profileNumber,
  profileOf,
  profileRefusal,
  profileSchema,
  STARTED,
  STARTED_BY,
  schemaOf,
  UNNUMBERED,
  UNRECORDED,
} from '../../src/seed/durable.js';
import { createUpdates } from '../../src/seed/updates.js';

const missing = (name) => new DOMException(`${name} isn't there`, 'NotFoundError');

function profileRoot(entry) {
  const opened = [];
  const file = {
    getFile: async () => {
      if (entry?.read) throw new DOMException('the marker can’t be read', entry.read);
      return { text: async () => entry.text };
    },
  };
  const dir = {
    getFileHandle: async (name, options) => {
      opened.push(['file', name, options ?? null]);
      if (options?.create) assert.fail('seven created the agent’s marker');
      if (name !== MARKER[1]) throw missing(name);
      if (entry?.folder) throw new DOMException('a folder, not a file', 'TypeMismatchError');
      return file;
    },
  };
  return {
    opened,
    getDirectoryHandle: async (name, options) => {
      opened.push(['dir', name, options ?? null]);
      if (options?.create) assert.fail('seven created the agent’s folder');
      if (entry === null || name !== MARKER[0]) throw missing(name);
      return dir;
    },
  };
}

const markerOf = (fields) => profileRoot({ text: `${JSON.stringify(fields)}\n` });

function records(initial = {}, { full = false } = {}) {
  const kept = new Map(Object.entries(initial));
  return {
    kept,
    getItem: (key) => (kept.has(key) ? kept.get(key) : null),
    setItem: (key, value) => {
      if (full) throw new DOMException('full', 'QuotaExceededError');
      kept.set(key, String(value));
    },
  };
}

const recordedBy = (schema, agent) =>
  records({ [STARTED]: String(schema), [STARTED_BY]: JSON.stringify({ schema, agent }) });

async function outcome(version, root, storage = records()) {
  try {
    await mayStart(version, { root, storage });
    return 'starts';
  } catch (error) {
    if (error.plain === OLDER && error.older) return 'older';
    if (error.plain === UNRECORDED && error.older) return 'unrecorded';
    if (error.plain === UNNUMBERED && error.older) return 'unnumbered';
    throw error;
  }
}

const TEN = { durableSchema: 3, profile: 1, agent: '10.0.0' };

test('each major has its own schema and profile number: 7 and 8 are schema 2 and 9 and 10 schema 3, every agent through 9 is profile 0 and 10 is profile 1, and a later major has a schema that opens any profile but no profile number seven knows', () => {
  assert.deepEqual([KNOWN, PROFILED], [3, 1]);
  for (const [version, schema, profile] of [
    ['6.19.15', 1, 0],
    ['7.34.0', 2, 0],
    ['8.13.0', 2, 0],
    ['9.0.0', 3, 0],
    ['9.99.0', 3, 0],
    ['10.0.0', 3, 1],
    ['10.4.2', 3, 1],
    ['11.0.0', Number.POSITIVE_INFINITY, null],
    ['latest', 1, 0],
    [undefined, 1, 0],
  ])
    assert.deepEqual([schemaOf(version), profileOf(version)], [schema, profile], String(version));
  assert.deepEqual(
    [0, 1, 2].map((needed) => profileRefusal('11.0.0', needed)),
    [null, UNNUMBERED, UNNUMBERED]
  );
  assert.deepEqual(
    [0, 1, 2].map((needed) => profileRefusal('10.0.0', needed)),
    [null, null, OLDER]
  );
});

test('on the marker 10.0.0 writes, schema 3 with profile 1, a 9.x agent is refused though both are schema 3, 10.x starts, a later major is refused for want of a profile number, and seven neither writes the marker nor changes its own record for a refusal', async () => {
  const storage = recordedBy(3, '10.0.0');
  const before = new Map(storage.kept);
  const root = markerOf(TEN);
  assert.equal(await profileSchema(root, storage), schemaOf('9.0.0'));
  assert.equal(await profileNumber(root), 1);
  assert.equal(await outcome('9.0.0', root, storage), 'older');
  assert.equal(await outcome('9.99.0', root, storage), 'older');
  assert.equal(await outcome('11.0.0', root, storage), 'unnumbered');
  assert.deepEqual(storage.kept, before);
  for (const version of ['10.0.0', '10.4.2'])
    assert.equal(await outcome(version, root, storage), 'starts', version);
  assert.ok(
    root.opened.every(([, , options]) => options === null),
    JSON.stringify(root.opened)
  );
});

test('a valid schema 3 marker without the field, as 9.0.0 writes it, counts as profile 0, so 9.x, 10 and a later major start on it, and so does an explicit profile 0', async () => {
  for (const version of ['9.0.0', '10.0.0', '11.0.0'])
    assert.equal(
      await outcome(version, markerOf({ durableSchema: 3, agent: '9.0.0' })),
      'starts',
      version
    );
  assert.equal(
    await outcome('9.0.0', markerOf({ durableSchema: 3, profile: 0, agent: '9.0.0' })),
    'starts'
  );
});

test('from the shipped 8.x straight to 10, with no 9 between: 10 starts on 8.13.0’s marker and seven records 3 for it, and on 10’s marker 8.13.0 is refused by both checks and 9.0.0 by the profile number alone', async () => {
  const storage = recordedBy(2, '8.13.0');
  assert.equal(
    await outcome('10.0.0', markerOf({ durableSchema: 2, agent: '8.13.0' }), storage),
    'starts'
  );
  assert.deepEqual(Object.fromEntries(storage.kept), {
    [STARTED]: '3',
    [STARTED_BY]: JSON.stringify({ schema: 3, agent: '10.0.0' }),
  });
  const ten = markerOf(TEN);
  assert.equal(await outcome('8.13.0', ten, storage), 'older');
  assert.equal(await outcome('9.0.0', ten, storage), 'older');
});

test('the profile number is a check of its own: on a schema 2 marker that carries profile 1, 8.x and 7.x are refused and 10 starts', async () => {
  const root = markerOf({ durableSchema: 2, profile: 1, agent: '10.0.0' });
  assert.equal(await outcome('8.13.0', root), 'older');
  assert.equal(await outcome('7.34.0', root), 'older');
  assert.equal(await outcome('10.0.0', root), 'starts');
});

test('only a valid marker without the field counts as profile 0: for a field that isn’t a non-negative integer, a marker seven can’t parse, read or open as a file, or one without a valid schema, the check uses profile 1, the highest seven knows, which reads nothing from the file: 9.x and a later major are refused, and 10 starts', async () => {
  const cases = [
    ...[null, '1', 1.5, -1, true, {}, []].map((profile) => [
      `profile ${JSON.stringify(profile)}`,
      () => markerOf({ durableSchema: 3, profile, agent: '10.0.0' }),
    ]),
    ...['not json', '', 'null', '[]', '{}', '{"profile":0}', '{"durableSchema":"3"}'].map(
      (text) => [`text ${JSON.stringify(text)}`, () => profileRoot({ text })]
    ),
    ['a marker that can’t be read', () => profileRoot({ read: 'NotReadableError' })],
    ['a marker that is a folder', () => profileRoot({ folder: true })],
  ];
  for (const [what, root] of cases) {
    assert.equal(await outcome('9.0.0', root()), 'older', what);
    assert.equal(await outcome('11.0.0', root()), 'unnumbered', what);
    assert.equal(await outcome('10.0.0', root()), 'starts', what);
  }
});

test('a profile number above what seven knows refuses 10 as older and a later major for want of a number of its own, and a newer schema without the field still lets a later major start, as before', async () => {
  for (const fields of [
    { durableSchema: 3, profile: 2, agent: '11.0.0' },
    { durableSchema: 4, profile: 1, agent: '11.0.0' },
    { profile: 2 },
  ]) {
    assert.equal(await outcome('10.0.0', markerOf(fields)), 'older', JSON.stringify(fields));
    assert.equal(await outcome('11.0.0', markerOf(fields)), 'unnumbered', JSON.stringify(fields));
  }
  const newer = markerOf({ durableSchema: 4, agent: '11.0.0' });
  assert.equal(await outcome('10.0.0', newer), 'older');
  assert.equal(await outcome('11.0.0', newer), 'starts');
});

test('the schema checks around it stay: seven’s own record refuses 8.x after 10 with no marker, no marker and no record start any agent, a bare record above 3 yields to a readable marker without letting 9.x past its profile 1, and a first start of 10 whose record can’t be written is refused', async () => {
  assert.equal(await outcome('8.13.0', profileRoot(null), recordedBy(3, '10.0.0')), 'older');
  for (const version of ['6.19.15', '8.13.0', '9.0.0', '10.0.0', '11.0.0'])
    assert.equal(await outcome(version, profileRoot(null)), 'starts', version);
  const bare = records({ [STARTED]: '4' });
  assert.equal(await outcome('9.0.0', markerOf(TEN), bare), 'older');
  assert.equal(await outcome('10.0.0', markerOf(TEN), bare), 'starts');
  assert.equal(bare.kept.get(STARTED), '3');
  assert.equal(
    await outcome('10.0.0', profileRoot(null), records({}, { full: true })),
    'unrecorded'
  );
});

const AGENT = '@ai-ecoverse/slicc-agent';
const FROM = 'https://seven.invalid/packages/agent/';
const PIN = '10.0.0';
const NAVIGATOR = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const FETCH = globalThis.fetch;

async function newerMajor(t, fields) {
  const root = fields === null ? profileRoot(null) : markerOf(fields);
  Object.defineProperty(globalThis, 'navigator', {
    value: { storage: { getDirectory: async () => root } },
    configurable: true,
    writable: true,
  });
  const manifest = `${JSON.stringify({ name: 'slicc-bios-agent', private: true, dependencies: { [AGENT]: PIN } })}\n`;
  const lock = `lockfileVersion: '9.0'\n`;
  globalThis.fetch = async (url) => {
    const file = String(url).startsWith(FROM) ? String(url).slice(FROM.length) : null;
    const body = { 'package.json': manifest, 'pnpm-lock.yaml': lock }[file];
    return body === undefined ? new Response('', { status: 404 }) : new Response(body);
  };
  t.after(() => {
    globalThis.fetch = FETCH;
    if (NAVIGATOR) Object.defineProperty(globalThis, 'navigator', NAVIGATOR);
    else delete globalThis.navigator;
  });
  const storage = records({ [DEVELOPER]: 'on' });
  storage.removeItem = (key) => storage.kept.delete(key);
  const updates = createUpdates({ developer: true });
  const betas = createBetas({
    storage,
    root,
    kernel: async () => ({}),
    updates,
    notices: { show() {}, remove() {} },
    ask: async () => true,
    reinstall: async () => undefined,
    installed: async () => PIN,
    from: new URL(FROM),
    fetcher: async () =>
      new Response(JSON.stringify({ name: AGENT, version: '11.0.0', dist: {} }), {
        headers: { 'content-type': 'application/json' },
      }),
  });
  await betas.check();
  return updates.get('agent').npm;
}

test('Developer mode offers a newer major only where the start would take it: on a schema 4 marker without the field it goes on to check the release (which this fake npm answers with no integrity), and it isn’t offered on one that records a profile number, since seven doesn’t know the new major’s, or with no marker, which needs no newer schema', async (t) => {
  const reason = `a new major version; seven ships 10.x`;
  const notOffered = await newerMajor(t, { durableSchema: 4, profile: 1, agent: '11.0.0' });
  assert.deepEqual(
    [notOffered.state, notOffered.latest, notOffered.reason],
    ['not-offered', '11.0.0', reason]
  );
  const unread = await newerMajor(t, { durableSchema: 4, profile: 'one', agent: '11.0.0' });
  assert.deepEqual([unread.state, unread.reason], ['not-offered', reason]);
  const looked = await newerMajor(t, { durableSchema: 4, agent: '11.0.0' });
  assert.deepEqual([looked.state, looked.reason], ['not-offered', 'no integrity']);
  const unmarked = await newerMajor(t, null);
  assert.deepEqual([unmarked.state, unmarked.reason], ['not-offered', reason]);
});
