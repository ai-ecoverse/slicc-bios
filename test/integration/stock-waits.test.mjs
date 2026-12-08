import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import {
  bounded,
  cdpSocket,
  clientPages,
  httpJson,
  linkedTarget,
  socketOpen,
} from './remote-cdp-waits.mjs';

const MARKS = ['vault.sliccy.ai', 'VAULT-MARK', 'PLAIN-MARK', 'SESSION-MARK', 'token=', 'png'];
const NONE = 'replies 0, error replies 0, events 0, other 0';

function rawSocket(t, readyState = 1) {
  const socket = Object.assign(new EventEmitter(), { readyState });
  socket.send = t.mock.fn();
  socket.hear = (message) => socket.emit('message', Buffer.from(JSON.stringify(message)));
  return socket;
}

function unprinted(expected) {
  return (error) => {
    assert.equal(error.message, expected);
    for (const mark of MARKS) assert.equal(error.message.includes(mark), false, mark);
    return true;
  };
}

const flushed = () => new Promise(setImmediate);

test('the stock fixture terminates a stalled handshake, not a connected socket', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const socket = Object.assign(new EventEmitter(), { CONNECTING: 0, readyState: 0 });
  socket.terminate = t.mock.fn(() => {
    socket.readyState = 3;
    queueMicrotask(() => {
      socket.emit('error', new Error('handshake aborted'));
      socket.emit('close');
    });
  });
  const stalled = socketOpen(socket, 'seed');
  t.mock.timers.tick(10000);
  await assert.rejects(stalled, /seed socket open: readyState=0 unanswered after 10000ms/);
  assert.equal(socket.terminate.mock.callCount(), 1);
  assert.deepEqual(socket.eventNames(), []);

  socket.readyState = 0;
  const opened = socketOpen(socket, 'seed');
  socket.readyState = 1;
  socket.emit('open');
  assert.equal(await opened, socket);
  t.mock.timers.tick(10000);
  assert.equal(socket.terminate.mock.callCount(), 1);
  socket.emit('close');
  assert.deepEqual(socket.eventNames(), []);

  socket.readyState = 0;
  const failed = socketOpen(socket, 'seed');
  const error = new Error('refused');
  socket.readyState = 3;
  socket.emit('error', error);
  socket.emit('close');
  await assert.rejects(failed, (actual) => actual === error);
  assert.deepEqual(socket.eventNames(), []);
});

test('one stock metadata deadline covers headers and body without printing either', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = new Promise(() => {});
  const body = { status: 202, text: () => pending };
  let reply = pending;
  let signal;
  t.mock.method(globalThis, 'fetch', (_, options) => {
    signal = options.signal;
    return reply;
  });
  const read = () => httpJson('unused', { step: 'reach list' });
  for (const [answer, last] of [
    [pending, 'no response headers'],
    [body, 'HTTP 202, waiting for body'],
  ]) {
    reply = answer;
    const stalled = read();
    await Promise.resolve();
    t.mock.timers.tick(10000);
    await assert.rejects(stalled, { message: `reach list: ${last} unanswered after 10000ms` });
    assert.ok(signal.aborted);
  }
  reply = { status: 200, text: () => '{"ok":true}' };
  assert.deepEqual(await read(), { status: 200, text: '{"ok":true}', body: { ok: true } });
  t.mock.timers.tick(10000);
  assert.equal(signal.aborted, false);
  reply = { status: 503, text: () => 'unavailable' };
  assert.deepEqual(await read(), { status: 503, text: 'unavailable', body: 'unavailable' });
  const error = new Error('connection lost');
  reply = { status: 503, text: () => Promise.reject(error) };
  await assert.rejects(read(), (actual) => actual === error);
});

test('stock pages reports the current local target count only on timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let pages = new Promise(() => {});
  const targets = [];
  const browser = { pages: () => pages, targets: t.mock.fn(() => targets) };
  const read = () => clientPages(browser, 'clientsSee Puppeteer', 60000);
  const stalled = read();
  targets.push({}, {});
  t.mock.timers.tick(60000);
  await assert.rejects(stalled, {
    message: 'clientsSee Puppeteer pages(): 2 known targets unanswered after 60000ms',
  });
  pages = [{}];
  assert.equal(await read(), pages);
  const error = new Error('disconnected');
  pages = Promise.reject(error);
  await assert.rejects(read(), (actual) => actual === error);
  t.mock.timers.tick(60000);
  assert.equal(browser.targets.mock.callCount(), 1);
});

test('a stock cleanup timeout stays a diagnostic value, not an operation failure', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const close = (result) => bounded(result, 5000, 'close');
  const stalled = close(new Promise(() => {}));
  t.mock.timers.tick(5000);
  assert.equal(await stalled, 'no answer to close in 5000 ms');
  assert.equal(await close(Promise.resolve('closed')), 'closed');
  const error = new Error('close failed');
  await assert.rejects(close(Promise.reject(error)), (actual) => actual === error);
});

test('the link fixture closes a late open without querying it and keeps the existing reply bound', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const opening = Promise.withResolvers();
  let ready = opening.promise;
  globalThis.sliccLinkedBrowsers = () => [{ seven: true, local: true, open: () => ready }];
  t.after(() => {
    delete globalThis.sliccLinkedBrowsers;
  });
  const connection = { close: t.mock.fn(), send: t.mock.fn() };
  const stalled = linkedTarget('fixture');
  t.mock.timers.tick(10000);
  await assert.rejects(
    stalled,
    /sliccLayer link open: local seven selected, no connection in 10 s/
  );
  opening.resolve(connection);
  await Promise.resolve();
  assert.equal(connection.close.mock.callCount(), 1);
  assert.equal(connection.send.mock.callCount(), 0);

  ready = Promise.resolve(connection);
  const unanswered = linkedTarget('fixture');
  await Promise.resolve();
  t.mock.timers.tick(10000);
  assert.equal(await unanswered, 'no answer in 10 s');
  assert.equal(connection.onmessage, null);
  const answered = linkedTarget('fixture');
  await Promise.resolve();
  connection.onmessage('{"id":1,"result":{"targetInfos":[]}}');
  assert.equal(await answered, 'not listed');
  assert.equal(connection.close.mock.callCount(), 3);
  const error = new Error('link closed');
  ready = Promise.reject(error);
  await assert.rejects(linkedTarget('fixture'), (actual) => actual === error);
});

test('a raw CDP call unanswered for 60 s names its method, id, socket state and message counts, never a message', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const socket = rawSocket(t);
  const client = cdpSocket(socket);
  socket.hear({
    method: 'Target.targetInfoChanged',
    params: { targetInfo: { url: 'http://vault.sliccy.ai/?token=1', title: 'VAULT-MARK' } },
  });
  const title = client.call('Runtime.evaluate', { expression: 'document.title' }, 'SESSION-MARK');
  socket.hear({ id: 1, sessionId: 'SESSION-MARK', result: { result: { value: 'PLAIN-MARK' } } });
  assert.equal((await title).result.result.value, 'PLAIN-MARK');

  const shot = client.call('Page.captureScreenshot', { format: 'png' }, 'SESSION-MARK');
  let outcome = 'pending';
  shot.then(
    () => {
      outcome = 'answered';
    },
    () => {
      outcome = 'failed';
    }
  );
  assert.deepEqual(JSON.parse(socket.send.mock.calls[1].arguments[0]), {
    id: 2,
    method: 'Page.captureScreenshot',
    params: { format: 'png' },
    sessionId: 'SESSION-MARK',
  });
  socket.hear({
    method: 'Page.frameNavigated',
    params: { frame: { url: 'http://vault.sliccy.ai/?token=2' } },
    sessionId: 'SESSION-MARK',
  });
  socket.hear({ id: 9, error: { message: 'refused http://vault.sliccy.ai/' } });
  socket.hear({ id: '2', result: 'VAULT-MARK' });
  t.mock.timers.tick(59999);
  await flushed();
  assert.equal(outcome, 'pending');
  t.mock.timers.tick(1);
  await assert.rejects(
    shot,
    unprinted(
      'Page.captureScreenshot id=2 unanswered after 60000ms; socket open; during the wait: replies 0, error replies 1, events 1, other 1; before it: replies 1, error replies 0, events 1, other 0'
    )
  );

  const closing = cdpSocket(rawSocket(t, 2));
  const odd = closing.call('http://vault.sliccy.ai/?token=3');
  t.mock.timers.tick(60000);
  await assert.rejects(
    odd,
    unprinted(
      `a method id=1 unanswered after 60000ms; socket closing; during the wait: ${NONE}; before it: ${NONE}`
    )
  );
});

test('a raw CDP call whose socket closes first fails as closed, with its code and without the reason', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const socket = rawSocket(t);
  const client = cdpSocket(socket);
  const navigate = client.call('Page.navigate', { url: 'http://vault.sliccy.ai/?token=4' });
  socket.hear({
    method: 'Page.frameStartedNavigating',
    params: { url: 'http://vault.sliccy.ai/' },
  });
  socket.readyState = 3;
  socket.emit('close', 1008, Buffer.from('VAULT-MARK http://vault.sliccy.ai/?token=5'));
  await assert.rejects(
    navigate,
    unprinted(
      `socket closed before Page.navigate id=1 was answered, code 1008; during the wait: replies 0, error replies 0, events 1, other 0; before it: ${NONE}`
    )
  );
  assert.deepEqual(await client.done, {
    code: 1008,
    reason: 'VAULT-MARK http://vault.sliccy.ai/?token=5',
  });
  const late = client.wait(() => false, 1000, 'late frame');
  t.mock.timers.tick(1000);
  await assert.rejects(
    late,
    unprinted(
      `late frame unanswered after 1000ms; socket closed, code 1008; during the wait: ${NONE}; before it: replies 0, error replies 0, events 1, other 0`
    )
  );
});
