import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ready, run, screen, shows } from './bios.mjs';
import { bootIn, chrome, logged, read, rootShell } from './k4-fixture.mjs';

test('an install from before users boots with them, its legacy files locked once, root still reading them', async (t) => {
  const page = await chrome.page(t);
  await bootIn(page, 'off');
  await run(
    page,
    "clear; mkdir -p /home/.pi/agent /scoops/old /home/sprinkles; echo '{\"servers\":{}}' > /home/.pi/agent/mcp.json; echo work > /scoops/old/notes.md; echo '<title>x</title>' > /home/sprinkles/x.shtml; echo mine > /home/notes.txt; chmod 644 /home/.pi/agent/mcp.json /scoops/old/notes.md; echo populated-$((40 + 2))"
  );
  await shows(page, 'populated-42');
  await page.goto('/#users=enforce');
  await ready(page, rootShell);
  const marker = await read(page, 'var/lib/slicc/legacy-locked');
  assert.match(marker, /^\d{4}-\d\d-\d\dT/);
  await run(
    page,
    "clear; sudo -u cone cat /home/.pi/agent/mcp.json; echo mcp=$?; sudo -u cone cat /scoops/old/notes.md; echo scoops=$?; cat /home/.pi/agent/mcp.json /scoops/old/notes.md /home/notes.txt; stat -c '%a %U' /home/.pi/agent/mcp.json /home/notes.txt; echo checked-$((40 + 2))"
  );
  await shows(page, 'checked-42');
  let text = await screen(page);
  assert.match(text, /mcp=1/);
  assert.match(text, /scoops=1/);
  assert.match(text, /Permission denied/);
  assert.match(text, /\{"servers":\{\}\}/);
  assert.match(text, /\swork\s/);
  assert.match(text, /\smine\s/);
  assert.match(text, /600 root/);
  assert.match(text, /644 root/);
  await page.reload();
  await ready(page, rootShell);
  assert.equal(await read(page, 'var/lib/slicc/legacy-locked'), marker);
  await run(page, 'clear; chmod 644 /home/.pi/agent/mcp.json; echo reopened-$((40 + 2))');
  await shows(page, 'reopened-42');
  await page.reload();
  await ready(page, rootShell);
  await run(page, "clear; stat -c '%a' /home/.pi/agent/mcp.json; echo again-$((40 + 2))");
  await shows(page, 'again-42');
  text = await screen(page);
  assert.match(text, /\b644\s/);
  assert.deepEqual(page.errors, []);
});

test('enforce: a cone’s denial is in the log when the page reloads right after it', async (t) => {
  const page = await chrome.page(t);
  await bootIn(page, 'enforce');
  await run(page, 'clear; sudo -u cone cat /root/reloaded; echo tried-$((40 + 2))');
  await shows(page, 'tried-42');
  await page.reload();
  await ready(page, rootShell);
  const [refused] = await logged(page, '/root/reloaded');
  assert.equal(refused.user, 'cone');
  assert.equal(refused.errno, 'EACCES');
  assert.deepEqual(page.errors, []);
});
