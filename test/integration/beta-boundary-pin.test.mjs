import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  AGENT,
  act,
  chrome,
  DEPRECATED,
  installedAgent,
  PINNED,
  pinned,
  releases,
} from './beta-fixture.mjs';
import { agentUp, ready, rowSettled, run, screen, shows } from './bios.mjs';

test('under report, a user’s pnpm pin in /opt/agent that brings an uncertified mcpcat and a certs.json py-six npm deprecates is refused at seven’s next agent update, and seven goes back to its own agent', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  releases.unshift(pinned, DEPRECATED);
  t.after(() => {
    for (const one of [pinned, DEPRECATED])
      if (releases.includes(one)) releases.splice(releases.indexOf(one), 1);
  });
  const page = await chrome.page(t);
  await page.goto('/#users=report');
  await ready(page);
  await agentUp(page);
  await rowSettled(page, 'agent');
  await run(
    page,
    `jq '.dependencies["${AGENT}"] = "${pinned.version}"' /opt/agent/package.json > /tmp/p && cp /tmp/p /opt/agent/package.json; echo "pin-""done-$?"`
  );
  await shows(page, 'pin-done-');
  assert.match(await screen(page), /pin-done-0/);
  const lock = await readFile(
    new URL('../../src/packages/agent/pnpm-lock.yaml', import.meta.url),
    'utf8'
  );
  chrome.overrides.set('/packages/agent/pnpm-lock.yaml', `${lock}\n`);
  t.after(() => chrome.overrides.delete('/packages/agent/pnpm-lock.yaml'));
  await act(page, 'retry');
  await rowSettled(page, 'agent');
  const id = `user:agent:${AGENT}`;
  const own = await page
    .within(
      5 * 60 * 1000,
      (id) =>
        document
          .querySelector('slicc-app')
          .model.updates.userPackages()
          .find((row) => row.id === id && row.error) ?? null,
      id
    )
    .catch(async (error) => {
      const rows = await page.evaluate(() =>
        JSON.stringify(document.querySelector('slicc-app').model.updates.userPackages())
      );
      throw new Error(`the pin was never refused, rows ${rows}: ${error.message}`);
    });
  const certs = JSON.parse(
    await readFile(new URL('../../src/packages/certs.json', import.meta.url), 'utf8')
  );
  assert.ok(
    certs[`${DEPRECATED.name}@${DEPRECATED.version}`],
    'certs.json has the py-six npm now deprecates'
  );
  assert.equal(
    own.error,
    `Needs @ai-ecoverse/mcpcat@0.99.0, ${DEPRECATED.name}@${DEPRECATED.version}, which SLICC hasn't tested. SLICC went back to its own versions.`
  );
  assert.equal(await installedAgent(page), PINNED);
  assert.deepEqual(page.errors, []);
});
