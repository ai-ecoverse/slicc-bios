import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actPackage } from './bios.mjs';
import {
  bearer,
  HOST,
  MCP,
  ORDINARY,
  opened,
  pageOp,
  record,
  shell,
  upstream,
} from './security-forward-fixture.mjs';

const MODEL = 'synthetic-model-credential+/00000000';

const GRANT = 'synthetic-grant-credential+/00000000';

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
