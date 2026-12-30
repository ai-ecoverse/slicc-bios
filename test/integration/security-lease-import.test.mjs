import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { init, parse } from 'es-module-lexer';

const root = new URL('../../', import.meta.url);
const seed = 'src/seed/';
const pkg = 'node_modules/@ai-ecoverse/slicc-browsers/';
const paths = {
  C: pkg + 'catalog.json',
  P: pkg + 'protected.mjs',
  S: 'src/sw/seven-rule.js',
  V: 'src/sw/semver.js',
};
const name = (s) => paths[s] ?? seed + s + '.js';
const adjacency = {
  'lease-job': 'lease-peer lease-scope lease-wire tray',
  'lease-scope': 'lease-wire guard C',
  'lease-peer': 'lease-build link',
  'lease-wire': 'lease-peer link',
  tray: 'bridge-cdp lease-peer link ntfy',
  link: 'exits link-placement link-udp link-ws redirects',
  exits: 'link-udp placeholders redirects rights',
  guard:
    'C guard-cookies guard-engine guard-focus guard-inside guard-mixed guard-sign-in guard-startup guard-worlds held',
  'guard-documents': 'guard-scene',
  'guard-startup': 'guard-documents guard-scene',
  'guard-worlds': 'guard-engine guard-scene',
  'guard-engine': 'C P',
  'guard-focus': 'limits',
  'guard-inside': 'guard-scene guard-sign-in held',
  'guard-mixed': 'guard-pixels guard-scene guard-sign-in',
  'guard-sign-in': 'adobe',
  adobe: 'held seven-host vault',
  held: 'guard-engine',
  'seven-host': 'C handoff seven-rule',
  'seven-rule': 'export:S',
  vault: 'causes kernel-oauth policy rights scrub-receipts secrets site',
  causes: 'rights',
  rights: 'dreams guests tags users',
  secrets: 'rights tags users',
  users: 'dreams guests site tags',
  dreams: 'guest-folders guest-list guests mount-access tags',
  guests: 'guest-folders guest-homes guest-list guest-watch mount-access second-kernel tags',
  'guest-list': 'guest-folders guest-homes mount-access',
  'guest-watch': 'guest-folders tags',
  'guest-homes': 'guest-folders mount-access semver',
  semver: 'export:V',
  'guest-folders': 'mount-access',
};
const edge = (a, via, b) => a + ' → ' + b + ' (' + via + ')';
const expected = [];
const modules = new Set();
for (const [a, targets] of Object.entries(adjacency))
  for (const t of targets.split(' ')) {
    const [kind, id] = t.includes(':') ? t.split(':') : ['import', t];
    expected.push(edge(name(a), kind, name(id)));
    modules.add(name(a));
    modules.add(name(id));
  }
const differences = (want, got) =>
  [...new Set([...want, ...got])]
    .sort()
    .flatMap((v) => (want.has(v) === got.has(v) ? [] : [(got.has(v) ? 'added ' : 'removed ') + v]));

async function graph() {
  await init();
  const files = new Set(),
    edges = new Set();
  async function visit(url) {
    assert.ok(url.startsWith(root.href), 'unexpected external import: ' + url);
    const a = url.slice(root.href.length);
    if (files.has(a)) return;
    files.add(a);
    const bytes = await readFile(new URL(url), 'utf8');
    if (a.endsWith('.json')) return;
    for (const entry of parse(bytes, a)[0]) {
      if (entry.type === 'import-meta') continue;
      const spec = entry.specifier;
      assert.ok(
        typeof spec === 'string' && !entry.glob && !entry.phase,
        'unresolved import from ' + a
      );
      const target = spec.startsWith('.') ? new URL(spec, url).href : import.meta.resolve(spec);
      const code = bytes.slice(entry.importStart, entry.start);
      const type =
        entry.type === 'dynamic'
          ? 'dynamic'
          : code.startsWith('export')
            ? 'export'
            : /^import\s*['"]/.test(code)
              ? 'side-effect'
              : 'import';
      edges.add(edge(a, type, target.slice(root.href.length)));
      await visit(target);
    }
  }
  await visit(new URL(name('lease-job'), root).href);
  return { files, edges };
}

test('lease-job import graph pins resolved modules and directed edges', async () => {
  const { files, edges } = await graph();
  assert.deepEqual(differences(new Set(expected), edges), []);
  assert.deepEqual(differences(modules, files), []);
  const changed = edge(name('held'), 'import', name('adobe'));
  assert.deepEqual(differences(edges, new Set([...edges, changed])), ['added ' + changed]);
});

test('lease-scope import is inert in a fresh realm after observer calibration', () => {
  const script = fileURLToPath(new URL('./fixtures/lease-scope-import.mjs', import.meta.url));
  for (const mode of ['calibrate', 'import'])
    execFileSync(process.execPath, [script, mode], { timeout: 10000 });
});
