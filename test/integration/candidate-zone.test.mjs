import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  agentUp,
  connectAccount,
  listsAccount,
  ready,
  run,
  screen,
  shows,
  toolsSettled,
} from './bios.mjs';
import { CANDIDATE } from './candidate.mjs';
import { HERE, SCRIPT, said, WANTED } from './candidate-zone.mjs';
import { chrome, KEY } from './k4-agent-fixture.mjs';

const write = (page, path, text) =>
  page.evaluate(
    async ([path, text]) => {
      const client = await globalThis.sliccKernelClient();
      await client.fs.writeFile(path, text);
    },
    [path, text]
  );

const read = (page, path) =>
  page.evaluate(async (path) => {
    const client = await globalThis.sliccKernelClient();
    return (await client.fs.readText(path)).trimEnd().split('\n');
  }, path);

async function typed(page, command, mark) {
  await run(page, `clear; ${command}; echo ${mark}-$((40 + 2))`);
  await shows(page, `${mark}-42`, 120000);
  return screen(page);
}

test(`bash ${CANDIDATE} shows the browser’s time zone in root’s terminal, a cone’s shell and the agent’s commands`, {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.send('Emulation.setTimezoneOverride', { timezoneId: HERE });
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await page.goto('/#users=enforce');
  await ready(page, ['slicc:/home# '], { tools: false });
  const early = await typed(
    page,
    `printf 'early=%(%Z)T\\n' 86400; ls -d /usr/share/zoneinfo/. ; readlink /etc/localtime; echo "tz=$TZ"`,
    'early'
  );
  console.log(`candidate: zone, root’s terminal before the tools\n${early}`);
  await toolsSettled(page);
  const same = await typed(page, `printf 'same=%(%Z)T\\n' 86400`, 'same');
  console.log(`candidate: zone, the same terminal after the tools\n${same}`);
  await agentUp(page);
  await write(page, '/tmp/zone-probe.sh', `${SCRIPT}\n`);
  await typed(page, 'bash /tmp/zone-probe.sh > /tmp/zone-root 2>&1', 'root');
  await typed(
    page,
    'sudo -u cone env HOME=/home/cone bash /tmp/zone-probe.sh > /tmp/zone-cone 2>&1',
    'cone'
  );
  const seen = {
    root: await read(page, '/tmp/zone-root'),
    cone: await read(page, '/tmp/zone-cone'),
  };
  await typed(
    page,
    "PS1='<\\t \\D{%H:%M %Z}>'; date '+now=%H:%M'; HISTTIMEFORMAT='%H:%M %Z '; history 2 | sed 's/^/h: /'",
    'history'
  );
  const shown = await shows(page, '<', 60000).then(() => screen(page));
  console.log(`candidate: zone, prompt and history in root’s terminal\n${shown}`);
  await listsAccount(page, 'amazon-bedrock');
  await connectAccount(page, 'amazon-bedrock', KEY);
  await page.evaluate(() => {
    const { agent } = document.querySelector('slicc-app').model;
    document.querySelector('slicc-app').show('chat');
    void agent.send(agent.active(), 'Tell the zone');
  });
  await page
    .within(5 * 60 * 1000, () => {
      const { agent } = document.querySelector('slicc-app').model;
      const id = agent.active();
      return (
        !agent.busy(id) && JSON.stringify(agent.messages(id)).includes('The zone came through')
      );
    })
    .catch(async (error) => {
      const messages = await page.evaluate(() => {
        const { agent } = document.querySelector('slicc-app').model;
        return JSON.stringify(agent.messages(agent.active())).slice(-2000);
      });
      throw new Error(`the agent never told the zone: ${error.message}\n${messages}`);
    });
  seen.agent = await read(page, '/tmp/zone-agent');
  for (const [who, lines] of Object.entries(seen))
    console.log(`candidate: zone, ${who} (Chrome)\n${said(lines)}`);
  assert.deepEqual(seen, { root: WANTED, cone: WANTED, agent: WANTED });
  assert.match(shown, /<\d\d:\d\d:\d\d \d\d:\d\d JST>/);
  assert.match(shown, /h: +\d+ +\d\d:\d\d JST /);
});
