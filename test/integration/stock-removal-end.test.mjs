import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  connectionEnd,
  DETACH_ANSWERS,
  END_EVENTS,
  END_REASONS,
  END_STAGES,
  endLine,
  endReason,
  FATAL_SITES,
  fatalSiteBuild,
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
  assert.deepEqual(Object.keys(body).sort(), [
    'childKnown',
    'closeReason',
    'closeStage',
    'detachKnownAtAnswer',
    'fatalSite',
    'lastDetachAnswer',
    'order',
  ]);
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
    fatalSite: 'unmeasured',
    lastDetachAnswer: 'unmeasured',
    detachKnownAtAnswer: 'unmeasured',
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
    fatalSite: 'unmeasured',
    lastDetachAnswer: 'unmeasured',
    detachKnownAtAnswer: 'unmeasured',
  });
  const forged = parsed(
    endLine('playwright-link-removal', true, {
      closeReason: SECRET,
      closeStage: SECRET,
      childKnown: 'yes',
      order: [SECRET, 'client socket closed', 'client socket closed'],
      fatalSite: SECRET,
      lastDetachAnswer: ID,
      detachKnownAtAnswer: 'true',
      extra: ID,
    })
  );
  assert.deepEqual(forged.body, {
    closeReason: 'unmeasured',
    closeStage: 'unmeasured',
    childKnown: false,
    order: ['client socket closed'],
    fatalSite: 'unmeasured',
    lastDetachAnswer: 'unmeasured',
    detachKnownAtAnswer: 'unmeasured',
  });
  assert.deepEqual(
    endLine('playwright-link-removal', true, undefined) &&
      parsed(endLine('playwright-link-removal', true, undefined)).body,
    {
      closeReason: 'unmeasured',
      closeStage: 'unmeasured',
      childKnown: false,
      order: [],
      fatalSite: 'unmeasured',
      lastDetachAnswer: 'unmeasured',
      detachKnownAtAnswer: 'unmeasured',
    }
  );
  assert.equal(END_EVENTS.length, new Set(END_EVENTS).size);
  assert.equal(END_STAGES.length, new Set(END_STAGES).size);
});

test('the guard close site and private detach answer map only to fixed names', () => {
  const read = (value) => {
    const end = connectionEnd(UNGUARDED);
    end.guard(value);
    return parsed(endLine('puppeteer-link-removal', true, end.report())).body;
  };
  assert.deepEqual(
    [read([1, 2, false]), read([null, null, null]), read([99, 99, true]), read(SECRET)].map(
      ({ fatalSite, lastDetachAnswer, detachKnownAtAnswer }) => [
        fatalSite,
        lastDetachAnswer,
        detachKnownAtAnswer,
      ]
    ),
    [
      ['detachPrivate', 'error reply', false],
      ['none', 'none', 'unmeasured'],
      ['other', 'other', true],
      ['unmeasured', 'unmeasured', 'unmeasured'],
    ]
  );
  assert.equal(DETACH_ANSWERS.length, 6);
});

test('the fatal site build marks each fatal close by its method and the detach answer', () => {
  const detach =
    '    const answer = await this.call(' +
    "'Target.detachFromTarget', { sessionId }).catch(() => null);";
  const source = FATAL_SITES.map(
    (name, i) =>
      '  ' +
      (i % 2 ? 'async ' : '') +
      name +
      '(sessionId) {\n' +
      (name === 'detachPrivate' ? detach + '\n' : '') +
      '    if (x) this.fatalClose();\n  }'
  ).join('\n\n');
  const built = fatalSiteBuild(source);
  FATAL_SITES.forEach((_, i) =>
    assert.ok(built.includes('(globalThis.stockFatalSite ??= ' + i + ', this.fatalClose())'))
  );
  assert.equal(built.split('stockDetachAnswer').length, 2);
  const restored = built
    .replace(/\(globalThis\.stockFatalSite \?\?= \d, (this\.fatalClose\(\))\)/g, '$1')
    .replace(/globalThis\.stockDetach[^\n]*/, '');
  assert.equal(restored, source);
  assert.throws(() => fatalSiteBuild(source.replace(detach, '')), /one private detach anchor/);
  assert.throws(
    () => fatalSiteBuild(source.replace('sendOwned', 'renamed')),
    /the fatal close sites changed/
  );
});
