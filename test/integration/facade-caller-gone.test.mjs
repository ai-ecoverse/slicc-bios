import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DATA, END, linkFacade, record } from '../../src/seed/facade.js';
import { CALLER_GONE } from '../../src/seed/link.js';
import { caller, linkedSevens, prompt, watched, within } from './facade-sevens.mjs';

const encoder = new TextEncoder();

test('a cone’s prompt through the link facade reaches the other seven’s agent, scrubbed', async () => {
  const sevens = await linkedSevens();
  const facade = linkFacade({
    check: async () => null,
    scrub: async (text) => text.replace('dummy-secret', 'fnox_proxy_1'),
    leaders: sevens.leaders,
  });
  const { conn, answered } = caller(facade);
  conn.send(prompt({ kind: 'agent', op: 'prompt', text: 'Keep dummy-secret' }));
  assert.deepEqual(await within(answered, 'the facade’s answer'), {
    opened: { delivered: 'run' },
  });
  assert.deepEqual(sevens.owner.asked, ['Keep fnox_proxy_1']);
  conn.close();
  await sevens.close();
});

test('a cone’s prompt whose caller hangs up while the vault is still scrubbing it never reaches the other seven', async () => {
  const sevens = await linkedSevens();
  for (const long of [false, true]) {
    const asked = Promise.withResolvers();
    const scrubbing = Promise.withResolvers();
    const leaders = watched(sevens.leaders);
    const facade = linkFacade({
      check: async () => null,
      scrub: (text) => {
        asked.resolve(text);
        return scrubbing.promise;
      },
      leaders,
    });
    const { conn, told } = caller(facade);
    const text = 'Keep dummy-secret';
    if (long) {
      const bytes = encoder.encode(text);
      conn.send(prompt({ kind: 'agent', op: 'prompt', length: bytes.length }));
      conn.send(record(DATA, bytes));
      conn.send(record(END));
    } else conn.send(prompt({ kind: 'agent', op: 'prompt', text }));
    assert.equal(await within(asked.promise, 'the vault scrub'), text);
    const before = told.length;
    conn.close();
    scrubbing.resolve('Keep fnox_proxy_1');
    await scrubbing.promise;
    assert.deepEqual(leaders.opened, [], long ? 'a long prompt' : 'a prompt');
    assert.equal(told.length, before);
  }
  assert.deepEqual(sevens.owner.asked, []);
  await sevens.close();
});

test('a cone’s prompt whose caller hangs up while its stream to the other seven is still opening never reaches that seven’s agent', async () => {
  const sevens = await linkedSevens();
  assert.deepEqual(await sevens.up(), { aborted: false });
  const leaders = watched(sevens.leaders);
  const facade = linkFacade({ check: async () => null, scrub: async (text) => text, leaders });
  const { conn } = caller(facade);
  conn.send(prompt({ kind: 'agent', op: 'prompt', text: 'Say hello' }));
  const release = await within(sevens.peer.held.promise, 'a stream channel to the other seven');
  conn.close();
  release();
  assert.deepEqual(await within(Promise.all(leaders.tried), 'the stream opening'), [CALLER_GONE]);
  assert.deepEqual(sevens.owner.asked, []);
  await sevens.close();
});
