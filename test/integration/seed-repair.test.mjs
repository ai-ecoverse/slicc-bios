import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { profile } from './installer-receipt-fixture.mjs';
import { parseFailures, servedNow } from './parse-failures.mjs';
import { seedRepairNotes } from './seed-repair-notes.mjs';

const sha = (text) => createHash('sha256').update(text).digest('hex');
const secret = 'https://fixture.invalid/?token=not-for-diagnostics';

async function install(to, files, hostRepair) {
  const messages = [];
  const port = { postMessage: (message) => messages.push(message) };
  self.onconnect({ ports: [port] });
  const args = {
    from: new URL('/seed/', self.location).href,
    to,
    files,
    hostRepair,
    source: to === 'os/' ? 'os' : null,
  };
  await port.onmessage({ data: { id: 1, op: 'install', args } });
  assert.equal(messages.at(-1).result?.files, files.length, JSON.stringify(messages.at(-1)));
  return messages.flatMap(({ progress }) => progress?.repair ?? []);
}

test('the repair compares only the release version in the installer, and other installs are quiet', async (t) => {
  await profile();
  const files = ['guard.js', 'seven-host.js'];
  const source = new Map([
    ['guard.js', 'guard'],
    ['seven-host.js', 'export {};'],
    ['os-release', `NAME=${secret}\nVERSION_ID=3.7.5\n`],
  ]);
  t.mock.method(
    globalThis,
    'fetch',
    async (url) => new Response(source.get(url.pathname.split('/').at(-1)))
  );
  assert.deepEqual(await install('os/', files, false), []);
  assert.deepEqual(await install('opt/slicc/', ['os-release'], false), []);
  source.set('os-release', `VERSION_ID=3.8.0-rc.1\nBUILD_ID=${secret}\n`);
  assert.deepEqual(await install('os/', files, true), []);
  assert.deepEqual(await install('opt/slicc/', ['os-release'], true), [
    'seed repair: version installed=3.7.5 expected=3.8.0-rc.1',
  ]);
  source.set('os-release', `VERSION_ID=3.8.0-${secret}\n`);
  assert.deepEqual(await install('opt/slicc/', ['os-release'], true), [
    'seed repair: version installed=3.8.0-rc.1 expected=unknown',
  ]);
  await profile();
  source.set('os-release', 'VERSION_ID=3.8.0\n');
  assert.deepEqual(await install('opt/slicc/', ['os-release'], true), [
    'seed repair: version installed=unknown expected=3.8.0',
  ]);
});

test('row diagnostics forward only complete repair warnings containing digests or release versions', () => {
  const notes = [];
  let event;
  seedRepairNotes({ on: (fn) => (event = fn) }, (line) => notes.push(line));
  const log = (type, ...values) =>
    event({
      method: 'Runtime.consoleAPICalled',
      params: { type, args: values.map((value) => ({ value })) },
    });
  const good = `seed repair: ./seven-host.js served=unknown expected=${sha('fresh')}`;
  const version = 'seed repair: version installed=3.7.5 expected=3.8.0-rc.1';
  event({ method: 'Network.responseReceived' });
  log('log', good);
  log('warning', good, secret);
  log('warning', {});
  log('warning', `${good}\n${secret}`);
  log('warning', good.replace('unknown', secret));
  log('warning', good.replace('seven-host.js', 'guard.js'));
  log('warning', `${good} cause=${secret}`);
  log('warning', version.replace('3.7.5', secret));
  log('warning', good);
  const rejected = `${good} cause=import-rejected`;
  log('warning', rejected);
  log('warning', version);
  const os =
    'seed repair: ./os.js cause=os-import-rejected error=SyntaxError message=missing ) after argument list';
  log('warning', os.replace('SyntaxError', secret));
  log('warning', os.replace('after argument list', secret));
  log('warning', os.replace('os.js', 'guard.js'));
  log('warning', `${os}${'.'.repeat(100)}`);
  log('warning', os);
  assert.deepEqual(notes, [good, rejected, version, os]);
});

test('a module that fails to parse during a guard boot is reported by path with digests and lengths only, never its source', async () => {
  const source = `console.log(${JSON.stringify(secret)}, 2;`;
  const url = 'http://127.0.0.1:9/os/link.js?names=a';
  const sent = [];
  let event;
  const page = {
    send: async (method, params) => {
      sent.push(method);
      if (method !== 'Debugger.getScriptSource') return {};
      if (params.scriptId === '7') return { scriptSource: source };
      throw new Error('No script for id: 8');
    },
    evaluate: async (fn, at) => {
      assert.equal(fn, servedNow);
      assert.equal(at, url);
      return ['200 sha256=s length=3', 'i', 'l'];
    },
  };
  const lines = [];
  const cdp = {
    on(fn) {
      event = fn;
      return () => sent.push('off');
    },
  };
  const stop = await parseFailures(cdp, page, (line) => lines.push(line), { own: true });
  const failed = { url, hash: 'h', length: source.length, endLine: 0, endColumn: 9 };
  event({ method: 'Debugger.scriptParsed', params: { ...failed, scriptId: '6', isModule: true } });
  event({ method: 'Debugger.scriptFailedToParse', params: { ...failed, scriptId: '5' } });
  event({
    method: 'Debugger.scriptFailedToParse',
    params: { ...failed, scriptId: '7', isModule: true },
  });
  event({
    method: 'Debugger.scriptFailedToParse',
    params: { ...failed, scriptId: '8', isModule: true },
  });
  await stop();
  const at = `/os/link.js (V8 hash h, length ${source.length}, ends at 1:10)`;
  assert.deepEqual(lines, [
    `module parse failure: ${at}; parsed sha256=${sha(source)} length=${source.length}; served now 200 sha256=s length=3; installed sha256=i; ledger sha256=l`,
    `module parse failure: ${at}; parsed unknown (No script for id: 8); served now 200 sha256=s length=3; installed sha256=i; ledger sha256=l`,
  ]);
  assert.ok(lines.every((line) => !line.includes('not-for-diagnostics')));
  assert.deepEqual(sent, [
    'Debugger.enable',
    'Debugger.getScriptSource',
    'Debugger.getScriptSource',
    'off',
    'Debugger.disable',
  ]);
});
