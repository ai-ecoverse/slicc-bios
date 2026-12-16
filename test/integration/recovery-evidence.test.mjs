import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { recoveryBranch, recoveryEvidence, recoverySource } from './recovery-evidence.mjs';

const destination = 'http://localhost:9876/recovery-destination.html';
const args = `
      connection,
      own,
      browser ? tabs.get(browser) : undefined,
      route,
      privateFrames,
      caller,
      browser ?? openerHosts.get(open),
      placementWatchers.get(connection)
    );`;

async function fixture(overrides = new Map()) {
  const commands = [];
  const context = createContext(
    { document: { querySelector: () => null } },
    { codeGeneration: { strings: false, wasm: false } }
  );
  const evidence = await recoveryEvidence(
    {
      overrides,
      cdp: {
        on: () => () => {},
        send(method) {
          commands.push(method);
          return { targetInfos: [] };
        },
      },
    },
    {
      evaluate(fn, token) {
        context.token = token;
        return runInContext('(' + fn.toString() + ')(token)', context);
      },
    },
    destination
  );
  assert.deepEqual(commands, []);
  const report = async () => {
    const before = commands.length;
    const result = await evidence.report('fixture');
    assert.deepEqual(commands.slice(before), ['Target.getTargets']);
    return result;
  };
  const load = async () => {
    const original = await readFile(new URL('../../src/seed/cdp.js', import.meta.url), 'utf8');
    const [source, observer] = overrides.get('/seed/cdp.js').split('\nconst recordRecovery = ');
    const site = 'return guardProtected(' + args;
    const observed = 'return recordRecovery(guardProtected,' + args;
    assert.equal(
      original.split(site).length,
      2,
      'the pinned guard call, including the document host'
    );
    assert.equal(source, original.replace(site, observed), 'only the selected callee changed');
    runInContext('const recordRecovery = ' + observer, context);
    return runInContext(
      '(async (guardProtected, open, own, tabs, route, privateFrames, caller, browser, openerHosts, placementWatchers = new Map()) => { const connection = await open(); ' +
        observed +
        ' })',
      context
    );
  };
  return { report, load, context };
}

const socket = (send) => ({ onmessage: null, onclose: null, send, close() {} });

test('the served recovery diagnostic preserves the extension guard and both directions of its transport', async () => {
  const { load, report } = await fixture();
  const openGuard = await load();
  const host = {},
    records = new Map(),
    tabs = new Map([[host, records]]);
  const own = {},
    caller = {},
    frames = () => {},
    route = { kind: 'extension' };
  const receipt = {},
    ack = {},
    thrown = new Error('fixture send failed');
  const sends = [];
  const raw = socket(function (...values) {
    assert.equal(this, raw);
    sends.push(values);
    if (values[0] === 'not a packet') throw thrown;
    return ack;
  });
  const publicSocket = socket(function (...values) {
    assert.equal(this, publicSocket);
    return raw.send(...values);
  });
  const guard = (connection, ...options) => {
    assert.equal(connection, raw);
    for (const [i, arg] of [own, records, route, frames, caller, host, watch].entries())
      assert.equal(options[i], arg);
    assert.equal(options.length, 7);
    assert.equal(connection.onmessage, null);
    connection.onmessage = function (...values) {
      assert.equal(this, raw);
      return publicSocket.onmessage(...values);
    };
    return publicSocket;
  };
  const watch = () => {};
  const client = await openGuard(
    guard,
    () => raw,
    own,
    tabs,
    route,
    frames,
    caller,
    host,
    undefined,
    new Map([[raw, watch]])
  );
  assert.equal(client, publicSocket);
  assert.equal(client.onmessage, null);
  const received = [];
  client.onmessage = function (...values) {
    assert.equal(this, client);
    received.push(values);
    return ack;
  };
  const sessionId = 'session-not-for-logs';
  const call = JSON.stringify({
    id: 7,
    sessionId,
    method: 'Page.navigate',
    params: { url: destination, private: 'payload-not-for-logs' },
  });
  const reply = JSON.stringify({
    id: 7,
    sessionId,
    result: { frameId: 'private-frame', loaderId: 'private-loader' },
  });
  assert.equal(client.send(call, receipt), ack);
  assert.equal(raw.onmessage(reply, false, receipt), ack);
  assert.deepEqual(sends, [[call, receipt]]);
  assert.deepEqual(received, [[reply, false, receipt]]);
  const result = await report();
  assert.equal(result.installed, true);
  assert.equal(result.observedPairs, 1);
  assert.deepEqual(result.summary, {
    branch: 'matched recovery navigation',
    channel: 1,
    extensionSendEntered: true,
    extensionReply: 'frame and loader',
    publicReply: 'frame and loader',
  });
  assert.deepEqual(
    Array.from(result.rows, (r) => [r.side, r.direction]),
    [
      ['cli', 'send'],
      ['extension', 'send'],
      ['extension', 'receive'],
      ['cli', 'receive'],
    ]
  );
  const output = JSON.stringify(result);
  for (const secret of [
    sessionId,
    destination,
    'payload-not-for-logs',
    'private-frame',
    'private-loader',
  ])
    assert.ok(!output.includes(secret));
  const refusal = JSON.stringify({
    id: 8,
    sessionId,
    error: { code: -32000, message: 'private diagnostic text' },
  });
  client.send(
    JSON.stringify({
      id: 8,
      sessionId,
      method: 'Target.getTargetInfo',
      params: { targetId: 'private-target' },
    })
  );
  raw.onmessage(refusal);
  const failed = await report();
  assert.equal(failed.rows.at(-1).error, 'other-error');
  assert.ok(!JSON.stringify(failed).includes('private diagnostic text'));
  assert.ok(!JSON.stringify(failed).includes('private-target'));
  client.onmessage = null;
  assert.equal(client.onmessage, null);
  assert.throws(
    () => client.send('not a packet'),
    (error) => error === thrown
  );
  assert.equal((await report()).summary.branch, 'incomplete recovery trace');
});

test('configuring the override, loading it and observing both extension transports are distinct', async () => {
  const { report, load, context } = await fixture();
  context.sliccRecoveryEvidence = {
    token: 'previous fixture',
    pairs: 17,
    rows: [{ error: 'stale' }],
  };
  const absent = await report();
  assert.equal(absent.configured, true);
  assert.equal(absent.loaded, false);
  assert.equal(absent.installed, false);
  assert.equal(absent.rows.length, 0);
  assert.equal(absent.installation, 'override not loaded');
  const openGuard = await load();
  const raw = socket(() => {}),
    publicSocket = socket(() => {}),
    host = {};
  const before = raw.send;
  const open = () => raw;
  const actual = await openGuard(
    (connection, ...opts) => {
      assert.equal(connection, raw);
      assert.equal(opts[5], host);
      return publicSocket;
    },
    open,
    [],
    new Map(),
    { kind: 'devtools' },
    undefined,
    undefined,
    undefined,
    new Map([[open, host]])
  );
  assert.equal(actual, publicSocket);
  assert.equal(raw.send, before);
  const loaded = await report();
  assert.equal(loaded.loaded, true);
  assert.equal(loaded.installed, false);
  assert.equal(loaded.installation, 'extension pair not observed');
  Object.defineProperty(raw, 'send', { writable: false });
  assert.equal(
    await openGuard(
      () => publicSocket,
      open,
      [],
      new Map(),
      { kind: 'extension' },
      undefined,
      undefined,
      undefined,
      new Map()
    ),
    publicSocket
  );
  const unsupported = await report();
  assert.equal(unsupported.installed, false);
  assert.equal(unsupported.installation, 'extension transport not instrumentable');
  assert.equal(raw.send, before);
  const unavailable = await fixture({
    set() {
      throw new Error('cannot install');
    },
  });
  assert.equal((await unavailable.report()).installation, 'override unavailable');
  const site = 'return guardProtected(' + args;
  for (const source of ['', site + site, 'const recordRecovery = null; ' + site])
    assert.equal(recoverySource(source, 'token', destination), null);
});

test('recovery evidence never substitutes a fourth channel, a different session or a repeated destination', () => {
  const call = {
    side: 'cli',
    seq: 5,
    channel: 9,
    session: 1,
    id: 7,
    direction: 'send',
    method: 'Page.navigate',
    destination: true,
  };
  const rows = [{ ...call, seq: 1, channel: 4, destination: false }];
  assert.equal(recoveryBranch(rows).branch, 'recovery destination request not observed');
  rows.push(
    call,
    { ...call, seq: 6, side: 'extension', session: 2 },
    { ...call, seq: 7, side: 'extension', channel: 4 },
    { side: 'cli', channel: 9, seq: 8, request: 5, error: 'bios-protected' }
  );
  assert.deepEqual(recoveryBranch(rows), {
    branch: 'matched recovery navigation',
    channel: 9,
    extensionSendEntered: false,
    extensionReply: 'not observed',
    publicReply: 'bios-protected',
  });
  assert.equal(
    recoveryBranch([...rows, { ...call, seq: 10 }]).branch,
    'ambiguous recovery destination request'
  );
  assert.equal(recoveryBranch(rows, true).branch, 'incomplete recovery trace');
});
