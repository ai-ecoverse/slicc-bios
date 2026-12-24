import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actPackage, agentUp, connectAccount, listsAccount, ready } from './bios.mjs';
import { CANDIDATE } from './candidate.mjs';
import { STEPS, sh } from './candidate-python.mjs';
import { chrome, KEY } from './k4-agent-fixture.mjs';

test(`the agent’s own commands use Python ${CANDIDATE}: -X dev, HTTPS, a venv with pip, and pytest`, {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await page.goto('/#users=enforce');
  await ready(page, ['slicc:/home# ']);
  await agentUp(page);
  const said = await actPackage(page, 'python', 'install', {
    budget: 14 * 60 * 1000,
    stall: 8 * 60 * 1000,
  });
  assert.equal(said, 'ok');
  const script = Object.entries(STEPS)
    .map(([name, step]) => `echo '== ${name}'\n(${step}\n)`)
    .join('\n');
  await page.evaluate(async (script) => {
    const client = await globalThis.sliccKernelClient();
    await client.fs.writeFile('/tmp/python-steps.sh', script);
  }, `${script}\n`);
  await listsAccount(page, 'amazon-bedrock');
  await connectAccount(page, 'amazon-bedrock', KEY);
  await page.evaluate(() => {
    const { agent } = document.querySelector('slicc-app').model;
    document.querySelector('slicc-app').show('chat');
    void agent.send(agent.active(), 'Run the Python script');
  });
  await page
    .within(12 * 60 * 1000, () => {
      const { agent } = document.querySelector('slicc-app').model;
      const id = agent.active();
      return !agent.busy(id) && JSON.stringify(agent.messages(id)).includes('Python came through');
    })
    .catch(async (error) => {
      throw new Error(`${error.message}\n${(await sh(page, 'cat /tmp/python-agent')).out}`);
    });
  const { out } = await sh(page, 'cat /tmp/python-agent; stat -c "by %U" /tmp/python-agent');
  console.log(`candidate: the agent’s run\n${out}`);
  assert.match(out, /== python3 -X dev\n1\n/);
  assert.match(out, /== https\n200 True\n/);
  assert.match(out, /1 failed, 1 passed/);
  assert.match(out, /by cone/);
  assert.deepEqual(page.errors, []);
});
