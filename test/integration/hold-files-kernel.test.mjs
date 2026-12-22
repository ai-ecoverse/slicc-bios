import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ready, shows } from './bios.mjs';
import { launch } from './chrome.mjs';
import { FILE, read, says, writing } from './hold-files-fixture.mjs';

const chrome = await launch({ tools: false, timeout: 120000 });
after(() => chrome.close());

const asks = () => {
  window.asked = [];
  const { request } = LockManager.prototype;
  LockManager.prototype.request = function (name, ...rest) {
    if (name.includes('#asker:')) window.asked.push(decodeURIComponent(name.split(':').at(-1)));
    return request.call(this, name, ...rest);
  };
};

const save = (page, text) =>
  page.evaluate(
    (path, text) =>
      document
        .querySelector('slicc-app')
        .model.files.write(path, text)
        .then(
          () => window.asked.splice(0),
          (error) => `${error.name}: ${error.message}`
        ),
    FILE,
    text
  );

async function open(page) {
  await page.init(asks);
  await page.goto('/');
  await ready(page);
}

const role = (page, wanted) =>
  page.within(
    60000,
    (wanted) => document.querySelector('slicc-app').model.tabs?.state().role === wanted,
    wanted
  );

async function savedWhileOpen(page, tab) {
  await writing(page, `${tab}-one`);
  assert.deepEqual(await save(page, 'saved\n'), [FILE], 'Save asks the open tabs for the file');
  assert.equal(await read(page, FILE), 'saved\n');
  await says(page, 'echo late >&3 ||', `${tab}-refused`);
  await shows(page, 'Stale file handle');
  assert.equal(await read(page, FILE), 'saved\n');
}

test('Save in Files on a file a shell has open for writing goes through although the kernel holds it, and the shell’s next write fails as a stale file; once a shell has closed its file, Save asks for nothing; both also hold in a second tab whose kernel took over', {
  timeout: 15 * 60 * 1000,
}, async (t) => {
  const first = await chrome.page(t);
  await open(first);
  await savedWhileOpen(first, 'first');

  await writing(first, 'two');
  assert.equal(await read(first, FILE), 'saved\ntwo\n');
  await says(first, 'exec 3>&- && cat ~/held.txt &&', 'closed');
  assert.deepEqual(await save(first, 'saved again\n'), [], 'Save asks for nothing');
  assert.equal(await read(first, FILE), 'saved again\n');

  const second = await first.tab();
  await open(second);
  await role(second, 'follower');
  await first.close();
  await role(second, 'owner');
  await savedWhileOpen(second, 'second');
  assert.deepEqual(second.errors, []);
});
