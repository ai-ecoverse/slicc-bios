import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  connectionEnd,
  END_EVENTS,
  END_REASONS,
  END_STAGES,
  endLine,
  endReason,
} from './stock-removal-end.mjs';

const UNGUARDED = 'slicc: refused: synthetic unguarded';
const SECRET = 'http://vault.sliccy.ai/page?token=abc';
const ID = '80BDDFAFB837363C8DCBADBB3C34C880';
const pub = { parent: 'P-' + ID, child: { session: 'C-' + ID, target: ID } };
const detached = (frameId, reason) => ({
  method: 'Page.frameDetached',
  sessionId: pub.parent,
  params: { frameId, reason },
});

const parsed = (line) => {
  const [, label, body] = line.match(/^STOCK-REMOVAL-END (\S+) (.+)$/);
  return { label, body: JSON.parse(body), text: body };
};

test('the link removal end line prints nothing when the case passed', () => {
  const end = connectionEnd(UNGUARDED);
  end.closed(UNGUARDED, 'confirm fixture removal');
  assert.equal(endLine('playwright-link-removal', false, end.report()), null);
  assert.equal(endLine('playwright-devtools-removal', true, end.report()), null);
});

test('the link removal end line keeps only fixed enums, flags and first-seen order', () => {
  const end = connectionEnd(UNGUARDED);
  end.child(true);
  end.note('removal click returned');
  end.inbound(detached(ID, 'remove'), pub);
  end.inbound(detached(ID, SECRET), pub);
  end.inbound(
    {
      method: 'Target.detachedFromTarget',
      sessionId: pub.parent,
      params: { sessionId: pub.child.session },
    },
    pub
  );
  end.inbound({ method: 'Target.targetDestroyed', params: { targetId: ID } }, pub);
  end.note(SECRET);
  end.closed(UNGUARDED, 'confirm fixture removal');
  end.closed('the browser closed', 'after removal screenshot');
  end.socket(SECRET);
  const { label, body, text } = parsed(endLine('puppeteer-link-removal', true, end.report()));
  assert.equal(label, 'puppeteer-link-removal');
  assert.deepEqual(Object.keys(body).sort(), ['childKnown', 'closeReason', 'closeStage', 'order']);
  assert.deepEqual(body, {
    closeReason: 'guard session unguarded',
    closeStage: 'confirm fixture removal',
    childKnown: true,
    order: [
      'removal click returned',
      'child frame detached: remove',
      'child frame detached: other',
      'child session detached',
      'child target destroyed',
      'harness connection closed',
      'client socket closed',
    ],
  });
  for (const raw of [ID, SECRET, 'vault', 'token', pub.parent, 'slicc: refused'])
    assert.equal(text.includes(raw), false, 'no raw value: ' + raw);
});

test('close reasons map only to the fixed classes', () => {
  assert.equal(endReason(undefined, UNGUARDED), 'none');
  assert.equal(endReason('', UNGUARDED), 'none');
  assert.equal(endReason(UNGUARDED, UNGUARDED), 'guard session unguarded');
  assert.equal(endReason('slicc: refused: other', UNGUARDED), 'other standard refusal');
  assert.equal(endReason('the browser closed', UNGUARDED), 'link stream ended');
  assert.equal(
    endReason('EPROTO: the browser ended inside a message', UNGUARDED),
    'link stream protocol'
  );
  assert.equal(endReason(SECRET, UNGUARDED), 'other');
  assert.equal(endReason(UNGUARDED, ''), 'other standard refusal');
  for (const r of ['none', 'guard session unguarded', 'other', 'link stream ended'])
    assert.ok(END_REASONS.includes(r));
});

test('an unknown stage, a foreign frame and a malformed report stay unmeasured or other', () => {
  const end = connectionEnd(UNGUARDED);
  end.inbound(detached('x', 'remove'), pub);
  end.socket(SECRET);
  end.closed(SECRET, SECRET);
  const { body } = parsed(endLine('playwright-link-removal', true, end.report()));
  assert.deepEqual(body, {
    closeReason: 'other',
    closeStage: 'other',
    childKnown: false,
    order: ['other frame detached', 'client socket closed', 'harness connection closed'],
  });
  const forged = parsed(
    endLine('playwright-link-removal', true, {
      closeReason: SECRET,
      closeStage: SECRET,
      childKnown: 'yes',
      order: [SECRET, 'client socket closed', 'client socket closed'],
      extra: ID,
    })
  );
  assert.deepEqual(forged.body, {
    closeReason: 'unmeasured',
    closeStage: 'unmeasured',
    childKnown: false,
    order: ['client socket closed'],
  });
  assert.deepEqual(
    endLine('playwright-link-removal', true, undefined) &&
      parsed(endLine('playwright-link-removal', true, undefined)).body,
    { closeReason: 'unmeasured', closeStage: 'unmeasured', childKnown: false, order: [] }
  );
  assert.equal(END_EVENTS.length, new Set(END_EVENTS).size);
  assert.equal(END_STAGES.length, new Set(END_STAGES).size);
});
