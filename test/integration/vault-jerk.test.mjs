import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, run, shows } from './bios.mjs';
import { attach } from './cli.mjs';
import { chrome, cli, fake, logged, native, override } from './vault-fixture.mjs';

test('a jerk sign-in cancelled while the linked computer doesn’t answer leaves no jerk running there', {
  skip: !cli,
}, async (t) => {
  const { chmod, mkdtemp, writeFile } = await import('node:fs/promises');
  const { existsSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createInterface } = await import('node:readline');
  const dir = await mkdtemp(join(tmpdir(), 'vault-jerk-'));
  await writeFile(
    join(dir, 'jerk'),
    `#!/bin/sh\ncase "$1" in --version) echo "jerk 99.0.0"; exit 0;; esac\nif [ "$2" = create ]; then touch "${dir}/started"; sleep 6; touch "${dir}/finished"; echo '{"exit":0,"message":"signed in"}'; exit 0; fi\necho '{"exit":0,"items":[]}'\n`
  );
  await chmod(join(dir, 'jerk'), 0o755);
  fake.set({ locked: false, secrets: [] });
  const page = await chrome.page(t);
  await page.init(override(fake.origin));
  await boot(page);
  await page.until(
    () => document.querySelector('slicc-app').model.vault?.availability() === 'ready'
  );
  const said = [];
  const node = attach(native, ['--signal', 'stdio', '--name', 'jerk-node', '--no-kernel'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
  });
  t.after(() => {
    node.kill('SIGCONT');
    node.kill();
  });
  createInterface({ input: node.stderr }).on('line', (line) => said.push(line));
  await page.expose('sliccLinkSend', (message) => node.stdin.write(`${JSON.stringify(message)}\n`));
  createInterface({ input: node.stdout }).on('line', (line) =>
    page.evaluate((line) => globalThis.sliccLinkReceive(line), line).catch(() => {})
  );
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.network.status()
      .links?.devices.some((device) => device.state === 'connected')
  );
  assert.ok(
    await logged(() => said.some((line) => /jerk: offering slicc-jerk 99\.0\.0/.test(line))),
    said.join('\n')
  );
  node.kill('SIGSTOP');
  await run(
    page,
    `exec 3<>/dev/sealed; printf '{"v":1,"op":"request","kind":"jerk","jop":"create","provider":"github"}' >&3; R=$(cat <&3); exec 3>&-; echo "ASKED $R"`
  );
  await shows(page, 'ASKED {');
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await run(
    page,
    `exec 3<>/dev/sealed; printf '{"v":1,"op":"cancel","id":"req-1"}' >&3; R=$(cat <&3); exec 3>&-; echo "CANCELLED $R"`
  );
  await shows(page, 'CANCELLED {');
  await new Promise((resolve) => setTimeout(resolve, 1500));
  node.kill('SIGCONT');
  await new Promise((resolve) => setTimeout(resolve, 10000));
  assert.equal(
    existsSync(join(dir, 'finished')),
    false,
    'jerk kept running on the linked computer after the cancel'
  );
  assert.equal(
    fake.log.some((entry) => entry.op === 'answered' && entry.request === 'req-1'),
    false
  );
  assert.deepEqual(page.errors, []);
});

test('jerk status counts a usable MCP record only for mcp:<its exact server>; every other provider answers no token, and a kernel program reads that back', async (t) => {
  t.after(() => fake.set({ secrets: [] }));
  fake.set({
    locked: false,
    records: [
      {
        kind: 'mcp',
        name: 'HARBOR_MCP_TOKEN',
        value: 'harbor-token-value',
        source: 'settings',
        placeholder: 'fnox_proxy_000000000000000000000b01',
        server: 'harbor',
      },
    ],
    version: 1,
  });
  const page = await chrome.page(t);
  await page.init(override(fake.origin));
  await boot(page);
  await page.until(
    () => document.querySelector('slicc-app').model.vault?.availability() === 'ready'
  );
  const sealed = async (mark, body) => {
    await run(
      page,
      `exec 3<>/dev/sealed; printf '${JSON.stringify(body)}' >&3; R=$(cat <&3); exec 3>&-; echo "${mark} $R"`
    );
    await shows(page, `${mark} {`);
  };
  const ask = async (provider) => {
    const before = fake.log.length;
    await sealed(`ASKED ${provider}`, {
      v: 1,
      op: 'request',
      kind: 'jerk',
      jop: 'status',
      provider,
    });
    const answer = await logged(() =>
      fake.log.slice(before).find((entry) => entry.op === 'answered')
    );
    assert.ok(answer, `no answer for ${provider}: ${JSON.stringify(fake.log.slice(before))}`);
    assert.equal(answer.state, 'done');
    await sealed(`READ ${answer.request}`, { v: 1, op: 'status', id: answer.request });
    await shows(
      page,
      `READ ${answer.request} {"v":1,"kind":"jerk","state":"done","exit":${answer.fields.exit}`
    );
    return answer.fields;
  };
  const none = (provider) => ({
    exit: 3,
    message: `no token for ${provider} in SLICC's vault: run jerk ${provider} create`,
  });
  assert.deepEqual(await ask('mcp:harbor'), { exit: 0 });
  for (const provider of ['mcp:tide', 'mcp:harbor-north', 'mcp:harbo', 'harbor'])
    assert.deepEqual(await ask(provider), none(provider));
  assert.deepEqual(page.errors, []);
});
