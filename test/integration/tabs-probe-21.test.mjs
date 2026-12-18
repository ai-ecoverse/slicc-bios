import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot, prompt, run, screen, shows } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch();
after(() => chrome.close());

const resizeBy = (page, cols) =>
  page.evaluate((cols) => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((each) => each.startsWith('terminal:'));
    const term = dock.content(id).screen;
    const before = { cols: term.cols, rows: term.rows };
    if (cols === 0) term.fit();
    else term.resize(term.cols + cols, term.rows);
    return { before, after: { cols: term.cols, rows: term.rows } };
  }, cols);

const count = (text, line) => text.split(line).length - 1;

for (const [name, steps] of [
  ['resize after the line, before Enter', ['echo once-$((20+2))', -20, 0, 'enter']],
  ['resize in the middle of the line', ['echo on', -20, 'ce-$((20+2))', 0, 'enter']],
  ['shrink only, before Enter', ['echo once-$((20+2))', -20, 'enter']],
])
  test(`probe: a resize while a line is typed: ${name}`, async (t) => {
    const page = await chrome.page(t);
    await boot(page);
    await shows(page, prompt);
    await run(page, 'clear');
    const log = [];
    for (const step of steps) {
      if (step === 'enter') await page.enter();
      else if (typeof step === 'number') log.push(await resizeBy(page, step));
      else {
        await page.evaluate(() => {
          const { dock } = document.querySelector('slicc-app');
          const id = dock.api.panels
            .map((panel) => panel.id)
            .findLast((each) => each.startsWith('terminal:'));
          dock.content(id).screen.focus();
        });
        await page.insert(step);
      }
    }
    await shows(page, 'once-22', 30000);
    const text = await screen(page);
    const seen = count(text, 'echo once-$((20+2))');
    console.log(
      `PROBE repro ${name}: ${seen === 1 ? 'clean' : 'garbled'} ${JSON.stringify(log)} ${JSON.stringify(text.replace(/\s+$/, '').slice(-400))}`
    );
    assert.equal(seen, 1, text);
  });
