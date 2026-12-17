import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cutRedirect, liveRedirects } from './guard-link-redirect.mjs';
import { fixture, guardHost, targets } from './guard-set.mjs';

const tag = () => `bios-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function linked(t) {
  const clients = await guardHost(t, 'link');
  const made = await clients('link')({ target: 'ordinary', variant: 'prompt' });
  t.after(() => made.close());
  return made;
}

test('on the link route a live ordinary tab keeps every C2 redirect check: origin-only Location in pauses, extra info and header text, refused bodies, overrides and replays, and no secret, for 302 and 301/303/307/308 hops by fetch and XHR and a framed hop', {
  timeout: 15 * 60 * 1000,
}, async (t) => {
  const { client, unguarded } = await linked(t);
  const seen = await liveRedirects({
    client,
    unguarded,
    fixture,
    ordinary: targets.ordinary,
    tag: tag(),
  });
  const report = JSON.stringify(seen);
  const { controlled } = seen;
  assert.ok(
    controlled.code && controlled.pauseLocation && controlled.extraLocation && controlled.extraText,
    `unguarded, the redirect shows its full protected Location: ${report}`
  );
  assert.ok(
    controlled.fetchBodyRead && seen.controlLeaks,
    `unguarded, the secret is visible: ${report}`
  );
  assert.equal(seen.rows.length, 16, report);
  for (const row of seen.rows)
    for (const check of [
      'code',
      'pauseLocation',
      'extraLocation',
      'extraText',
      'fetchBodyRefused',
      'overrideRefused',
      'continued',
      'networkBodyRefused',
    ])
      assert.equal(row[check], true, `${row.mode} ${row.index} ${row.kind} ${check}: ${report}`);
  for (const row of seen.rows.filter((r) => r.kind === 'xhr'))
    assert.equal(row.replayRefused, true, `${row.mode} ${row.index} replay: ${report}`);
  assert.ok(
    seen.frameTreeHidesSecret,
    `the framed hop leaves no secret in the frame tree: ${report}`
  );
  assert.ok(seen.alive, `the ordinary tab and its session stay live: ${report}`);
  assert.equal(seen.leaked, 0, `no message to the client carries the secret: ${report}`);
});

test('on the link route a navigation that redirects into seven commits a root error for it on the same tab, and the guard cuts that tab: the client is told, its next command and the target are refused, the list leaves the tab out, and nothing protected reached the client', {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const { client, unguarded } = await linked(t);
  const seen = await cutRedirect({
    client,
    unguarded,
    fixture,
    ordinary: targets.ordinary,
    tag: tag(),
  });
  const report = JSON.stringify(seen);
  for (const check of [
    'navigated',
    'redirectTarget',
    'commitTarget',
    'detachTarget',
    'commandRefused',
    'infoRefused',
    'listed',
    'absent',
  ])
    assert.equal(seen[check], true, `${check}: ${report}`);
  assert.equal(
    seen.leaked,
    0,
    `no message to the client before the cut carries the secret: ${report}`
  );
  assert.equal(seen.protectedUrlDelivered, 0, `no protected URL reached the client: ${report}`);
});
