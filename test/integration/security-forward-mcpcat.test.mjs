import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actPackage } from './bios.mjs';
import {
  bearer,
  HOST,
  MCP,
  named,
  ORDINARY,
  opened,
  pageOp,
  record,
  SCRUBBED,
  shell,
  upstream,
} from './security-forward-fixture.mjs';

test('root mcpcat started by the cone’s sudo uses the owner’s Settings sign-in from the agent’s mcp.json, and while a policy file is missing the vault decides: MCP goes on for root, a secret is refused as paused, and a scoop’s call to the registered server, which carries no sign-in, is refused as paused', {
  timeout: 900000,
}, async (t) => {
  const page = await opened(t);
  const { placeholder } = await record(page, 'BB_SIGN_IN', MCP, { kind: 'mcp', server: 'BB' });
  await page.evaluate(
    (url) =>
      document
        .querySelector('slicc-app')
        .model.vault.endpoints({ add: { mcp: [{ server: 'BB', url }] } }),
    `${HOST}mcp`
  );
  await page.within(60000, () =>
    document
      .querySelector('slicc-app')
      .model.updates.packages()
      .some((item) => item.id === 'mcpcat' && item.state === 'available')
  );
  assert.equal(await actPackage(page, 'mcpcat', 'install'), 'ok');
  const setup = await shell(
    page,
    `mkdir -p /etc/slicc/agent /etc/sudoers.d && printf '%s' '{"mcpServers":{"BB":{"url":"${HOST}mcp"}}}' > /etc/slicc/agent/mcp.json && echo 'NOPASSWD cone Cmnd *' > /etc/sudoers.d/cone-mcpcat`
  );
  assert.equal(setup.status, 0, setup.stderr);
  const cone = (command) =>
    page.evaluate(async (command) => {
      const client = await globalThis.sliccKernelClient();
      try {
        return await client.run(['bash', '-c', command], {
          cwd: '/home/cone',
          user: 'cone',
          tag: '{"kind":"agent","agentId":"cone:cone"}',
          env: { PI_CODING_AGENT_DIR: '/etc/slicc/agent' },
        });
      } finally {
        await client.close();
      }
    }, command);
  const sudo = 'sudo -n env PI_CODING_AGENT_DIR=/etc/slicc/agent mcpcat';
  const list = await cone(`${sudo} list`);
  assert.match(list.stdout, /^BB\s+http\s+\S+\s+\(\/etc\/slicc\/agent\/mcp\.json\)$/m);
  const before = upstream.requests.length;
  const tools = await cone(`${sudo} tools BB`);
  const shown = `${tools.stdout}${tools.stderr}`;
  assert.equal(tools.status, 0, shown);
  assert.match(tools.stdout, /\(no tools\)/);
  assert.equal(shown.includes(MCP), false);
  assert.equal(shown.includes(placeholder), false);
  const sent = upstream.requests.slice(before);
  assert.ok(sent.length > 0);
  assert.ok(sent.every((item) => bearer(item) === `Bearer ${MCP}`));
  const { placeholder: secret } = await record(page, 'PAUSED_TOKEN', ORDINARY);
  const removed = await shell(page, 'rm /etc/slicc/secrets-policy.toml');
  assert.equal(removed.status, 0, removed.stderr);
  await page.within(60000, () =>
    (document.querySelector('slicc-app').model.vault.status()?.policy ?? []).some(
      (file) =>
        file.path === '/etc/slicc/secrets-policy.toml' &&
        file.absent === true &&
        file.paused === true
    )
  );
  const pausedBefore = upstream.requests.length;
  const paused = await cone(`${sudo} tools BB`);
  const went = `${paused.stdout}${paused.stderr}`;
  assert.equal(paused.status, 0, went);
  assert.match(paused.stdout, /\(no tools\)/);
  assert.equal(went.includes(MCP), false);
  const mcpSent = upstream.requests.slice(pausedBefore);
  assert.ok(mcpSent.length > 0);
  assert.ok(mcpSent.every((item) => bearer(item) === `Bearer ${MCP}`));
  const refusedBefore = upstream.requests.length;
  const refused = await shell(
    page,
    `curl -sS -H "Authorization: Bearer $PAUSED_TOKEN" '${HOST}ordinary'`,
    { PAUSED_TOKEN: secret }
  );
  const said = `${refused.stdout}${refused.stderr}`;
  assert.match(said, /refused \(policy-paused\)/);
  assert.equal(said.includes(ORDINARY), false);
  assert.equal(upstream.requests.length, refusedBefore);
  await page.evaluate(() => globalThis.sliccAgentSource().users.add({ name: 'scoop-probe' }));
  const scoop = (command, env = {}) =>
    page.evaluate(
      async ({ command, env }) => {
        const client = await globalThis
          .sliccAgentSource()
          .client({ user: 'scoop-probe', agentId: 'scoop:probe' });
        try {
          return await client.run(['bash', '-c', command], {
            cwd: '/tmp',
            env: { PI_CODING_AGENT_DIR: '/etc/slicc/agent', ...env },
          });
        } finally {
          await client.close();
        }
      },
      { command, env }
    );
  const scoopBefore = upstream.requests.length;
  const theirs = await scoop('id -un; mcpcat tools BB');
  const told = `${theirs.stdout}${theirs.stderr}`;
  assert.match(theirs.stdout, /^scoop-probe$/m);
  assert.notEqual(theirs.status, 0, told);
  assert.equal(told.includes(MCP), false);
  assert.equal(told.includes(placeholder), false);
  const bare = await scoop(`curl -sS '${HOST}mcp'`);
  const answered = `${bare.stdout}${bare.stderr}`;
  assert.match(answered, /refused \(policy-paused\)/);
  assert.equal(answered.includes(MCP), false);
  assert.equal(answered.includes(placeholder), false);
  assert.deepEqual(
    upstream.requests.slice(scoopBefore),
    [],
    'a scoop’s call to the registered server went out while the policy is paused'
  );
});

test('with the real vault offering mcpScrub 2 and mcpClassify 1, a root curl without a placeholder is classified by its destination alone: to a registered MCP server it then goes to forward and out scrubbed both ways and audited, to a URL near it or elsewhere it goes out as it was with nothing more asked, and an M-SEARCH is unmatched elsewhere and refused as request-invalid on the server', {
  timeout: 900000,
}, async (t) => {
  const page = await opened(t, { calls: true });
  assert.deepEqual(
    await page.evaluate(() => {
      const { mcpScrub, mcpClassify } =
        document.querySelector('slicc-app').model.vault.status()?.capabilities ?? {};
      return { mcpScrub, mcpClassify };
    }),
    { mcpScrub: 2, mcpClassify: 1 }
  );
  const asked = async (from) =>
    (await page.evaluate(() => globalThis.sliccVaultCalls))
      .filter((item) => item.host === new URL(HOST).host)
      .slice(from);
  const DESTINATION = 'id,op,url,v';
  const { placeholder } = await record(page, 'SCRUB_VALUE', SCRUBBED);
  await page.evaluate(
    (url) =>
      document
        .querySelector('slicc-app')
        .model.vault.endpoints({ add: { mcp: [{ server: 'scrub', url }] } }),
    `${HOST}scrub`
  );
  const content = JSON.stringify({ jsonrpc: '2.0', id: 1, params: { value: SCRUBBED } });
  await page.evaluate(async (content) => {
    const client = await globalThis.sliccKernelClient();
    try {
      await client.fs.writeFile('/tmp/scrub-body.json', content);
    } finally {
      await client.close();
    }
  }, content);
  const audited = async () =>
    (await pageOp(page, 'audit', { limit: 1000 })).audit.filter(
      (entry) => entry.type === 'mcp' && entry.scrubOnly === true
    );
  const auditBefore = (await audited()).length;
  const before = upstream.requests.length;
  const callsBefore = (await asked(0)).length;
  const scrubbed = await shell(
    page,
    `curl -sS --fail-with-body -H 'X-Echo-Value: ${SCRUBBED}' -H 'Content-Type: application/json' --data-binary @/tmp/scrub-body.json '${HOST}scrub/call?q=synthetic-query'`
  );
  const said = `${scrubbed.stdout}${scrubbed.stderr}`;
  assert.equal(scrubbed.status, 0, said);
  const sent = upstream.requests.slice(before);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, 'POST');
  assert.equal(sent[0].url, `${HOST}scrub/call?q=synthetic-query`);
  assert.equal(named(sent[0], 'x-echo-value'), placeholder);
  assert.deepEqual(JSON.parse(sent[0].body), {
    jsonrpc: '2.0',
    id: 1,
    params: { value: placeholder },
  });
  assert.equal(bearer(sent[0]), undefined);
  assert.equal(JSON.stringify(sent).includes(SCRUBBED), false);
  assert.equal(said.includes(SCRUBBED), false);
  assert.deepEqual(JSON.parse(scrubbed.stdout), { echo: placeholder, header: placeholder });
  assert.deepEqual(
    (await asked(callsBefore)).map(({ op, keys, path, query, headers, body }) => [
      op,
      op === 'classify' ? keys : headers,
      path,
      query,
      body,
    ]),
    [
      ['classify', DESTINATION, '/scrub/call', false, false],
      ['forward', true, '/scrub/call', true, false],
      ['forward', true, '/scrub/call', true, true],
    ]
  );
  const entries = await audited();
  assert.equal(entries.length, auditBefore + 1);
  const entry = entries.find((item) => item.server === 'scrub');
  assert.equal(entry.uid, 0);
  assert.equal(JSON.stringify(entries).includes(SCRUBBED), false);
  assert.equal(JSON.stringify(entries).includes('synthetic-query'), false);
  for (const path of ['plain/call?q=synthetic-query', 'SCRUB/call?q=synthetic-query']) {
    const plainBefore = upstream.requests.length;
    const plainCalls = (await asked(0)).length;
    const plain = await shell(
      page,
      `curl -sS --fail-with-body -H 'X-Echo-Value: ${SCRUBBED}' '${HOST}${path}'`
    );
    assert.equal(plain.status, 0, `${plain.stdout}${plain.stderr}`);
    const went = upstream.requests.slice(plainBefore);
    assert.equal(went.length, 1);
    assert.equal(went[0].url, `${HOST}${path}`);
    assert.equal(named(went[0], 'x-echo-value'), SCRUBBED);
    assert.deepEqual(JSON.parse(plain.stdout), { echo: SCRUBBED, header: SCRUBBED });
    assert.deepEqual(
      (await asked(plainCalls)).map(({ op, keys, path, query }) => [op, keys, path, query]),
      [['classify', DESTINATION, `/${path.split('?')[0]}`, false]]
    );
  }
  const searchBefore = upstream.requests.length;
  const searchCalls = (await asked(0)).length;
  const search = await shell(page, `curl -sS --fail-with-body -X M-SEARCH '${HOST}plain/search'`);
  assert.equal(search.status, 0, `${search.stdout}${search.stderr}`);
  assert.deepEqual(
    upstream.requests.slice(searchBefore).map((item) => [item.method, item.url]),
    [['M-SEARCH', `${HOST}plain/search`]]
  );
  const invalid = await shell(page, `curl -sS -X M-SEARCH '${HOST}scrub/search'`);
  assert.match(`${invalid.stdout}${invalid.stderr}`, /refused \(request-invalid\)/);
  assert.equal(upstream.requests.length, searchBefore + 1);
  assert.deepEqual(
    (await asked(searchCalls)).map(({ op, path }) => [op, path]),
    [
      ['classify', '/plain/search'],
      ['classify', '/scrub/search'],
      ['forward', '/scrub/search'],
    ]
  );
  assert.equal((await audited()).length, auditBefore + 1);
});
