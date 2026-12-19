import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { profile } from './installer-receipt-fixture.mjs';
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
  assert.deepEqual(notes, [good, rejected, version]);
});
