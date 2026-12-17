import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run, screen, shows } from './bios.mjs';
import { bootIn, chrome, decide, read } from './k4-fixture.mjs';

test('enforce: a cone’s Python finds what /opt/slicc/python lists, in a login shell and through sudo', async (t) => {
  const page = await chrome.page(t);
  await bootIn(page, 'enforce');
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.updates.packages()
      .some((item) => item.id === 'python')
  );
  await page.evaluate(() => {
    window.installed = document
      .querySelector('slicc-app')
      .model.updates.actPackage('python', 'install')
      .then(
        () => 'ok',
        (error) => error.message
      );
    window.installed.then((result) => {
      window.result = result;
    });
  });
  assert.equal(await page.within(10 * 60 * 1000, () => window.result), 'ok');
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const put = async (path, data) => {
      const names = path.split('/');
      const name = names.pop();
      let dir = root;
      for (const part of names) dir = await dir.getDirectoryHandle(part, { create: true });
      const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await writable.write(data);
      await writable.close();
    };
    await put('opt/slicc/probe/sliccprobe.py', 'ok = 42\n');
    await put('opt/slicc/python/slicc-probe.pth', '/opt/slicc/probe\n');
    await put(
      'opt/slicc/python/sitecustomize.py',
      "import site\n\nsite.addsitedir('/opt/slicc/python')\n"
    );
  });
  await run(
    page,
    `clear; sudo -u cone python3 -c "import sliccprobe; print('cone', sliccprobe.ok)"`
  );
  await shows(page, 'cone 42', 5 * 60 * 1000);
  await run(
    page,
    "clear; sudo -u cone bash -c 'pip --version && pip3 --version' | grep -c '^pip ' | sed 's/^/pips-/'"
  );
  await shows(page, 'pips-2', 5 * 60 * 1000);
  await run(
    page,
    `clear; sudo -u cone bash -lc 'python3 -c "import sliccprobe; print(\\"login\\", sliccprobe.ok)"'`
  );
  await shows(page, 'login 42', 5 * 60 * 1000);
  await run(
    page,
    `clear; sudo -u cone sudo python3 -c "import sliccprobe; print('sudo', sliccprobe.ok)"`
  );
  await decide(page, 'once');
  await shows(page, 'sudo 42', 5 * 60 * 1000);
  assert.deepEqual(page.errors, []);
});

test('enforce: pnpm’s shims run, and a 0644 file doesn’t', async (t) => {
  const page = await chrome.page(t);
  await bootIn(page, 'enforce');
  const kernel = JSON.parse(
    await read(page, 'node_modules/@ai-ecoverse/slicc-kernel/package.json')
  );
  if (!kernel.exports?.['./meta']) {
    t.skip(`slicc-kernel ${kernel.version} has no /meta`);
    return;
  }
  await run(
    page,
    "clear; i --help > /dev/null 2>&1; echo i=$?; npm --version > /dev/null 2>&1; echo npm=$?; npx --version > /dev/null 2>&1; echo npx=$?; printf 'echo ran\\n' > /tmp/plain; chmod 644 /tmp/plain; sudo -u cone bash -c /tmp/plain; echo plain=$?; echo shims-$((40 + 2))"
  );
  await shows(page, 'shims-42', 5 * 60 * 1000);
  const text = await screen(page);
  assert.match(text, /i=0/);
  assert.match(text, /npm=0/);
  assert.match(text, /npx=0/);
  assert.match(text, /plain=126/);
  assert.deepEqual(page.errors, []);
});
