import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NOT_NAME, NOT_SHOWN, NOT_TYPE, tooBig } from '../../src/seed/open-files.js';
import { fetched, ORIGIN, page, ran, shell, TERMINAL } from './open-files-fixture.mjs';

const HTML = '<!doctype html><title>Report</title>';
const ask = (header, bytes = 'printf hello') =>
  `exec 3<>/dev/embedder; { printf '%s\\n' '${JSON.stringify(header)}'; ${bytes}; } >&3 && cat <&3`;

test('slicc-open shows a file at an address of its own and downloads one, without a question for a typed command', async (t) => {
  const seven = page();
  const kernel = await shell(t, { requests: seven.requests });
  await kernel.writeFile('/home/site/index.html', HTML);
  await kernel.writeFile('/home/Ünïcode & more.pdf', '%PDF-1.7');

  const opened = await ran(kernel, 'bash /usr/local/open site/index.html', TERMINAL);
  assert.equal(opened.status, 0, opened.stderr);
  const [url] = seven.seen.opened;
  assert.equal(opened.stdout, `opened /home/site/index.html → ${url}\n`);
  assert.match(url, new RegExp(`^${ORIGIN}/__slicc/shown/[0-9a-f-]{36}/index\\.html$`));
  const file = await fetched([seven.client], url);
  assert.equal(file.status, 200);
  assert.equal(file.body.toString(), HTML);
  assert.equal(file.headers['content-type'], 'text/html; charset=utf-8');

  const saved = await ran(kernel, 'bash /usr/local/open -d Ü*', TERMINAL);
  assert.equal(saved.status, 0, saved.stderr);
  assert.equal(saved.stdout, 'downloaded /home/Ünïcode & more.pdf\n');
  assert.equal(seven.seen.saved[0].name, 'Ünïcode & more.pdf');
  assert.equal(await seven.seen.saved[0].blob.text(), '%PDF-1.7');
  assert.equal(seven.seen.opened.length, 1);
  assert.deepEqual(seven.seen.asked, []);

  const revealed = await ran(kernel, 'bash /usr/local/open -R site/index.html', TERMINAL);
  assert.equal(revealed.status, 1);
  assert.match(revealed.stderr, /does not answer open\.reveal/);
});

test('a program you didn’t just start asks first, with its name for the file, and Cancel opens and saves nothing', async (t) => {
  const seven = page();
  const kernel = await shell(t, { requests: seven.requests });
  seven.seen.active = false;
  await kernel.writeFile('/home/notes.txt', 'notes');
  const opened = await ran(kernel, 'bash /usr/local/open notes.txt', TERMINAL);
  assert.equal(opened.status, 0, opened.stderr);
  const saved = await ran(kernel, 'bash /usr/local/open -d notes.txt', TERMINAL);
  assert.equal(saved.status, 0, saved.stderr);
  assert.deepEqual(
    seven.seen.asked.map(({ title, body, action }) => [title, body, action]),
    [
      ['Open this file?', 'A program asks SLICC to open “notes.txt” in a new tab', 'Open'],
      ['Save this file?', 'A program asks SLICC to save “notes.txt” on this device', 'Save'],
    ]
  );
  seven.seen.answer = false;
  for (const [flag, what] of [
    ['', 'open'],
    ['-d', 'save'],
  ]) {
    const refused = await ran(kernel, `bash /usr/local/open ${flag} notes.txt`, TERMINAL);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, new RegExp(`the request to ${what} the file was dismissed`));
    assert.match(refused.stderr, /if seven asked, answer in seven's tab/);
  }
  assert.equal(seven.seen.opened.length, 1);
  assert.equal(seven.seen.saved.length, 1);
});

test('a name or type that could mislead is cleaned or refused before anyone is asked', async (t) => {
  const seven = page();
  const kernel = await shell(t, { requests: seven.requests });
  seven.seen.active = false;
  const file = (options) => ran(kernel, ask({ kind: 'open.file', type: 'text/html', ...options }));
  for (const name of [
    '',
    ' ',
    '.',
    '..',
    '../os/index.html',
    'a/b.html',
    'a\nb.html',
    'a\u0000b',
    'a\u2028b',
    '\ud800',
    'x'.repeat(256),
    7,
    undefined,
  ]) {
    const refused = await file({ name });
    assert.notEqual(refused.status, 0, JSON.stringify(name));
    assert.ok(refused.stderr.includes(NOT_NAME), `${JSON.stringify(name)}: ${refused.stderr}`);
  }
  for (const type of ['html', 'text/html\r\nx-evil: 1', 'text/ht ml', '', 7, null]) {
    const refused = await file({ name: 'a.html', type });
    assert.ok(refused.stderr.includes(NOT_TYPE), `${JSON.stringify(type)}: ${refused.stderr}`);
  }
  assert.deepEqual(seven.seen.asked, []);
  const odd = await file({ name: 'report\u202elmth?#%2f\\.exe', type: 'Text/HTML; charset="x"' });
  assert.equal(odd.status, 0, odd.stderr);
  assert.match(seven.seen.asked[0].body, /“reportlmth\?#%2f\\\.exe”/);
  const [url] = seven.seen.opened;
  assert.match(new URL(url).pathname, /^\/__slicc\/shown\/[0-9a-f-]{36}\/[^/]+$/);
  assert.equal(new URL(url).search + new URL(url).hash, '');
  const shown = await fetched([seven.client], url);
  assert.equal(shown.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(shown.body.toString(), 'hello');
});

test('a file that can carry a program is sandboxed whatever its name or type says, and only pictures, text, media and PDFs are shown besides', async (t) => {
  const seven = page();
  const kernel = await shell(t, { requests: seven.requests });
  const show = async (type, bytes) => {
    seven.seen.active = true;
    const said = await ran(kernel, ask({ kind: 'open.file', name: 'f', type }, bytes), TERMINAL);
    if (said.status) return said.stderr;
    const url = seven.seen.opened.at(-1);
    assert.equal(said.stdout, `${url}\n`);
    return (await fetched([seven.client], url)).headers;
  };
  for (const [type, served] of [
    ['text/html', 'text/html; charset=utf-8'],
    ['application/xhtml+xml', 'application/xhtml+xml'],
    ['image/svg+xml', 'image/svg+xml'],
    ['text/xml', 'application/xml'],
    ['application/xml', 'application/xml'],
    ['application/rss+xml', 'application/xml'],
    ['text/javascript', 'text/plain; charset=utf-8'],
    ['application/json', 'text/plain; charset=utf-8'],
    ['image/png', 'image/png'],
    [undefined, 'text/plain; charset=utf-8'],
  ]) {
    const headers = await show(type);
    assert.equal(headers['content-type'], served, type);
    const policy = headers['content-security-policy'];
    assert.match(policy, /^sandbox [a-z -]+; frame-ancestors 'none'$/, type);
    assert.doesNotMatch(policy, /same-origin|top-navigation|escape/, type);
    assert.equal(headers['x-content-type-options'], 'nosniff', type);
    assert.match(headers['permissions-policy'], /camera=\(\).*microphone=\(\)/, type);
  }
  for (const [type, policy] of [
    ['application/pdf', /^script-src 'none'; frame-ancestors 'none'$/],
    ['video/mp4', /^default-src 'none'; media-src 'self';/],
    ['audio/mpeg', /^default-src 'none'; media-src 'self';/],
  ]) {
    const headers = await show(type);
    assert.equal(headers['content-type'], type);
    assert.equal(headers['x-content-type-options'], 'nosniff', type);
    assert.match(headers['content-security-policy'], policy, type);
  }
  for (const [type, bytes] of [
    ['application/zip'],
    ['application/octet-stream'],
    ['text-html/x'],
    [undefined, "printf 'PK\\0\\1'"],
    [undefined, "printf '\\377\\376'"],
  ])
    assert.ok(String(await show(type, bytes)).includes(NOT_SHOWN), `${type} ${bytes}`);
});

test('an address serves its one file only, with ranges for media, until SLICC’s page is gone or newer files take its room', async () => {
  const seven = page({ most: 10 });
  const other = page();
  const pages = [other.client, seven.client];
  const gesture = async () => {};
  const { signal } = new AbortController();
  const show = async (name, type, text) => {
    const body = new Blob([text]).stream();
    const request = { options: { name, type }, stamp: {}, signal, body };
    return (await seven.opens['open.file'](request, { gesture })).trim();
  };
  const video = await show('a.mp4', 'video/mp4', '0123456');
  const part = await fetched(pages, video, { range: 'bytes=2-4' });
  assert.equal(part.status, 206);
  assert.equal(part.headers['content-range'], 'bytes 2-4/7');
  assert.equal(part.body.toString(), '234');

  const gone = async (url, from = pages) => {
    const { status, headers, body } = await fetched(from, url);
    assert.equal(status, 404, url);
    assert.match(headers['content-security-policy'], /^sandbox /);
    assert.equal(body.toString(), 'SLICC isn’t showing this file. Open it from SLICC.\n');
  };
  for (const near of ['b.mp4', '..', '../a.mp4', 'a.mp4/', 'a.mp4/x'])
    await gone(new URL(near, video).href);
  await gone(video, []);
  await gone(video, [other.client]);
  await gone(video, [{ ...seven.client, url: `${ORIGIN}/home/x.html` }]);
  const page2 = await show('b.txt', 'text/plain', '01234');
  await gone(video);
  assert.equal((await fetched(pages, page2)).body.toString(), '01234');
});

test('a file over the limit is refused with the limit, and one whose program stops halfway is never shown', async (t) => {
  const most = 1024 * 1024;
  const seven = page({ most });
  const kernel = await shell(t, { requests: seven.requests });
  await ran(
    kernel,
    `head -c ${most} /dev/zero > fits.bin; head -c ${3 * most} /dev/zero > big.bin`
  );
  const fits = await ran(kernel, 'bash /usr/local/open -d fits.bin', TERMINAL);
  assert.equal(fits.status, 0, fits.stderr);
  assert.equal(seven.seen.saved[0].blob.size, most);
  for (const flag of ['-d', '-t']) {
    const big = await ran(kernel, `bash /usr/local/open ${flag} big.bin`, TERMINAL);
    assert.equal(big.status, 1);
    assert.equal(big.stderr, `open: /home/big.bin: ${tooBig(most)}\n`);
  }
  const header = JSON.stringify({ kind: 'open.file', name: 'half.txt' });
  const stopped = await ran(
    kernel,
    `( exec 3<>/dev/embedder; printf '%s\\nhalf' '${header}' >&3; echo ready >&2; exit 3 ); echo "left $?"`,
    TERMINAL
  );
  assert.match(stopped.stdout, /left 3/, stopped.stderr);
  assert.deepEqual(seven.seen.asked, []);
  assert.deepEqual(seven.seen.opened, []);
  assert.equal(seven.seen.saved.length, 1);
});
