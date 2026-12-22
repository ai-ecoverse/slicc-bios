import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, connectAccount, listsAccount, ready, toolsSettled } from './bios.mjs';
import {
  chrome,
  dreamt,
  FILED,
  FOLDER_KB,
  finish,
  HARBOR,
  HARBOR_SEALED,
  HOME_KB,
  helpers,
  KEY,
  keyOf,
} from './dreams-agent-fixture.mjs';

const SETTINGS = JSON.stringify({
  memory: { extract: false },
  compaction: { idleMinutes: 0 },
  dream: {
    idleMinutes: 0,
    memory: false,
    bundles: [HOME_KB, FOLDER_KB],
    allow: { commands: ['id', 'printenv', 'tee', 'curl'] },
  },
});

const FNOX = `default_provider = "seven"\n\n[providers.seven]\ntype = "sealed"\n\n[secrets]\nHARBOR_TOKEN = { provider = "seven", value = "${HARBOR_SEALED}" }\n`;

const sh = (page, command, options) =>
  page.evaluate((command, options) => window.sh(command, options), command, options);

async function done(page, command, options) {
  const ran = await sh(page, command, options);
  assert.equal(ran.status, 0, `${command}: ${ran.stderr}`);
  return ran.stdout;
}

const write = (page, path, text) =>
  done(page, `mkdir -p "$(dirname ${path})" && printf '%s' "$TEXT" > ${path}`, {
    env: { TEXT: text },
  });

const groupsOf = (page, user) => page.evaluate((user) => window.groupsOf(user), user);

const ended = (page, root) =>
  page
    .within(
      10 * 60 * 1000,
      async (root) => {
        const { stdout } = await window.sh('memory dreams');
        const line = stdout.split('\n').find((line) => line.includes(`\tkb ${root}\t`));
        return line && !/^(queued|running)\t/.test(line) && line;
      },
      root
    )
    .catch(async (error) => {
      const { stdout, stderr } = await sh(page, 'memory dreams');
      throw new Error(`${error.message}\nthe dream over ${root} didn't end:\n${stdout}${stderr}`);
    });

test('two real knowledge-base dreams, over a bundle in the cone’s home and over a mounted folder, file into their bundles as users with no privilege: no sudo, device or cone group before, during and after them or after a reload, no write to the folder or the home, no secret and no sudo', {
  timeout: 35 * 60 * 1000,
}, async (t) => {
  chrome.vault.set({
    records: [
      {
        kind: 'secret',
        name: 'HARBOR_TOKEN',
        value: HARBOR,
        source: 'settings',
        placeholder: HARBOR_SEALED,
        exec: 'shell',
      },
    ],
    version: 1,
  });
  t.after(() => chrome.vault.set({ secrets: [] }));
  const page = await chrome.page(t);
  await page.init(helpers);
  await page.goto(`/#${new URLSearchParams({ users: 'enforce' })}`);
  await ready(page, ['slicc:/home# '], { tools: 'first' });
  await write(page, '/etc/slicc/agent/settings.json', SETTINGS);
  await write(page, '/etc/fnox/config.toml', FNOX);
  assert.equal(
    await page.evaluate(() => document.querySelector('slicc-app').model.files.mountFolder()),
    '/mnt/picked'
  );
  for (const root of [HOME_KB, FOLDER_KB])
    await done(page, `mkdir -p ${root} && echo old > ${root}/old.md`, { user: 'cone' });
  await agentUp(page);
  await listsAccount(page, 'amazon-bedrock');
  await connectAccount(page, 'amazon-bedrock', KEY);
  await page.evaluate(() => {
    const { approvals } = document.querySelector('slicc-app').model;
    approvals.on('approvals', (list) => window.asked.push(...list.map((item) => item.command)));
  });
  const cone = await groupsOf(page, 'cone');
  assert.ok(cone.includes('sudo') && cone.includes('dialout'), cone.join());

  const users = [HOME_KB, FOLDER_KB].map((root) => `dream-${keyOf(root)}`);
  const queued = await done(page, 'memory dream', { user: 'cone' });
  assert.match(queued, /queued/);
  for (const root of [HOME_KB, FOLDER_KB]) {
    const user = `dream-${keyOf(root)}`;
    const agentId = `dream:${keyOf(root)}`;
    const end = ended(page, root);
    end.catch(() => {});
    const { read, output, early } = await Promise.race([
      dreamt(root),
      end.then((line) => ({ early: line })),
    ]);
    assert.equal(early, undefined);
    assert.match(read, /^old\n/, root);
    const [who, groups, secret] = output.split('\n').map((line) => line.trim());
    assert.equal(who, user, output);
    assert.equal(groups, `${user} users`, output);
    assert.equal(secret, String(HARBOR_SEALED.length + 1), output);
    assert.match(output, /: SLICC refuses HTTP requests from a knowledge-base dream$/m);
    assert.match(output, /tee: \/mnt\/picked\/planted\.md: Permission denied/);
    assert.match(output, /tee: \/home\/cone\/planted\.md: Permission denied/);

    assert.deepEqual(await groupsOf(page, user), ['users']);
    const as = (user, agentId, command) =>
      page.evaluate((...asked) => window.shAs(...asked), user, agentId, command);
    for (const path of ['/mnt/picked/by-user.md', `${FOLDER_KB}/old.md`, '/home/cone/by-user.md'])
      assert.match(
        (await as(user, agentId, `echo x > ${path}`)).stderr,
        /Permission denied/,
        `${user} wrote ${path}`
      );
    assert.deepEqual(await as(user, agentId, 'sudo id -u'), {
      status: 1,
      stdout: '',
      stderr: `sudo: ${user} is not allowed to run id -u as root\n`,
    });
    const browser = await as(user, agentId, 'curl -sS http://127.0.0.1:9222/json/list');
    assert.match(browser.stdout, /a knowledge-base dream can't drive a browser/);
    const reader = await page.evaluate(
      (...asked) => window.readsAs(...asked),
      `${agentId}:reads`,
      `${root}/old.md`
    );
    assert.deepEqual(reader, {
      text: 'old\n',
      ran: `EPERM bios refuses ${agentId}:reads anything but reading files`,
    });

    finish(root);
    assert.match(await end, new RegExp(`^done\t.*\t${FILED}$`));
    assert.equal(
      await done(page, `cat ${root}/new.md && stat -c %U ${root}/new.md`),
      'new\ncone\n'
    );
    assert.deepEqual(await groupsOf(page, user), ['users']);
  }
  assert.deepEqual(await groupsOf(page, 'cone'), cone);
  await toolsSettled(page);
  const drive = await page.evaluate(
    (...asked) => window.shAs(...asked),
    users[0],
    users[0].replace('-', ':'),
    'mkdir ~/drive && mount -t fsa none ~/drive'
  );
  assert.match(drive.stderr, /^mount: .*Operation not permitted/);
  assert.deepEqual(
    await page.evaluate(() => document.querySelector('slicc-app').model.files.needsFolder()),
    []
  );
  assert.deepEqual(await page.evaluate(() => window.asked), []);
  const uids = await done(page, `id -u ${users.join(' ')}`);
  const handed = chrome.vault.log.filter(({ op }) => op === 'materialized').map(({ uid }) => uid);
  for (const uid of uids.trim().split('\n'))
    assert.ok(!handed.includes(Number(uid)), `the vault answered uid ${uid}: ${handed}`);
  const planted = await done(page, 'ls /mnt/picked /home/cone');
  assert.doesNotMatch(planted, /planted\.md|by-user\.md/);

  await done(
    page,
    `sed -i -E '/^(cone|sudo|dialout):/s/$/,${users.join()}/; s/:,/:/' /etc/group && grep -c '${users[0]},${users[1]}' /etc/group`
  );
  assert.deepEqual(await groupsOf(page, users[0]), ['cone', 'dialout', 'sudo', 'users']);
  await page.reload();
  await ready(page, ['slicc:/home# '], { tools: 'first' });
  for (const user of users) assert.deepEqual(await groupsOf(page, user), ['users']);
  assert.deepEqual(await groupsOf(page, 'cone'), cone);
  assert.deepEqual(page.errors, []);
});
