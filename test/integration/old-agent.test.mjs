import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STARTS_FROM } from '../../src/seed/agent.js';
import { AGENT_BUDGET, agentUp, connectAccount, ready } from './bios.mjs';
import {
  agentRow,
  holdTarball,
  installedOld,
  installs,
  KEY,
  NEW_VERSION,
  oneHolder,
  relabelled,
  say,
} from './old-agent-fixture.mjs';

const INSTALLING = ['checking', 'downloading', 'linking'];

test(`an installed agent older than ${STARTS_FROM} that honours held, seven's own repacked as 5.0.3, isn't started at boot: seven installs its agent first with the updating notice, then starts the new one, with no Restart agent to wait for`, {
  timeout: 60 * 60 * 1000,
}, async (t) => {
  const { page, owner } = await installedOld(t, '5.0.3', await relabelled('5.0.3'));
  assert.match(owner, /options\.held/);
  const tarball = holdTarball(NEW_VERSION);
  t.after(tarball.open);
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  const reloaded = Date.now();
  await page.reload();
  await ready(page);
  const installing = await page.within(
    AGENT_BUDGET,
    (states) => {
      const row = document
        .querySelector('slicc-app')
        .model.updates.list()
        .find((item) => item.id === 'agent');
      return states.includes(row?.state) && row;
    },
    INSTALLING
  );
  assert.equal(installing.from, '5.0.3');
  await tarball.asked(AGENT_BUDGET);
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  const shown = await page.within(AGENT_BUDGET, () => {
    const notice = window.installNotice();
    const composer = window.composer();
    return notice && composer && { notice, placeholder: composer.placeholder };
  });
  assert.equal(shown.notice.title, 'SLICC is updating its agent');
  assert.equal(shown.notice.body, `The chat starts once agent ${NEW_VERSION} is installed.`);
  assert.equal(shown.placeholder, 'SLICC is updating its agent.');
  assert.equal(
    await page.evaluate(() => document.querySelector('slicc-app').model.agent.list().length),
    0,
    'an agent listed its cones while seven was still installing the new one'
  );
  tarball.open();

  await agentUp(page, { label: 'agent after 5.0.3' });
  const up = Date.now();
  assert.equal(await page.evaluate(() => window.installedAgent()), NEW_VERSION);
  const rows = await page.evaluate(() => window.agentRows);
  const firstInstall = rows.findIndex(({ state }) => INSTALLING.includes(state));
  const firstStart = rows.findIndex(({ state }) => state === 'starting');
  assert.ok(firstInstall >= 0, JSON.stringify(rows));
  assert.ok(
    firstStart === -1 || firstStart > firstInstall,
    `the agent row said starting before seven installed the new agent: ${JSON.stringify(rows)}`
  );
  const row = await page.evaluate(agentRow);
  assert.equal(row.actions.includes('restart-agent'), false, JSON.stringify(row));
  assert.deepEqual([row.from, row.to], [NEW_VERSION, NEW_VERSION]);
  assert.equal(await page.evaluate(() => window.noticeSeen), true);
  const { started, done } = await installs(page, '5.0.3');
  await oneHolder(page);
  await page.until(() => window.installNotice() === null);
  await connectAccount(page, 'amazon-bedrock', KEY);
  await say(page, 'Say hello');
  t.diagnostic(
    `agent 5.0.3 → ${NEW_VERSION}: the chat waited ${up - reloaded} ms after the reload, the install took ${(done ?? up) - started} ms`
  );
  assert.deepEqual(page.errors, []);
});
