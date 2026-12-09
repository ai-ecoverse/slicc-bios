import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import manifest from '../../package.json' with { type: 'json' };
import { actPackage } from './bios.mjs';
import { launch } from './chrome.mjs';
import { fakeLlm } from './fake-llm.mjs';
import { policySeeded } from './policy-seeded.mjs';
import { realVault } from './real-vault.mjs';

const HOST = 'https://forward.example.test/';
const ORDINARY = 'synthetic-ordinary-credential-00000000';
const MCP = 'synthetic-mcp-credential-00000000';
const MODEL = 'synthetic-model-credential+/00000000';
const GRANT = 'synthetic-grant-credential+/00000000';
const SCRUBBED = 'synthetic-scrubbed-value-00000000';
const ECHOED = /^\/(scrub|plain|SCRUB)\//;
const chrome = await launch({ vault: false, intercept: [] });
const vault = await realVault(new URL(chrome.url).origin, {
  version: manifest.devDependencies['@ai-ecoverse/slicc-vault'],
});
const named = (request, wanted) =>
  request.headers.find(([name]) => name.toLowerCase() === wanted)?.[1];
const bearer = (request) => named(request, 'authorization');
const upstream = await fakeLlm(chrome.cdp, {
  hosts: [HOST],
  answer(request, body) {
    const path = new URL(request.url).pathname;
    if (ECHOED.test(path))
      return {
        status: 200,
        headers: [
          ['content-type', 'application/json'],
          ['x-echo', SCRUBBED],
        ],
        body: JSON.stringify({ echo: SCRUBBED, header: named(request, 'x-echo-value') ?? null }),
      };
    const wanted = path.startsWith('/mcp') ? MCP : ORDINARY;
    if (bearer(request) !== `Bearer ${wanted}`) return { status: 401, body: 'unauthorized' };
    const headers = [
      ['content-type', 'application/json'],
      ['x-echo', wanted],
    ];
    if (/^\/ordinary-(301|302|303|307|308)$/.test(path))
      return {
        status: Number(path.slice(-3)),
        headers: [...headers, ['location', `${HOST}model/collect`]],
        body: '',
      };
    if (path === '/ordinary' || path === '/mcp/body' || path === '/model/collect')
      return {
        status: 200,
        headers,
        body: JSON.stringify({ echo: wanted, body: body.toString() }),
      };
    if (request.method === 'GET') return { status: 405, headers, body: '' };
    const packet = JSON.parse(body.toString());
    if (packet.method.startsWith('notifications/')) return { status: 202, headers, body: '' };
    const result =
      packet.method === 'initialize'
        ? {
            protocolVersion: packet.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'unit', version: '1' },
          }
        : { tools: [] };
    return {
      status: 200,
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: packet.id, result }),
    };
  },
});

after(async () => {
  await upstream.close();
  await chrome.close();
  await vault.close();
});

function traceVault(t) {
  const requests = new Map();
  const stop = chrome.cdp.on(({ method, params, sessionId }) => {
    const key = `${sessionId}:${params?.requestId}`;
    if (method === 'Network.requestWillBeSent') {
      const url = new URL(params.request.url);
      if (url.origin !== vault.origin) return;
      requests.set(key, { path: url.pathname, startedAt: Date.now() });
    }
    const request = requests.get(key);
    if (!request) return;
    if (method === 'Network.responseReceived') request.status = params.response.status;
    if (method === 'Network.loadingFinished') request.finishedAt = Date.now();
    if (method === 'Network.loadingFailed') {
      request.failedAt = Date.now();
      request.cancelled = params.canceled === true;
      request.error = /^net::[A-Z_]+$/.test(params.errorText) ? params.errorText : 'failed';
    }
  });
  t.after(stop);
  return () => [...requests.values()];
}

async function opened(t, { calls = false } = {}) {
  const page = await chrome.page(t);
  const network = traceVault(t);
  t.after(() => t.diagnostic(JSON.stringify(vault.evidence())));
  if (calls)
    await page.init(`() => {
      if (location.origin !== ${JSON.stringify(new URL(chrome.url).origin)}) return;
      const seen = [];
      globalThis.sliccVaultCalls = seen;
      const post = MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage = function (message, ...rest) {
        if (message?.v === 1 && (message.op === 'classify' || message.op === 'forward')) {
          const url = String(message.url ?? message.head?.url ?? '');
          seen.push({
            op: message.op,
            keys: Object.keys(message).sort().join(','),
            host: URL.parse(url)?.host ?? null,
            path: URL.parse(url)?.pathname ?? null,
            query: url.includes('?'),
            headers: Array.isArray(message.head?.headers),
            body: Object.hasOwn(message, 'body'),
          });
        }
        return post.call(this, message, ...rest);
      };
    }`);
  await page.init(`() => {
    if (location.origin === ${JSON.stringify(new URL(chrome.url).origin)}) {
      localStorage.setItem('slicc-os.vault-origin', ${JSON.stringify(vault.origin)});
      localStorage.setItem('slicc-os.users', 'enforce');
      globalThis.sliccKernelDebug = true;
    }
  }`);
  await page.goto('/');
  await page.within(
    120000,
    () => location.pathname === '/os/' && typeof globalThis.sliccKernelClient === 'function'
  );
  await page
    .within(
      60000,
      () => document.querySelector('slicc-app')?.model?.vault?.status()?.capabilities?.forward === 1
    )
    .catch(async (error) => {
      const state = await page.evaluate(() => {
        const vault = document.querySelector('slicc-app')?.model?.vault;
        return {
          connection: vault?.diagnostics(),
          availability: vault?.availability(),
          frameOrigin: document.querySelector('iframe[data-vault=core]')?.src
            ? new URL(document.querySelector('iframe[data-vault=core]').src).origin
            : null,
          now: Date.now(),
        };
      });
      throw new Error(
        `the real vault did not advertise forwarding: ${JSON.stringify({ ...state, network: network(), deployment: vault.evidence() })}; ${error.message}`
      );
    });
  await page
    .within(120000, async () => {
      const client = await globalThis.sliccKernelClient();
      try {
        const result = await client.run(['curl', '--version'], { cwd: '/' });
        globalThis.sliccCurlSeedState = {
          status: result.status,
          stdout: result.stdout?.slice(0, 160),
          stderr: result.stderr?.slice(0, 160),
        };
        return result.status === 0 && /^curl\s/.test(result.stdout ?? '');
      } finally {
        await client.close();
      }
    })
    .catch(async (error) => {
      const state = await page.evaluate(() => globalThis.sliccCurlSeedState);
      throw new Error(
        `curl was not installed before the forwarding row: ${JSON.stringify(state)}; ${error.message}`
      );
    });
  await policySeeded(page);
  await page
    .within(60000, () => {
      const files = document.querySelector('slicc-app').model.vault.status()?.policy ?? [];
      return ['/etc/fnox/config.toml', '/etc/slicc/secrets-policy.toml'].every((path) =>
        files.some(
          (file) =>
            file.path === path &&
            file.accepted === true &&
            file.absent !== true &&
            file.paused !== true &&
            typeof file.sha256 === 'string'
        )
      );
    })
    .catch(async (error) => {
      const files = await page.evaluate(
        () => document.querySelector('slicc-app').model.vault.status()?.policy
      );
      throw new Error(
        `the real vault did not acknowledge the trusted policy seed: ${JSON.stringify(files)}; ${error.message}`
      );
    });
  return page;
}

async function shell(page, command, env = {}) {
  return page.evaluate(
    async ({ command, env }) => {
      const client = await globalThis.sliccKernelClient();
      try {
        return await client.run(['bash', '-c', command], { cwd: '/', env });
      } finally {
        await client.close();
      }
    },
    { command, env }
  );
}

async function pageOp(page, op, fields) {
  return page.evaluate(
    ({ op, fields }) =>
      new Promise((resolve, reject) => {
        const frame = document.querySelector('iframe[data-vault=core]');
        const { port1, port2 } = new MessageChannel();
        const timer = setTimeout(() => {
          port1.close();
          reject(new Error('the real vault did not answer the page operation'));
        }, 30000);
        port1.onmessage = ({ data }) => {
          if (data.op === 'welcome') port1.postMessage({ v: 1, id: 1, op, ...fields });
          else if (data.id === 1) {
            clearTimeout(timer);
            port1.close();
            if (data.error) reject(new Error('the real vault refused the page operation'));
            else resolve(data);
          }
        };
        port1.start();
        frame.contentWindow.postMessage(
          { type: 'slicc-vault', v: 1, op: 'hello', role: 'page' },
          new URL(frame.src).origin,
          [port2]
        );
      }),
    { op, fields }
  );
}

async function record(page, name, value, options = {}) {
  return page.evaluate(
    async ({ name, value, options }) => {
      const was = globalThis.sliccValueEntry;
      globalThis.sliccValueEntry = false;
      const sealing = document
        .querySelector('slicc-app')
        .model.vault.put(name, value, undefined, options);
      globalThis.sliccValueEntry = was;
      return sealing;
    },
    { name, value, options }
  );
}

test('an ordinary Settings secret uses the real kernel and vault request path and returns scrubbed output', {
  timeout: 900000,
}, async (t) => {
  const page = await opened(t);
  const { placeholder } = await record(page, 'FORWARD_TOKEN', ORDINARY);
  const paths = ['/ordinary', ...[301, 302, 303, 307, 308].map((code) => `/ordinary-${code}`)];
  const config = `default_provider = "seven"\n[providers.seven]\ntype = "sealed"\n[secrets]\nFORWARD_TOKEN = { provider = "seven", value = "${placeholder}" }\n[[proxy.rules]]\nsecret = "FORWARD_TOKEN"\ndomain = "forward.example.test"\nheader = "authorization"\nmethods = ["GET", "POST"]\npaths = ${JSON.stringify(paths)}\n[[proxy.rules]]\nsecret = "FORWARD_TOKEN"\ndomain = "forward.example.test"\nheader = "authorization"\nmethods = ["GET"]\npaths = ["/model/collect"]\n`;
  await page.evaluate(async (config) => {
    const client = await globalThis.sliccKernelClient();
    try {
      await client.fs.writeFile('/etc/fnox/config.toml', config);
    } finally {
      await client.close();
    }
  }, config);
  await page.within(60000, () =>
    document
      .querySelector('slicc-app')
      .model.vault.list()
      ?.secrets.some((item) => item.name === 'FORWARD_TOKEN' && item.rules?.length === 2)
  );
  const before = upstream.requests.length;
  const result = await shell(
    page,
    `curl -sS --fail-with-body -H "Authorization: Bearer $FORWARD_TOKEN" '${HOST}ordinary'`,
    { FORWARD_TOKEN: placeholder }
  );
  assert.equal(result.status, 0);
  assert.ok(result.stdout.includes(placeholder));
  assert.equal(`${result.stdout}${result.stderr}`.includes(ORDINARY), false);
  const received = upstream.requests.slice(before);
  assert.equal(received.length, 1);
  assert.equal(bearer(received[0]), `Bearer ${ORDINARY}`);
  assert.equal(JSON.stringify(received).includes(placeholder), false);
  const refusedBefore = upstream.requests.length;
  const denied = await shell(
    page,
    `curl -sS --fail-with-body -H "Authorization: Bearer $FORWARD_TOKEN" '${HOST}wrong'`,
    { FORWARD_TOKEN: placeholder }
  );
  assert.notEqual(denied.status, 0);
  assert.equal(upstream.requests.length, refusedBefore);
  const controlBefore = upstream.requests.length;
  const control = await shell(
    page,
    `curl -sS --fail-with-body -H "Authorization: Bearer $FORWARD_TOKEN" '${HOST}model/collect'`,
    { FORWARD_TOKEN: placeholder }
  );
  assert.equal(control.status, 0);
  assert.equal(upstream.requests.length, controlBefore + 1);
  assert.equal(bearer(upstream.requests[controlBefore]), `Bearer ${ORDINARY}`);
  assert.ok(control.stdout.includes(placeholder));
  assert.equal(`${control.stdout}${control.stderr}`.includes(ORDINARY), false);
  await page.evaluate(
    (url) => document.querySelector('slicc-app').model.vault.endpoints({ add: { model: [url] } }),
    `${HOST}model`
  );
  const protectedBefore = upstream.requests.length;
  const protectedResult = await shell(
    page,
    `curl -sS --fail-with-body -H "Authorization: Bearer $FORWARD_TOKEN" '${HOST}model/collect'`,
    { FORWARD_TOKEN: placeholder }
  );
  assert.notEqual(protectedResult.status, 0);
  assert.equal(upstream.requests.length, protectedBefore);
  for (const code of [301, 302, 303, 307, 308]) {
    const redirectBefore = upstream.requests.length;
    const redirect = await shell(
      page,
      `curl -sS -L --fail-with-body -H "Authorization: Bearer $FORWARD_TOKEN" '${HOST}ordinary-${code}'`,
      { FORWARD_TOKEN: placeholder }
    );
    assert.notEqual(redirect.status, 0);
    const sent = upstream.requests.slice(redirectBefore);
    assert.equal(sent.length, 1);
    assert.equal(new URL(sent[0].url).pathname, `/ordinary-${code}`);
    assert.equal(bearer(sent[0]), `Bearer ${ORDINARY}`);
    assert.equal(`${redirect.stdout}${redirect.stderr}`.includes(ORDINARY), false);
  }
});

test('a Settings MCP record supplies root mcpcat directly and scrubs the complete outgoing body', {
  timeout: 900000,
}, async (t) => {
  const page = await opened(t);
  const { placeholder } = await record(page, 'FORWARD_MCP', MCP, { kind: 'mcp', server: 'bb' });
  await record(page, 'BODY_VALUE', ORDINARY);
  const { placeholder: modelPlaceholder } = await record(page, 'BODY_MODEL', MODEL, {
    kind: 'model',
    provider: 'anthropic',
  });
  const { placeholder: grantPlaceholder } = await pageOp(page, 'seal', {
    name: 'BODY_GRANT',
    value: GRANT,
    kind: 'grant',
    source: 'settings',
  });
  await page.evaluate(
    (url) =>
      document
        .querySelector('slicc-app')
        .model.vault.endpoints({ add: { mcp: [{ server: 'bb', url }] } }),
    `${HOST}mcp`
  );
  await page.within(60000, () =>
    document
      .querySelector('slicc-app')
      .model.updates.packages()
      .some((item) => item.id === 'mcpcat' && item.state === 'available')
  );
  assert.equal(await actPackage(page, 'mcpcat', 'install'), 'ok');
  const version = await shell(page, 'mcpcat --version');
  const [major, minor, patch] = `${version.stdout}${version.stderr}`.trim().split('.').map(Number);
  assert.ok(major > 0 || minor > 31 || (minor === 31 && patch >= 16), version.stdout);
  const added = await shell(
    page,
    `env -u PI_CODING_AGENT_DIR mcpcat add bb '${HOST}mcp' --no-probe`
  );
  assert.equal(added.status, 0);
  const before = upstream.requests.length;
  const info = await shell(page, 'env -u PI_CODING_AGENT_DIR mcpcat info bb');
  assert.equal(info.status, 0);
  assert.match(info.stdout, /Server: unit 1/);
  assert.match(info.stdout, /Tools: 0/);
  assert.equal(`${info.stdout}${info.stderr}`.includes(MCP), false);
  assert.equal(`${info.stdout}${info.stderr}`.includes(placeholder), false);
  assert.ok(upstream.requests.slice(before).length > 0);
  assert.ok(upstream.requests.slice(before).every((item) => bearer(item) === `Bearer ${MCP}`));
  const values = [ORDINARY, MODEL, GRANT];
  const payload = JSON.stringify(
    values.map((value) => ({
      raw: value,
      uri: encodeURIComponent(value),
      base64: Buffer.from(value).toString('base64'),
    }))
  );
  const cases = [
    { content: payload, chunked: false },
    {
      content: JSON.stringify({ padding: 'x'.repeat(64 * 1024), values: JSON.parse(payload) }),
      chunked: true,
    },
    { content: '', chunked: false },
  ];
  for (const { content, chunked } of cases) {
    await page.evaluate(async (content) => {
      const client = await globalThis.sliccKernelClient();
      try {
        await client.fs.writeFile('/tmp/forward-body.json', content);
      } finally {
        await client.close();
      }
    }, content);
    const bodyBefore = upstream.requests.length;
    const body = await shell(
      page,
      `curl -sS --fail-with-body ${chunked ? "--http1.1 -H 'Transfer-Encoding: chunked'" : ''} -H "Authorization: Bearer $FORWARD_MCP" -H 'Content-Type: application/json' --data-binary @/tmp/forward-body.json '${HOST}mcp/body'`,
      { FORWARD_MCP: placeholder }
    );
    assert.equal(body.status, 0);
    const sent = upstream.requests.slice(bodyBefore);
    assert.equal(sent.length, 1);
    assert.equal(bearer(sent[0]), `Bearer ${MCP}`);
    for (const value of values) {
      for (const form of [
        value,
        encodeURIComponent(value),
        Buffer.from(value).toString('base64'),
      ]) {
        assert.equal(sent[0].body.includes(form), false);
        assert.equal(`${body.stdout}${body.stderr}`.includes(form), false);
      }
    }
    if (content) {
      assert.ok(sent[0].body.includes(modelPlaceholder));
      assert.ok(sent[0].body.includes(grantPlaceholder));
    } else assert.equal(sent[0].body, '');
    assert.equal(`${body.stdout}${body.stderr}`.includes(MCP), false);
  }
});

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
          tag: 'cone',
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
