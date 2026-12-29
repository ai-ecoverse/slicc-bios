import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel } from '@ai-ecoverse/slicc-kernel/node';
import { answerLink, offerLink } from '../../src/seed/link.js';
import { acceptOpens, LOST, linkedOpens, NOT_THERE, tooBig } from '../../src/seed/open-files.js';
import { pageRequests } from '../../src/seed/requests.js';
import { followerTag } from '../../src/seed/tags.js';
import { FakePeer } from './fake-peer.mjs';
import { fetched, page, ran, shell, until } from './open-files-fixture.mjs';

const MOST = 4 * 1024 * 1024;

async function linked(accept) {
  const [near, far] = [new FakePeer(), new FakePeer()];
  near.pair(far);
  let device = null;
  const owner = offerLink({
    pc: near,
    send: (message) => void device.receive(message),
    hello: () => ({ name: 'SLICC' }),
  });
  device = answerLink({
    pc: far,
    send: (message) => void owner.receive(message),
    hello: () => ({ name: 'Phone', kind: 'seven' }),
    accept,
  });
  await owner.session.ready;
  return owner.session;
}

async function setUp(t, { older = false } = {}) {
  const owner = page();
  const phone = page({ most: MOST });
  const accept = older
    ? () => Promise.reject(Object.assign(new Error('EOPNOTSUPP'), { code: 'EOPNOTSUPP' }))
    : acceptOpens(phone);
  const session = await linked(accept);
  t.after(() => session.close('the test is over'));
  const kernel = await shell(t, { requests: owner.requests });
  const handlers = linkedOpens((meta) => session.open(meta));
  const port = await kernel.connect({
    tag: followerTag('phone'),
    requests: pageRequests({ handlers }),
  });
  const terminal = await attachKernel(port);
  await terminal.run(['bash', '-c', 'printf "<h1>Hi</h1>" > hi.html'], { cwd: '/home' });
  return { owner, phone, session, terminal };
}

const untouched = ({ seen }) => {
  assert.deepEqual([seen.asked, seen.opened, seen.saved], [[], [], []]);
};

test('in a linked device’s terminal, a file opens and downloads in that device’s browser, not in the one SLICC runs in', async (t) => {
  const { owner, phone, terminal } = await setUp(t);
  const opened = await ran(terminal, 'bash /usr/local/open hi.html');
  assert.equal(opened.status, 0, opened.stderr);
  const [url] = phone.seen.opened;
  assert.equal(opened.stdout, `opened /home/hi.html → ${url}\n`);
  assert.equal((await fetched([phone.client], url)).body.toString(), '<h1>Hi</h1>');
  assert.equal((await fetched([owner.client], url)).status, 404);

  const size = 3 * 1024 * 1024 + 17;
  const saved = await ran(
    terminal,
    `head -c ${size} /dev/urandom > data.bin && bash /usr/local/open -d data.bin && sha256sum data.bin`
  );
  assert.equal(saved.status, 0, saved.stderr);
  const [{ name, blob }] = phone.seen.saved;
  assert.deepEqual([name, blob.size], ['data.bin', size]);
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  assert.ok(saved.stdout.includes(Buffer.from(digest).toString('hex')), saved.stdout);
  assert.deepEqual(phone.seen.asked, []);
  untouched(owner);
});

test('the linked device asks when its user didn’t just type, and its refusals reach the program', async (t) => {
  const { owner, phone, terminal } = await setUp(t);
  phone.seen.active = false;
  phone.seen.answer = false;
  const refused = await ran(terminal, 'bash /usr/local/open hi.html');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /the request to open the file was dismissed/);
  assert.match(refused.stderr, /if seven asked, answer in seven's tab/);
  assert.equal(phone.seen.asked[0].body, 'A program asks SLICC to open “hi.html” in a new tab');
  const big = await ran(
    terminal,
    `head -c ${2 * MOST} /dev/zero > big.bin; bash /usr/local/open -d big.bin`
  );
  assert.equal(big.stderr, `open: /home/big.bin: ${tooBig(MOST)}\n`);
  const zip = await ran(terminal, 'cp hi.html a.zip; bash /usr/local/open a.zip');
  assert.match(zip.stderr, /SLICC can't show this kind of file; download it instead/);
  assert.equal(phone.seen.asked.length, 1);
  assert.deepEqual([phone.seen.opened, phone.seen.saved], [[], []]);
  untouched(owner);
});

test('a question on the linked device goes away with its program, and a device that is gone or can’t do it says so', async (t) => {
  const { owner, phone, session, terminal } = await setUp(t);
  phone.seen.active = false;
  phone.seen.answer = null;
  const { asked } = phone.seen;
  const waiting = (count) =>
    until(
      () => asked.length === count,
      () => `${asked.length} of ${count} questions came`
    );
  const interrupted = ran(
    terminal,
    'set -m; bash /usr/local/open hi.html & until [ -e /tmp/go ]; do sleep 0.1; done; kill -INT -- -$!; wait $!; echo "ended $?"'
  );
  await waiting(1);
  assert.equal(phone.seen.closed, 0);
  await terminal.run(['touch', '/tmp/go'], { cwd: '/' });
  assert.match((await interrupted).stdout, /ended 130/);
  await until(
    () => phone.seen.closed === 1,
    () => `the question stayed on the device, ${phone.seen.closed} closed`
  );
  const left = ran(terminal, 'bash /usr/local/open hi.html');
  await waiting(2);
  session.close('the phone is off');
  const gone = await left;
  assert.equal(gone.status, 1);
  assert.ok(gone.stderr.includes(LOST), gone.stderr);
  const after = await ran(terminal, 'bash /usr/local/open hi.html');
  assert.ok(after.stderr.includes(LOST), after.stderr);
  assert.deepEqual(phone.seen.opened, []);
  untouched(owner);

  const old = await setUp(t, { older: true });
  const unanswered = await ran(old.terminal, 'bash /usr/local/open hi.html');
  assert.equal(unanswered.status, 1);
  assert.ok(unanswered.stderr.includes(NOT_THERE), unanswered.stderr);
  untouched(old.owner);
});
