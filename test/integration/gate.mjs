import assert from 'node:assert/strict';
import { createServer } from 'node:http';

export const GATE_OPEN = 'gate-open';
export const GATE_SHUT = 'gate-shut';
const GATE_HOLD = 90000;
export const GATE_CURL = 120;

export async function startGate() {
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': '*',
  };
  let arrived = 0;
  let answer = null;
  let held = null;
  let timer = null;
  const waiting = new Set();
  const settle = (said) => {
    if (answer) return false;
    answer = said;
    clearTimeout(timer);
    held?.end(said);
    return true;
  };
  const server = createServer((request, response) => {
    if (request.method === 'OPTIONS') {
      response.writeHead(204, cors);
      response.end();
      return;
    }
    arrived += 1;
    response.writeHead(200, { ...cors, 'content-type': 'text/plain', 'cache-control': 'no-store' });
    if (held || answer) {
      response.end(GATE_SHUT);
      return;
    }
    response.flushHeaders();
    held = response;
    timer = setTimeout(() => settle(GATE_SHUT), GATE_HOLD);
    for (const wake of [...waiting]) wake();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://host.slicc.internal:${server.address().port}/gate`,
    arrived: () => arrived,
    holding(ms) {
      if (held) return Promise.resolve(arrived);
      return new Promise((resolve, reject) => {
        const wake = () => {
          clearTimeout(late);
          waiting.delete(wake);
          resolve(arrived);
        };
        const late = setTimeout(() => {
          waiting.delete(wake);
          reject(
            new Error(
              `the gate held no request within ${ms} ms: ${arrived} arrived, answered ${answer ?? 'nothing'}`
            )
          );
        }, ms);
        waiting.add(wake);
      });
    },
    open() {
      assert.ok(held, 'the gate opens only a request it holds');
      assert.ok(settle(GATE_OPEN), `the gate already answered ${answer}`);
    },
    async close() {
      settle(GATE_SHUT);
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
