import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  connectionEnd,
  DETACH_ANSWERS,
  DETACH_ARRIVALS,
  DETACH_CALLERS,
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
    'detachCaller',
    'detachKnownAtAnswer',
    'fatalSite',
    'lastDetachAnswer',
    'order',
    'privateDetachArrival',
    'privateDetachAtRoot',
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
    detachCaller: 'unmeasured',
    privateDetachArrival: 'unmeasured',
    privateDetachAtRoot: 'unmeasured',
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
    detachCaller: 'unmeasured',
    privateDetachArrival: 'unmeasured',
    privateDetachAtRoot: 'unmeasured',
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
      detachCaller: SECRET,
      privateDetachArrival: ID,
      privateDetachAtRoot: 1,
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
    detachCaller: 'unmeasured',
    privateDetachArrival: 'unmeasured',
    privateDetachAtRoot: 'unmeasured',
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
      detachCaller: 'unmeasured',
      privateDetachArrival: 'unmeasured',
      privateDetachAtRoot: 'unmeasured',
    }
  );
  assert.equal(END_EVENTS.length, new Set(END_EVENTS).size);
  assert.equal(END_STAGES.length, new Set(END_STAGES).size);
});

test('the guard close site and private detach facts map only to fixed names', () => {
  const read = (value) => {
    const end = connectionEnd(UNGUARDED);
    end.guard(value);
    const body = parsed(endLine('puppeteer-link-removal', true, end.report())).body;
    return [
      body.fatalSite,
      body.lastDetachAnswer,
      body.detachKnownAtAnswer,
      body.detachCaller,
      body.privateDetachArrival,
      body.privateDetachAtRoot,
    ];
  };
  assert.deepEqual(read([1, 2, false, 1, 0, false]), [
    'detachPrivate',
    'error reply',
    false,
    'guardian retirement',
    'not before reply',
    false,
  ]);
  assert.deepEqual(read([null, null, null, null, null, null]), [
    'none',
    'none',
    'unmeasured',
    'none',
    'none',
    'unmeasured',
  ]);
  assert.deepEqual(read([99, 99, true, 99, 99, true]), [
    'other',
    'other',
    true,
    'other',
    'other',
    true,
  ]);
  assert.deepEqual(read(SECRET), Array(6).fill('unmeasured'));
  assert.deepEqual(read([0, 5, true, 3, 2, 'x']).slice(3), [
    'private inspection release',
    'between dispatch and reply',
    'unmeasured',
  ]);
  assert.equal(DETACH_ANSWERS.length, 6);
  assert.equal(DETACH_CALLERS.length, 4);
  assert.equal(DETACH_ARRIVALS.length, 3);
});

test('the fatal site build marks each fatal close, detach caller and private detach arrival', () => {
  const detach =
    '    const answer = await this.call(' +
    "'Target.detachFromTarget', { sessionId }).catch(() => null);";
  const callers = [
    '        await this.detachPrivate(session, ownsSession && retired?.nav === nav && retired);',
    '      await this.detachPrivate(session);',
    '      x = this.detachPrivate(session, undefined, inspection);',
  ];
  const received =
    '  received(text, eligible, tabReceipt, stamp, original) {\n    const message = parse(text);';
  const source = [
    ...FATAL_SITES.map(
      (name, i) =>
        '  ' +
        (i % 2 ? 'async ' : '') +
        name +
        (name === 'detachPrivate' ? '(sessionId, retired, release)' : '(sessionId)') +
        ' {\n' +
        (name === 'detachPrivate' ? detach + '\n' : '') +
        (callers[i] ? callers[i] + '\n' : '') +
        '    if (x) this.fatalClose();\n  }'
    ),
    received + '\n    return message;\n  }',
  ].join('\n\n');
  const built = fatalSiteBuild(source);
  FATAL_SITES.forEach((_, i) =>
    assert.ok(built.includes('(globalThis.stockFatalSite ??= ' + i + ', this.fatalClose())'))
  );
  [1, 2, 3].forEach((n) => assert.ok(built.includes('(this.stockCaller = ' + n + ')')));
  assert.equal(built.split('stockDetachAnswer').length, 2);
  assert.equal(built.split('globalThis.stockDetachArrival').length, 2);
  assert.equal(built.split('this.stockArrived ??= new Set()').length, 2);
  assert.equal(built.split('\n').length, source.split('\n').length + 2);
  const marked = /stockFatalSite|stockCaller|stockDetach|stockArrived|stockRootArrived/;
  for (const line of source.split('\n'))
    if (!line.includes('fatalClose') && !line.includes('detachPrivate('))
      assert.ok(built.split('\n').some((b) => b.startsWith(line)), 'kept: ' + line.trim());
  assert.ok(built.split('\n').filter((b) => marked.test(b)).length >= 12);
  assert.throws(() => fatalSiteBuild(source.replace(detach, '')), /one private detach anchor/);
  assert.throws(() => fatalSiteBuild(source.replace(callers[1], '')), /one anchor/);
  assert.throws(() => fatalSiteBuild(source.replace(received, '')), /one anchor/);
  assert.throws(
    () => fatalSiteBuild(source.replace('sendOwned', 'renamed')),
    /the fatal close sites changed/
  );
});
