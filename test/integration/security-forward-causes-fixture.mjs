import assert from 'node:assert/strict';
import { FORWARD_CAUSES } from '../../src/seed/causes.js';
import { createForwarder } from '../../src/seed/forward.js';

export const SECRET = 'synthetic-secret-value-0000';

export const PLACEHOLDER = `fnox_proxy_${'b'.repeat(24)}`;

export const request = {
  v: 1,
  caller: { pid: 7, ppid: 1, uid: 0, user: 'root', gid: 0, users: 'enforce', tag: 'cone' },
  method: 'POST',
  url: 'https://mcp.example.test/mcp',
  headers: [['Authorization', `Bearer ${PLACEHOLDER}`]],
};

export const head = { ...request, headers: [['Authorization', `Bearer ${SECRET}`]] };

export function forwarder({
  answer,
  vault = {},
  selected = {},
  select,
  ready,
  unready,
  ...rest
} = {}) {
  const route = {
    exit: 'page',
    rawTraits: { manualRedirects: true, encodedBodies: false },
    maxRequestBody: 1024,
    active: () => true,
    fetch: async () => {
      throw new Error('a refused request reached the carrier');
    },
    ...selected,
  };
  const asked = [];
  const ports = [];
  const forward = createForwarder({
    vault: {
      forwardEpoch: () => 1,
      port: { on: () => () => {} },
      async forward(input, port) {
        asked.push(input);
        ports.push(port);
        port.onmessage = ({ data }) => {
          if (data.op === 'body') {
            port.postMessage(data);
            port.postMessage({ op: 'credit', bytes: data.chunk.byteLength });
          } else port.postMessage(data);
        };
        port.start();
        return answer ? answer(input, asked.length) : { mode: 'secret', head };
      },
      ...vault,
    },
    select: select ?? (() => route),
    ready: ready ?? (() => true),
    unready,
    ...rest,
  });
  const run = (input = request) => forward(input, { signal: new AbortController().signal });
  return {
    run,
    asked,
    close: () => {
      for (const port of ports) port.close();
    },
  };
}

export async function refusal(t, options, input, status = 403) {
  const f = forwarder(options);
  t.after(f.close);
  const error = await f.run(input).then(
    () => assert.fail('the request was not refused'),
    (e) => e
  );
  assert.equal(error.status, status);
  assert.match(error.message, /^the credentialed request was refused \(([a-z-]+)\): /);
  assert.equal(error.message.includes(SECRET), false);
  assert.equal(error.message.includes(PLACEHOLDER), false);
  const cause = /\(([a-z-]+)\)/.exec(error.message)[1];
  assert.equal(error.cause, cause);
  assert.ok(Object.hasOwn(FORWARD_CAUSES, cause));
  assert.equal(
    error.message,
    `the credentialed request was refused (${cause}): ${FORWARD_CAUSES[cause]}`
  );
  return { cause, asked: f.asked };
}
