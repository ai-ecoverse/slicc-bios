import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot } from './bios.mjs';
import { launch } from './chrome.mjs';
import { fakeRegistry, REMOTES } from './fake-npm.mjs';
import { runAs } from './run-as.mjs';

const MAN = '@ai-ecoverse/slicc-man';
const TOOL = `/opt/slicc/tools/node_modules/${MAN}`;
const SITE = 'https://www.sliccy.com/';
const COMMANDS = ['man', 'apropos', 'whatis', 'scman'];
const LANTERN = 'Light a periwinkle lantern that only the BIOS man test serves.';
const KETTLE = 'Boil a made-up kettle for the BIOS man test.';
const PAGES = {
  'fixture-lantern': `${LANTERN}\n\n## Synopsis\n\nfixture-lantern \\[--dim]\n\n## Description\n\nA made-up page: the real site has no such topic.\n`,
  'fixture-kettle': `${KETTLE}\n\n## Synopsis\n\nfixture-kettle\n`,
};
const SITEMAP = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...['', 'about', ...Object.keys(PAGES).map((topic) => `man/${topic}`)].map(
    (path) => `  <url><loc>${SITE}${path}</loc></url>`
  ),
  '</urlset>',
  '',
].join('\n');
const entry = (topic, text) => new RegExp(`^${topic} \\(1\\) +- ${text.replaceAll('.', '\\.')}$`);

function fakeSite() {
  const asked = [];
  const serve = async (address) => {
    if (!address.startsWith(SITE)) return null;
    const { pathname } = new URL(address);
    asked.push(pathname);
    if (pathname === '/sitemap.xml') return SITEMAP;
    const topic = /^\/man\/([^/]+)\.md$/.exec(pathname)?.[1];
    if (topic && Object.hasOwn(PAGES, topic)) return PAGES[topic];
    return { status: 404, body: 'Not Found' };
  };
  return { asked, serve };
}

const site = fakeSite();
const chrome = await launch({ timeout: 120000, intercept: [] });
after(() => chrome.close());
await fakeRegistry(chrome.cdp, [site], [...REMOTES, 'https://raw.githubusercontent.com/', SITE]);

async function sh(page, command) {
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  return page.evaluate(
    async ({ command, options }) => {
      globalThis.manClient ??= await globalThis.sliccKernelClient();
      const { status, stdout, stderr } = await globalThis.manClient.run(
        ['bash', '-c', command],
        options
      );
      return { code: String(status), out: (stdout ?? '').trimEnd(), err: (stderr ?? '').trim() };
    },
    { command, options: runAs('cone') }
  );
}

test('seven ships slicc-man as one of its tools: the cone finds man, apropos, whatis and scman in /usr/bin, apropos finds a page by a word of its description and whatis and man show it, and nothing asked the docs site before the cone did', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await boot(page);

  const row = await page.evaluate(
    (name) =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .find((item) => item.package === name),
    MAN
  );
  assert.equal(row?.state, 'installed', `the ${MAN} row: ${JSON.stringify(row)}`);
  assert.deepEqual(
    [row.id, row.preinstalled, [...row.commands].sort()],
    ['tools:man', true, [...COMMANDS].sort()]
  );
  t.diagnostic(`slicc-man ${row.version} (offered ${row.offered}), ${row.size} bytes unpacked`);
  assert.deepEqual(site.asked, [], 'installing slicc-man asked the docs site nothing');

  const where = await sh(
    page,
    [
      'echo "$HOME"',
      'case ":$PATH:" in *:/usr/bin:*) echo usr-bin-on-path ;; esac',
      `command -v ${COMMANDS.join(' ')}`,
      `stat -c '%U %a' ${COMMANDS.map((name) => `/usr/bin/${name}`).join(' ')}`,
      `stat -c %U ${TOOL}/package.json`,
      `touch ${TOOL}/cone-was-here 2>/dev/null || echo tool-read-only`,
      'test ! -e "$HOME/.cache/slicc-man" && echo no-cache',
    ].join('\n')
  );
  assert.deepEqual(where, {
    code: '0',
    out: [
      '/home/cone',
      'usr-bin-on-path',
      ...COMMANDS.map((name) => `/usr/bin/${name}`),
      ...COMMANDS.map(() => 'root 755'),
      'root',
      'tool-read-only',
      'no-cache',
    ].join('\n'),
    err: '',
  });

  const versions = await sh(page, COMMANDS.map((name) => `${name} --version`).join('\n'));
  assert.equal(versions.code, '0', JSON.stringify(versions));
  assert.deepEqual(
    versions.out.split('\n').map((line) => line.split(' ').at(-1)),
    COMMANDS.map(() => row.version),
    versions.out
  );
  assert.deepEqual(site.asked, [], '--version asks the docs site nothing');

  const found = await sh(page, 'apropos periwinkle');
  assert.deepEqual([found.code, found.err], ['0', ''], JSON.stringify(found));
  assert.match(found.out, entry('fixture-lantern', LANTERN));
  t.diagnostic(`the docs site answered: ${site.asked.join(', ')}`);
  for (const path of ['/sitemap.xml', '/man/fixture-lantern.md', '/man/fixture-kettle.md'])
    assert.ok(site.asked.includes(path), `apropos read ${path}: ${site.asked.join(', ')}`);

  for (const command of ['whatis fixture-kettle', 'scman -f fixture-kettle']) {
    const told = await sh(page, command);
    assert.deepEqual([told.code, told.err], ['0', ''], `${command}: ${JSON.stringify(told)}`);
    assert.match(told.out, entry('fixture-kettle', KETTLE), command);
  }

  const shown = await sh(page, 'man fixture-lantern');
  assert.deepEqual([shown.code, shown.err], ['0', ''], JSON.stringify(shown));
  assert.match(shown.out, /^FIXTURE-LANTERN\(1\) /, shown.out);
  assert.match(shown.out, /^NAME\n +fixture-lantern - Light a periwinkle lantern /m, shown.out);
  assert.match(shown.out, /^SYNOPSIS\n +fixture-lantern \[--dim\]$/m, shown.out);

  const cached = await sh(page, `find "$HOME/.cache/slicc-man" -printf '%u\\n' | sort -u`);
  assert.deepEqual(cached, { code: '0', out: 'cone', err: '' }, 'the cache is the cone’s own');
  assert.deepEqual(page.errors, []);
});
