import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { agentUp, ready } from './bios.mjs';
import { packFetch, usePack, VERSION } from './dream-copy-package.mjs';
import { copyPort } from './dream-copy-port.mjs';
import { bash, dream, dreamer, ended, keyOf, sh, willDream } from './dreams-fixture.mjs';
import { CLI, laptop, put, ROOT, restart } from './dreams-folders-fixture.mjs';

globalThis.fetch = packFetch(globalThis.fetch);

async function withCandidate(t) {
  const page = await dreamer(t, copyPort, usePack);
  const version = await sh(
    page,
    'cat /opt/agent/node_modules/@ai-ecoverse/slicc-agent/package.json'
  );
  assert.equal(
    JSON.parse(version).version,
    VERSION,
    'the candidate must be installed before testing any copy'
  );
  return page;
}

const MINUTE = 60_000;
const BIG = 'p'.repeat((1 << 20) + 17);
const FILES = {
  'index.md': '# Garden\n',
  'beds/north.md': 'North bed\r\nSecond row\n',
  'blank.md': '',
  'long.md': BIG,
  '.hidden': 'not for the index\n',
};
const sha = (text) => createHash('sha256').update(text).digest('hex');
const fixture = (pass) => ({ ...FILES, 'note.md': `The owner's note, ${pass}.\n` });
const expected = (files, hidden) =>
  Object.fromEntries(
    Object.entries(files)
      .filter(([p]) => hidden || !p.startsWith('.'))
      .map(([p, s]) => [p, sha(s)])
  );

async function manifest(page, path) {
  return page.evaluate(async (path) => {
    const c = await window.sliccKernelClient();
    const out = {};
    async function walk(dir) {
      for (const name of await c.fs.readdir(dir)) {
        const p = `${dir}/${name}`;
        const s = await c.fs.lstat(p);
        if (s.isDirectory) await walk(p);
        else if (s.isFile) {
          const bytes = await c.fs.readFile(p);
          out[p.slice(path.length + 1)] = Array.from(
            new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
            (b) => b.toString(16).padStart(2, '0')
          ).join('');
        } else throw new Error(`unexpected entry: ${p}`);
      }
    }
    try {
      await walk(path);
      return out;
    } finally {
      await c.close();
    }
  }, path);
}

async function setup(page, shared, name) {
  const root = `${shared ? ROOT : '/home/cone'}/copy-${name}`;
  const files = fixture('before');
  const dir = shared && join(shared.notes, `copy-${name}`);
  if (shared) {
    await put(dir, files);
    await chmod(join(dir, 'index.md'), 0o500);
    await chmod(join(dir, 'beds'), 0o500);
  } else {
    await sh(page, `mkdir -p '${root}/beds'`, 'cone');
    await page.evaluate(
      async (root, files) => {
        const cone = await window.sliccAgentSource().client({ user: 'cone', agentId: 'cone:cone' });
        try {
          for (const [p, s] of Object.entries(files)) await cone.fs.writeFile(`${root}/${p}`, s);
        } finally {
          await cone.close();
        }
      },
      root,
      Object.fromEntries(Object.entries(files).filter(([p]) => p !== 'long.md'))
    );
    await sh(
      page,
      `head -c ${BIG.length} /dev/zero | tr '\\000' p > '${root}/long.md' && chmod 500 '${root}/index.md' '${root}/beds'`,
      'cone'
    );
  }
  assert.equal(
    (await sh(page, `stat -c '%U' '${root}'`)).trim(),
    'cone',
    `${root}: fast path requires the cone to own it`
  );
  const live = async () => {
    if (!shared) return manifest(page, root);
    const names = await readdir(dir, { recursive: true, withFileTypes: true });
    return Object.fromEntries(
      await Promise.all(
        names
          .filter((e) => e.isFile())
          .map(async (e) => {
            const p = join(e.parentPath, e.name);
            return [p.slice(dir.length + 1), sha(await readFile(p))];
          })
      )
    );
  };
  const edit = async () => {
    files['note.md'] = fixture('updated')['note.md'];
    if (shared) await writeFile(join(dir, 'note.md'), files['note.md']);
    else await sh(page, `printf '%s\\n' "The owner's note, updated." > '${root}/note.md'`, 'cone');
  };
  const base = `/var/lib/slicc/agent/dreams/${keyOf(root)}`;
  return { root, base, files, live, edit };
}

async function arm(page, item, n) {
  await page.evaluate(
    (root, dir, want) => {
      Object.assign(window.copyProbe, { root, dir, want, hit: null, seen: [], send: null });
    },
    item.root,
    item.base,
    n
  );
}

async function held(page, n, item) {
  try {
    return await page.within(
      2 * MINUTE,
      (n) => window.copyProbe.hit?.at === n && window.copyProbe.hit,
      n
    );
  } catch (error) {
    const seen = await page.evaluate(() => window.copyProbe.seen);
    const state = await sh(page, 'cd /home/cone && memory dreams', 'cone').catch(String);
    throw new Error(`${item.root}: wanted copy stage ${n}; saw ${JSON.stringify(seen)}; ${state}`, {
      cause: error,
    });
  }
}

function observe(page, item, allowed, beforeCompare = async () => {}) {
  const failures = [];
  let requests = 0;
  const results = willDream(item.root, {
    ...bash('cat note.md'),
    async first() {
      requests++;
      try {
        assert.ok(
          allowed(),
          'a request reached the model before the interrupted copy could complete'
        );
        await sh(page, `test -f '${item.base}/ready'`);
        await beforeCompare();
        const want = expected(item.files, false);
        assert.deepEqual(
          await manifest(page, `${item.base}/base`),
          want,
          'base at first model request'
        );
        assert.deepEqual(
          await manifest(page, `${item.base}/bundle`),
          want,
          'bundle at first model request'
        );
      } catch (e) {
        failures.push(String(e));
      }
    },
  });
  return { failures, results, requests: () => requests };
}

async function reboot(page, shared, item) {
  if (shared) return restart(page, { link: shared.link, root: item.root, first: 'folder' });
  await page.reload();
  await ready(page);
  await agentUp(page);
}

async function deliver(page) {
  await page.evaluate(() => window.copyProbe.replay());
  return page.within(MINUTE, () => window.copyProbe.reply);
}

export function lateCopies() {
  test('a delayed copy command from an interrupted run cannot supply notes for the next model request', {
    timeout: 40 * MINUTE,
  }, async (t) => {
    const page = await withCandidate(t);
    for (const n of [5, 12, 2])
      for (const when of n === 2 ? ['copying'] : ['copying', 'ready']) {
        await t.test(
          `stage ${n} finishes while the next copy is ${when}`,
          { timeout: 8 * MINUTE },
          async () => {
            const item = await setup(page, null, `late-${n}-${when}`);
            let permit = false;
            let reply;
            const observed = observe(
              page,
              item,
              () => permit,
              async () => {
                if (when === 'ready') reply = await deliver(page);
              }
            );
            await arm(page, item, n);
            await dream(page, item.root);
            await held(page, n, item);
            await page.evaluate(() => window.copyProbe.interrupt());
            const first = await ended(page, item.root);
            assert.equal(first.state, 'failed', first.note);
            assert.equal(observed.requests(), 0, 'interrupted dream sent a model request');
            assert.deepEqual(await item.live(), expected(item.files, true));
            await item.edit();
            await arm(page, item, when === 'copying' ? 3 : 0);
            permit = true;
            await dream(page, item.root);
            if (when === 'copying') {
              await held(page, 3, item);
              reply = await deliver(page);
              await page.evaluate(() => window.copyProbe.send());
            }
            const next = await ended(page, item.root);
            assert.ok(reply, 'the old kernel operation never replied');
            assert.deepEqual(observed.failures, []);
            if (n === 2 && next.state === 'failed') {
              assert.equal(observed.requests(), 0, 'a failed replacement sent a model request');
              await dream(page, item.root);
              const third = await ended(page, item.root);
              assert.equal(third.state, 'done', third.note);
            } else assert.equal(next.state, 'done', next.note);
            assert.deepEqual(observed.failures, []);
            assert.equal(observed.requests(), 1);
            assert.deepEqual(observed.results, [item.files['note.md']]);
            assert.deepEqual(await item.live(), expected(item.files, true));
            console.log(
              JSON.stringify({ lateStage: n, when, old: first, replacement: next, reply })
            );
          }
        );
      }
  });
}

export function stops(where, stages) {
  test(`${where}: the first request uses only a completed copy after interruption`, {
    timeout: 45 * MINUTE,
  }, async (t) => {
    const page = await withCandidate(t);
    if (where === 'linked') assert.ok(CLI, 'the real slicc CLI is required');
    const shared = where === 'linked' ? await laptop(t, page) : null;
    if (shared)
      t.after(async () => {
        await chmod(shared.notes, 0o700);
        await rm(shared.notes, { force: true, recursive: true }).catch(() => {});
      });
    for (const n of stages)
      await t.test(`stage ${n}`, { timeout: 10 * MINUTE }, async () => {
        const item = await setup(page, shared, String(n));
        assert.deepEqual(await item.live(), expected(item.files, true), 'initial files');
        let allowed = false;
        const observed = observe(page, item, () => allowed);
        await arm(page, item, n);
        await dream(page, item.root);
        const hit = await held(page, n, item);
        assert.equal(observed.requests(), 0, 'no request before interruption');
        assert.deepEqual(await item.live(), expected(item.files, true), 'live while held');
        await item.edit();
        allowed = true;
        if (n === 11) await page.evaluate(() => window.copyProbe.send());
        else await reboot(page, shared, item);
        let end = await ended(page, item.root);
        if (n !== 11 && end.state !== 'done') {
          assert.equal(observed.requests(), 0, JSON.stringify(end));
          await dream(page, item.root);
          end = await ended(page, item.root);
        }
        assert.equal(end.state, 'done', end.note);
        assert.deepEqual(observed.failures, [], `${where} ${n}: ${observed.failures.join('; ')}`);
        assert.equal(observed.requests(), 1, `model requests after recovery for ${where} ${n}`);
        assert.deepEqual(observed.results, [item.files['note.md']], 'read by the dream user');
        assert.deepEqual(await item.live(), expected(item.files, true), 'source after recovery');
        console.log(
          JSON.stringify({ where, stage: n, hit, state: end.state, requests: observed.requests() })
        );
      });
  });
}
