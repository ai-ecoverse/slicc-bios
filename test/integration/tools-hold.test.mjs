import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTools } from '../../src/seed/tools.js';

const absent = () => Object.assign(new Error('not found'), { name: 'NotFoundError' });
const root = {
  async getDirectoryHandle() {
    throw absent();
  },
  async getFileHandle() {
    throw absent();
  },
};
const kernel = { run: async () => ({ status: 0, stderr: '' }) };
const npm = { offer: async () => null, judged: async () => new Map() };
const locks = { request: (_, fn) => Promise.resolve().then(fn) };
const entries = [
  { id: 'rg', label: 'ripgrep', package: '@ai-ecoverse/wasi-ripgrep', first: true, requires: [] },
  { id: 'less', label: 'less', package: '@ai-ecoverse/wasm-less', first: false, requires: [] },
];

function tools(hold, cap) {
  const rounds = [];
  const made = createTools({
    root,
    kernel,
    npm,
    entries,
    locks,
    cap,
    hold,
    again: [],
    emit: (list) => rounds.push(list.map((row) => row.id)),
  });
  return { made, rounds };
}

function gate() {
  let open = null;
  let reached;
  const asked = new Promise((resolve) => {
    reached = resolve;
  });
  const hold = {
    then(resolve) {
      open = resolve;
      reached();
    },
  };
  return { hold, asked, open: () => open() };
}

test('the second tools round waits for the hold: round one ends and the agent may start, round two installs only once the hold opens', async () => {
  const { hold, asked, open } = gate();
  const { made, rounds } = tools(hold, 60000);
  const run = made.settle();
  assert.equal(await made.settled(), 'settled');
  await asked;
  assert.equal(rounds.length, 1, `rounds while held: ${JSON.stringify(rounds)}`);
  open();
  await run;
  assert.equal(rounds.length, 2, `rounds after the hold opened: ${JSON.stringify(rounds)}`);
});

test('a hold that never opens lets the second tools round go at the tools’ cap, and only the opening run waits for it', async () => {
  const { made, rounds } = tools(new Promise(() => {}), 200);
  const started = Date.now();
  await made.settle();
  const took = Date.now() - started;
  assert.equal(rounds.length, 2, `rounds: ${JSON.stringify(rounds)}`);
  assert.ok(took >= 200, `the run ended after ${took} ms, before the cap`);
  const again = Date.now();
  await made.settle();
  const later = Date.now() - again;
  assert.equal(rounds.length, 4, `rounds: ${JSON.stringify(rounds)}`);
  assert.ok(later < 200, `a later run waited ${later} ms for the hold`);
});
