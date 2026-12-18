import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot, prompt, run, screen, shows } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch();
after(() => chrome.close());

const DELAYS = [0, 1, 3, 6, 10, 20, 40];

test('probe: a line sent in one burst, with the terminal narrowed and widened again right after, as at a takeover', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await shows(page, prompt);
  const results = [];
  for (const delay of DELAYS) {
    const mark = `s${delay}x`;
    const line = `echo ${mark}-$((20+2))`;
    await run(page, 'clear');
    await shows(page, prompt);
    const sizes = await page.evaluate(
      async ([line, delay]) => {
        const { dock } = document.querySelector('slicc-app');
        const id = dock.api.panels
          .map((panel) => panel.id)
          .findLast((each) => each.startsWith('terminal:'));
        const term = dock.content(id).screen;
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const before = { cols: term.cols, rows: term.rows };
        term.send(`${line}\r`);
        if (delay) await wait(delay);
        term.resize(Math.max(20, before.cols - 24), before.rows);
        const narrow = { cols: term.cols, rows: term.rows };
        await wait(550);
        term.fit();
        return { before, narrow, after: { cols: term.cols, rows: term.rows } };
      },
      [line, delay]
    );
    await shows(page, `${mark}-22`, 30000);
    const text = await screen(page);
    const seen = text.split(line).length - 1;
    const tail = text.replace(/\s+$/, '').replace(/ {4,}/g, ' ~ ').slice(-300);
    results.push({ delay, seen, sizes, tail });
    console.log(
      `PROBE burst ${delay} ms: ${seen === 1 ? 'clean' : 'garbled'} ${JSON.stringify(sizes)} ${JSON.stringify(tail)}`
    );
  }
  assert.deepEqual(
    results.filter((one) => one.seen !== 1).map((one) => one.delay),
    [],
    JSON.stringify(results)
  );
});
