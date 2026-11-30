import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { leaseTestBuild } from './lease-test-build.mjs';

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: () => null },
});
const ordinary = 'https://billing.example';
const protectedOrigin = 'https://seven.sliccy.ai';
const root = new URL('../../', import.meta.url);
const seed = new URL('src/seed/', root);
const digest = (s) => createHash('sha256').update(s).digest('hex');
function once(text, from, to) {
  assert.equal(text.split(from).length, 2, `expected one fixture site: ${from}`);
  return text.replace(from, to);
}
function instrument(source, site, url, omit) {
  const rule = JSON.stringify({ kind: 'origin', url });
  const change = (expr) => `({ ...${expr}, allow: [${rule}] })`;
  if (site === 'store') {
    const call = 'retainedOffer(offer)';
    return once(
      source,
      'const stored = ' + call,
      'const stored = ' + (omit ? change('offer') : `retainedOffer(${change('offer')})`)
    );
  }
  if (site === 'repeat') {
    source = once(
      source,
      'function repeat(existing, offer, expansion) {',
      `function repeat(existing, offer, expansion) {\nexisting = { ...existing, offer: ${change('existing.offer')} };\noffer = ${change('offer')};`
    );
    return omit ? once(source, 'retainedOffer(existing.offer)', 'existing.offer') : source;
  }
  return once(
    source,
    'retainedOffer(request.offer)',
    omit ? change('request.offer') : `retainedOffer(${change('request.offer')})`
  );
}
async function run(t, jobPath, site) {
  const { createLeaseJob } = await import(pathToFileURL(jobPath).href);
  const job = await createLeaseJob('fixture');
  t.after(() => job.close());
  const ctx = { stamp: { tag: 'fixture' }, signal: new AbortController().signal };
  const request = () =>
    job.adapter.request({ allow: [{ kind: 'origin', url: ordinary }], ttlSeconds: 60 }, ctx);
  let opens = 0;
  const peer = {
    close() {},
    open() {
      opens++;
      throw new Error('end of stub registration');
    },
  };
  if (site === 'register-immediate') job.attach(peer);
  let value;
  try {
    const first = await request();
    if (site === 'repeat') assert.deepEqual(await request(), first);
    if (site === 'register-queued') job.attach(peer);
    if (site.startsWith('register')) {
      await Promise.resolve();
      assert.equal(job.status().denied, first.lease);
      await job.adapter.action({ lease: first.lease, op: 'snapshot', args: {} }, ctx);
    }
    value = 'retained';
  } catch (e) {
    if (!e.reason) throw e;
    value = e.reason;
  }
  return [value, opens];
}

test('retained offers are checked before storage, reuse and immediate or queued registration', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'lease-offer-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const pristine = await readFile(new URL('lease-job.js', seed), 'utf8');
  await writeFile(join(tmp, 'package.json'), '{"type":"module"}');
  await symlink(new URL('node_modules', root).pathname, join(tmp, 'node_modules'), 'dir');
  for (const site of ['store', 'repeat', 'register-immediate', 'register-queued']) {
    const positive = site.startsWith('register') ? ['E_UNAVAILABLE', 1] : ['retained', 0];
    for (const [i, url, omit, expected] of [
      ['original', null, false, positive],
      ['ordinary', ordinary, false, positive],
      ['protected', protectedOrigin, false, ['E_SCOPE', 0]],
      ['control', protectedOrigin, true, positive],
    ]) {
      const dir = join(tmp, site + '-' + i),
        local = join(dir, 'seed'),
        jobPath = join(local, 'lease-job.js');
      await mkdir(dir);
      await cp(seed, local, { recursive: true });
      await cp(new URL('src/sw/', root), join(dir, 'sw'), { recursive: true });
      assert.equal(await readFile(jobPath, 'utf8'), pristine);
      assert.equal(
        digest(await readFile(join(local, 'lease-scope.js'))),
        digest(await readFile(new URL('lease-scope.js', seed)))
      );
      await writeFile(join(local, 'lease-build.js'), leaseTestBuild);
      const source = url ? instrument(pristine, site, url, omit) : pristine;
      if (url) await writeFile(jobPath, source);
      assert.deepEqual(await run(t, jobPath, site), expected, site + ' ' + i);
      t.diagnostic(
        `${site} ${i}: job=${digest(pristine)} input=${digest(source)} verdict=${expected[0]} open=${expected[1]}`
      );
    }
  }
});
