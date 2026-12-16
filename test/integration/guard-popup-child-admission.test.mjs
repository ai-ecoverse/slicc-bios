import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { BLANKED, SIGNIN_HELD, guardProtected as stockGuard } from '../../src/seed/guard.js';
import { hold } from '../../src/seed/held.js';

const SEED = new URL('../../src/seed/', import.meta.url);
const OWN = 'https://protected.invalid';
const DESTINATION = `${OWN}/doc`;
const ORDINARY = 'https://ordinary.invalid/doc';
const EARLIER = 'https://ordinary.invalid/earlier';
const HEALTHY = 'https://ordinary.invalid/next';
const ERROR_PAGE = 'chrome-error://chromewebdata/';
const LAG = 8000;
const GUARD_IDS = 2 ** 30;
const ERROR_TEXT = 'error-document-text';

const flush = () => new Promise((resolve) => setImmediate(resolve));

const EVENT = `      if (await this.watch(params.sessionId, info.targetId, sessionId, undefined, notice))
        await this.showAttachment(message, info, notice);
      else void this.reprove(message);`;

const MUTANTS = {
  'early-admission': [
    [EVENT, `      this.shown.add(params.sessionId);\n      this.shownTarget(message, info);`],
  ],
  'no-cut': [
    [
      '  cut(sessionId, parent, guardTarget = true) {\n    this.quarantined.delete(sessionId);',
      '  cut(sessionId, parent, guardTarget = true) {\n    return;\n    this.quarantined.delete(sessionId);',
    ],
  ],
  'pass-through': [
    [
      EVENT,
      EVENT.replace('else void this.reprove(message);', 'else this.shownTarget(message, info);'),
    ],
  ],
  'query-neutral-only': [
    ["const url = this.is.targetClass({ url: failed }).origin ?? '';", 'const url = ERROR_PAGE;'],
  ],
  'undo-keeps-proof': [
    [
      '    this.shown.delete(sessionId);\n    this.watching.delete(sessionId);\n',
      '    this.shown.delete(sessionId);\n',
    ],
  ],
  'undo-keeps-record': [['    if (nav) nav.admitted = false;\n', '']],
  'blank-without-parent-publication': [
    [
      'if (outer !== undefined && !this.published.has(outer) && this.watching.has(outer))',
      'if (false)',
    ],
  ],
  'detach-needs-record': [
    [
      '    this.detachedSessions.add(sessionId);\n    this.discardPending(sessionId);',
      '    if (this.sessions.has(sessionId)) this.detachedSessions.add(sessionId);\n    this.discardPending(sessionId);',
    ],
  ],
  'publish-unchecked': [
    [
      `    return (
      this.live(sessionId, targetId) &&
      this.sessions.get(sessionId) === entry &&
      !this.detachedSessions.has(sessionId)
    );`,
      '    return true;',
    ],
  ],
  'detached-admitted': [
    [
      '        entry.targetId === targetId &&\n        !this.detachedSessions.has(sessionId)',
      '        entry.targetId === targetId',
    ],
  ],
};

registerHooks({
  resolve(specifier, context, next) {
    const mutant = context.parentURL && URL.parse(context.parentURL)?.searchParams.get('mutant');
    const resolved = next(specifier, context);
    if (!mutant || !MUTANTS[mutant] || specifier !== './guard.js') return resolved;
    return { ...resolved, url: `${resolved.url}?mutant=${mutant}` };
  },
  load(url, context, next) {
    const mutant = URL.parse(url)?.searchParams.get('mutant');
    const loaded = next(url, context);
    if (!mutant || !MUTANTS[mutant] || !url.split('?')[0].endsWith('/guard.js')) return loaded;
    let source = String(loaded.source);
    for (const [from, to] of MUTANTS[mutant]) {
      assert.ok(source.includes(from), `mutant ${mutant}: patch site missing`);
      source = source.replace(from, to);
    }
    return { ...loaded, source };
  },
});

const loadGuard = async (mutant) =>
  mutant
    ? (await import(`${new URL('guard.js', SEED).href}?mutant=${mutant}`)).guardProtected
    : stockGuard;

let runs = 0;

function names() {
  runs += 1;
  return {
    popup: `popup-${runs}`,
    opener: `opener-${runs}`,
    child: `child-${runs}`,
    explicit: `explicit-${runs}`,
    auto: `auto-${runs}`,
  };
}

const commands = (ids) => [
  ['Runtime.evaluate', { expression: 'document.documentElement.outerHTML', returnByValue: true }],
  ['Runtime.addBinding', { name: 'childBinding' }],
  ['Page.navigate', { url: ORDINARY }],
  [
    'Page.addScriptToEvaluateOnNewDocument',
    { source: 'document.documentElement.dataset.k = "1"', runImmediately: true },
  ],
  ['DOM.getDocument', { depth: -1 }],
  ['DOM.querySelector', { nodeId: 1, selector: 'body' }],
  ['Target.closeTarget', { targetId: ids.popup }],
  ['Target.attachToTarget', { targetId: ids.popup, flatten: true }],
  ['Fetch.enable', { patterns: [{ urlPattern: '*' }] }],
];

function browser(t, protect, ids, options) {
  const { lag = 0 } = options;
  const sessions = new Map();
  const sent = [];
  const reached = [];
  const delivered = [];
  const pending = new Map();
  const held = [];
  const docs = [];
  const decisions = new Map();
  let hold = () => false;
  let failTree = () => false;
  let next = 1000;
  let loaders = 0;
  let requests = 0;
  let guardSessions = 0;
  let captured;
  const key = (id, sessionId) => JSON.stringify([sessionId ?? null, id]);
  const pages = {
    [ids.opener]: {
      info: { targetId: ids.opener, type: 'page', url: options.openerUrl, title: '' },
      doc: { url: options.openerUrl, loaderId: 'opener-loader', text: '' },
      history: [{ id: 1, url: options.openerUrl, userTypedURL: options.openerUrl, title: '' }],
    },
    [ids.popup]: {
      info: {
        targetId: ids.popup,
        type: 'page',
        url: '',
        title: '',
        openerId: ids.opener,
        canAccessOpener: true,
        attached: false,
        browserContextId: 'context',
      },
      doc: { url: 'about:blank', loaderId: 'popup-initial', text: '' },
      history: [...(options.history ?? [])],
    },
  };
  const frameOf = (targetId) => {
    const { doc } = pages[targetId];
    const origin = URL.parse(doc.url)?.origin;
    return {
      id: targetId,
      url: doc.url,
      securityOrigin: doc.error || !origin || origin === 'null' ? '://' : origin,
      loaderId: doc.loaderId,
      ...(doc.unreachableUrl && !options.omitUnreachable
        ? { unreachableUrl: doc.unreachableUrl }
        : {}),
    };
  };
  const emit = (message) => raw.onmessage(JSON.stringify(message));
  const sessionsOf = (targetId) => [...sessions].filter(([, entry]) => entry.targetId === targetId);
  function commit(targetId, doc, entry) {
    const page = pages[targetId];
    page.doc = { ...doc, loaderId: `loader-${++loaders}` };
    page.info = { ...page.info, url: doc.url, title: doc.title ?? doc.url };
    page.history.push({ id: page.history.length + 1, ...entry });
    docs.push({ targetId, ...page.doc });
    for (const [sessionId, session] of sessionsOf(targetId))
      if (session.page && !options.quietFrames)
        emit({
          method: 'Page.frameNavigated',
          sessionId,
          params: { frame: frameOf(targetId), type: 'Navigation' },
        });
    emit({ method: 'Target.targetInfoChanged', params: { targetInfo: { ...page.info } } });
  }
  function land(targetId, url) {
    if (url === BLANKED)
      return commit(
        targetId,
        { url, title: 'blocked', text: '' },
        { url, userTypedURL: url, title: 'blocked' }
      );
    commit(targetId, { url, title: url, text: '' }, { url, userTypedURL: url, title: '' });
  }
  function fail(targetId, url) {
    commit(
      targetId,
      {
        url: ERROR_PAGE,
        title: new URL(url).host,
        unreachableUrl: url,
        error: true,
        text: `${ERROR_TEXT} ${new URL(url).host}`,
      },
      options.errorEntry ?? { url, userTypedURL: url, title: '' }
    );
  }
  function navigate(targetId, url) {
    if (options.unseenFailure && url === DESTINATION) return fail(targetId, url);
    const armed = sessionsOf(targetId).find(([, entry]) => entry.fetch);
    if (!armed || url.startsWith('data:')) return land(targetId, url);
    const requestId = `request-${++requests}`;
    decisions.set(requestId, { targetId, url });
    emit({
      method: 'Fetch.requestPaused',
      sessionId: armed[0],
      params: {
        requestId,
        request: { url, method: 'GET', headers: {} },
        frameId: targetId,
        resourceType: 'Document',
        networkId: requestId,
      },
    });
  }
  const raw = {
    captureGuard(instance) {
      captured = instance;
    },
    send(text) {
      const message = JSON.parse(text);
      sent.push(message);
      if (message.id < GUARD_IDS) {
        const targetId = message.params?.targetId ?? sessions.get(message.sessionId)?.targetId;
        reached.push({ message, doc: pages[targetId]?.doc });
      }
      if (hold(message)) return void held.push(message);
      if (message.method === 'Target.detachFromTarget' && lag) {
        setTimeout(() => respond(message), lag);
        return;
      }
      queueMicrotask(() => respond(message));
    },
    close() {},
  };
  const guard = protect(raw, OWN, new Map());
  guard.onmessage = (text) => {
    const message = JSON.parse(text);
    delivered.push(message);
    pending.get(key(message.id, message.sessionId))?.(message);
    pending.delete(key(message.id, message.sessionId));
  };
  t.after(() => guard.close());
  function respond(message, payload) {
    const { id, method, params = {}, sessionId } = message;
    const reply = (body) => emit({ id, ...(sessionId ? { sessionId } : {}), ...body });
    if (payload) return reply(payload);
    const session = sessions.get(sessionId);
    if (sessionId && !session)
      return reply({ error: { code: -32001, message: 'Session with given id not found.' } });
    const targetId = params.targetId ?? session?.targetId;
    const page = pages[targetId];
    if (method === 'Target.attachToTarget') {
      const attached =
        id >= GUARD_IDS ? `guard-${targetId}-${++guardSessions}` : `client-${targetId}-${id}`;
      sessions.set(attached, { targetId, parent: sessionId });
      return reply({ result: { sessionId: attached } });
    }
    if (method === 'Target.detachFromTarget') {
      reply({ result: {} });
      const detached = sessions.get(params.sessionId);
      if (sessions.delete(params.sessionId))
        emit({
          method: 'Target.detachedFromTarget',
          ...(detached.parent ? { sessionId: detached.parent } : {}),
          params: { sessionId: params.sessionId, targetId: detached.targetId },
        });
      return;
    }
    if (method === 'Target.getTargetInfo')
      return reply({ result: { targetInfo: { ...page.info } } });
    if (method === 'Target.getTargets')
      return reply({
        result: { targetInfos: Object.values(pages).map((entry) => ({ ...entry.info })) },
      });
    if (method === 'Page.enable' || method === 'Fetch.enable') {
      session[method === 'Page.enable' ? 'page' : 'fetch'] = true;
      return reply({ result: {} });
    }
    if (method === 'Fetch.failRequest' || method === 'Fetch.continueRequest') {
      const decision = decisions.get(params.requestId);
      decisions.delete(params.requestId);
      reply({ result: {} });
      if (decision && (method === 'Fetch.failRequest' || options.failing?.includes(decision.url)))
        fail(decision.targetId, decision.url);
      else if (decision) land(decision.targetId, decision.url);
      return;
    }
    if (method === 'Page.getFrameTree' && failTree(message)) {
      failTree = () => false;
      return reply({ error: { code: -32000, message: 'frame tree unavailable' } });
    }
    if (method === 'Page.getFrameTree')
      return reply({ result: { frameTree: { frame: frameOf(targetId) } } });
    if (method === 'Page.getNavigationHistory')
      return reply({
        result: options.noIndex
          ? { entries: page.history }
          : { currentIndex: Math.max(0, page.history.length - 1), entries: page.history },
      });
    if (method === 'Page.navigate') {
      reply({ result: { frameId: targetId, loaderId: `loader-${loaders + 1}` } });
      if (id >= GUARD_IDS || params.url === HEALTHY)
        queueMicrotask(() => navigate(targetId, params.url));
      return;
    }
    if (method === 'Runtime.evaluate')
      return reply({ result: { result: { type: 'string', value: page.doc.text } } });
    if (method === 'DOM.getDocument')
      return reply({
        result: {
          root: {
            nodeId: 1,
            nodeName: '#document',
            documentURL: page.doc.url,
            children: [{ nodeId: 2, nodeName: 'BODY', nodeValue: page.doc.text }],
          },
        },
      });
    if (method === 'DOM.querySelector') return reply({ result: { nodeId: 2 } });
    if (method === 'Page.addScriptToEvaluateOnNewDocument')
      return reply({ result: { identifier: '1' } });
    return reply({ result: {} });
  }
  function request(method, params = {}, sessionId) {
    const id = ++next;
    const answer = new Promise((resolve) => pending.set(key(id, sessionId), resolve));
    guard.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return { id, answer };
  }
  return {
    options,
    frameOf,
    pages,
    sessions,
    sent,
    reached,
    delivered,
    held,
    docs,
    emit,
    request,
    navigate,
    guard: () => captured,
    hold(fn) {
      hold = fn;
    },
    failTreeOnce(fn) {
      failTree = fn;
    },
    release(message, payload) {
      held.splice(held.indexOf(message), 1);
      respond(message, payload);
    },
    detached(sessionId, keep = false) {
      const entry = sessions.get(sessionId);
      if (!keep) sessions.delete(sessionId);
      emit({
        method: 'Target.detachedFromTarget',
        params: { sessionId, targetId: entry?.targetId },
      });
    },
    attached(sessionId, info) {
      sessions.set(sessionId, { targetId: info.targetId });
      emit({
        method: 'Target.attachedToTarget',
        params: { sessionId, targetInfo: { ...info, attached: true }, waitingForDebugger: false },
      });
    },
  };
}

async function until(timers, ready, ms = 60000) {
  for (let left = ms; left > 0 && !ready(); left -= 100) {
    await flush();
    if (!ready()) timers.tick(100);
  }
  await flush();
  return ready();
}

async function advance(timers, ms) {
  for (let left = ms; left > 0; left -= 100) {
    timers.tick(Math.min(100, left));
    await flush();
  }
}

async function settle(timers, answer) {
  let done = false;
  let value;
  void answer.then((result) => {
    done = true;
    value = result;
  });
  await until(timers, () => done);
  return value;
}

function state(guard, sessionId) {
  if (guard.blocked.has(sessionId)) return 'cut';
  if (guard.gone.has(sessionId)) return 'gone';
  if (guard.shown.has(sessionId)) return 'admitted';
  return 'hidden';
}

const errorInfo = (ids) => ({
  targetId: ids.popup,
  type: 'page',
  url: ERROR_PAGE,
  title: ERROR_PAGE,
  openerId: ids.opener,
  canAccessOpener: true,
  browserContextId: 'context',
});

async function opened(t, protect, options) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const timers = t.mock.timers;
  const ids = names();
  const openerUrl = options.opener === 'protected' ? `${OWN}/start` : ORDINARY;
  const wire = browser(t, protect, ids, {
    ...options,
    openerUrl,
    lag: options.detach === 'lagging' ? LAG : 0,
  });
  const auto = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
  const ok = async (method, params, sessionId) =>
    assert.equal(
      (await settle(timers, wire.request(method, params, sessionId).answer)).error,
      undefined
    );
  await ok('Target.setDiscoverTargets', { discover: true });
  await ok('Target.setAutoAttach', auto);
  const opener = await settle(
    timers,
    wire.request('Target.attachToTarget', { targetId: ids.opener, flatten: true }).answer
  );
  if (opener.result?.sessionId) await ok('Target.setAutoAttach', auto, opener.result.sessionId);
  const from = wire.delivered.length;
  options.beforeCreate?.(wire, ids);
  if (options.failEarly) wire.navigate(ids.popup, options.destination ?? DESTINATION);
  wire.emit({
    method: 'Target.targetCreated',
    params: { targetInfo: { ...wire.pages[ids.popup].info } },
  });
  wire.sessions.set(ids.auto, { targetId: ids.popup });
  wire.emit({
    method: 'Target.attachedToTarget',
    params: {
      sessionId: ids.auto,
      targetInfo: { ...wire.pages[ids.popup].info, attached: true },
      waitingForDebugger: true,
    },
  });
  if (options.unarmed) return { wire, timers, ids, from };
  assert.ok(
    await until(timers, () =>
      [...wire.sessions].some(
        ([id, entry]) => entry.targetId === ids.popup && entry.fetch && id.startsWith('guard-')
      )
    ),
    'the guard arms the popup'
  );
  if (!options.failEarly) wire.navigate(ids.popup, options.destination ?? DESTINATION);
  await until(timers, () => wire.pages[ids.popup].doc.url !== 'about:blank');
  return { wire, timers, ids, from };
}

async function replay(t, protect, variant) {
  const { wire, timers, ids, from } = await opened(t, protect, variant);
  if (variant.stage === 'replacement') {
    assert.ok(wire.pages[ids.popup].doc.error, 'the failed document is still current');
    await recoverPopup(wire, timers, ids);
  }
  const blanking = (message) =>
    variant.stage.startsWith('error') &&
    message.method === 'Page.navigate' &&
    message.id >= GUARD_IDS &&
    message.params?.url === BLANKED;
  const explicitAttach = (message) =>
    message.method === 'Target.attachToTarget' &&
    message.id < GUARD_IDS &&
    message.params?.targetId === ids.popup &&
    message.sessionId === undefined;
  wire.hold((message) => blanking(message) || explicitAttach(message));
  const explicit = wire.request('Target.attachToTarget', { targetId: ids.popup, flatten: true });
  let answered = false;
  void explicit.answer.then(() => {
    answered = true;
  });
  await until(timers, () => answered || wire.held.some(explicitAttach), 30000);
  wire.hold(blanking);
  const releaseExplicit = () => {
    const message = wire.held.find(explicitAttach);
    if (!message) return;
    wire.sessions.set(ids.explicit, { targetId: ids.popup });
    wire.release(message, { result: { sessionId: ids.explicit } });
  };
  const same = variant.order.startsWith('same-');
  const child = same ? ids.explicit : ids.child;
  let eventDoc;
  const early = () => {
    eventDoc = wire.pages[ids.popup].doc;
    wire.attached(
      child,
      variant.stage === 'replacement' ? { ...wire.pages[ids.popup].info } : errorInfo(ids)
    );
  };
  if (variant.stage === 'reserved') hold(ids.popup);
  if (variant.order.endsWith('reply-first')) {
    releaseExplicit();
    await flush();
    early();
  } else {
    early();
    await flush();
    releaseExplicit();
  }
  if (variant.stage === 'error') {
    await flush();
    wire.hold((message) => explicitAttach(message));
    for (const message of wire.held.filter(blanking)) wire.release(message);
  }
  const attach = await settle(timers, explicit.answer);
  if (variant.detachDuring) await variant.detachDuring(wire, timers, ids);
  await advance(timers, (variant.detach === 'lagging' ? LAG : 0) + 3000);
  const g = wire.guard();
  const admitted = state(g, child);
  const results = [];
  for (const [method, params] of commands(ids)) {
    const pinned =
      method === 'Fetch.enable' &&
      g.errorRecord(ids.popup)?.loaderId === wire.pages[ids.popup].doc.loaderId;
    const { id, answer } = wire.request(method, params, child);
    results.push({ method, id, pinned, reply: await settle(timers, answer) });
  }
  const granted = attach?.result?.sessionId;
  const grantedIds = [];
  if (granted && !same)
    for (const [method, params] of commands(ids)) {
      const { id, answer } = wire.request(method, params, granted);
      grantedIds.push({ method, id, reply: await settle(timers, answer) });
    }
  wire.hold(() => false);
  for (const message of wire.held.filter(blanking)) wire.release(message);
  await advance(timers, 12000);
  const events = wire.delivered
    .slice(from)
    .filter((message) => message.method)
    .map(({ method, params }) => [
      method,
      params.sessionId ?? params.targetId,
      params.targetInfo?.url,
      params.targetInfo?.title,
    ]);
  return {
    wire,
    timers,
    ids: { ...ids, child },
    from,
    attach,
    admitted,
    results,
    grantedIds,
    eventDoc,
    events,
  };
}

const ROWS = [];
for (const opener of ['protected', 'ordinary'])
  for (const detach of ['prompt', 'lagging'])
    for (const order of ['reply-first', 'event-first', 'same-reply-first', 'same-event-first'])
      for (const stage of ['error', 'reserved', 'replacement'])
        ROWS.push({ opener, detach, order, stage });

const CREATED = ['Target.targetCreated', undefined, '', ''];
const READS = ['Runtime.evaluate', 'DOM.getDocument', 'DOM.querySelector'];

function assertProjected(label, { wire, from }) {
  const visit = (value, key) => {
    if (typeof value === 'string' && value.includes(new URL(OWN).hostname)) {
      assert.ok(
        ['url', 'unreachableUrl', 'userTypedURL', 'securityOrigin', 'title'].includes(key),
        label + ': no name outside origin metadata'
      );
      assert.equal(value, OWN, label + ': only the origin is published');
    } else if (value && typeof value === 'object')
      for (const [k, v] of Object.entries(value)) visit(v, k);
  };
  const messages = wire.delivered.slice(from);
  visit(messages);
  assert.ok(!JSON.stringify(messages).includes(ERROR_TEXT), label + ': no error document content');
}

function assertNoReads(label, { wire }) {
  assert.deepEqual(
    wire.reached
      .filter(({ message, doc }) => doc?.error && READS.includes(message.method))
      .map(({ message }) => message.method),
    [],
    `${label}: no read reaches the error document`
  );
}

function assertRow(label, row, outcome) {
  const { wire, ids, events, admitted, attach, eventDoc, results } = outcome;
  const replacement = row.stage === 'replacement';
  const reserved = row.stage === 'reserved';
  const unsolicitedFailure = !replacement && ids.child !== ids.explicit;
  const allowed =
    reserved || unsolicitedFailure
      ? []
      : replacement
        ? REPLACEMENT_FORWARDS
        : [...RECOVERY, 'Fetch.enable'];
  assertProjected(label, outcome);
  assertNoReads(label, outcome);
  assert.equal(eventDoc.url, replacement ? HEALTHY : ERROR_PAGE, label + ': current document');
  assert.deepEqual(forwardedOn(wire, results), allowed, label + ': forwards');
  for (const { method, reply } of results) {
    if (allowed.includes(method) && (method !== 'Page.navigate' || replacement))
      assert.equal(reply?.error, undefined, method);
    else assert.match(reply?.error?.message ?? '', /^slicc: refused/, method);
  }
  const changes = [
    CREATED,
    ['Target.attachedToTarget', ids.auto, '', ''],
    ['Target.targetInfoChanged', undefined, OWN, OWN],
  ];
  if (replacement) changes.push(['Target.targetInfoChanged', undefined, HEALTHY, HEALTHY]);
  if (reserved) {
    assert.equal(attach.error?.message, SIGNIN_HELD);
    assert.equal(attach.result, undefined);
    assert.equal(admitted, 'cut');
  } else {
    assert.equal(attach.result?.sessionId, ids.explicit);
    if (unsolicitedFailure) {
      assert.notEqual(admitted, 'admitted', 'another attach to the same popup is not a grant');
      assert.deepEqual(announcements(wire, outcome.from, ids.child), []);
      assert.deepEqual(
        forwardedOn(wire, outcome.grantedIds),
        [...RECOVERY, 'Fetch.enable'],
        'the separately granted session retains its sealed recovery operations'
      );
    } else {
      assert.equal(admitted, 'admitted');
      const url = replacement ? HEALTHY : OWN;
      changes.push(['Target.attachedToTarget', ids.child, url, url]);
    }
  }
  assert.deepEqual(
    events.filter(([m]) => m !== 'Target.detachedFromTarget'),
    changes,
    label + ': ordered target publications'
  );
  assert.equal(wire.sent.some(blankNavigation), false, label + ': no private navigation');
}

for (const row of ROWS) {
  const label = `${row.opener} opener, ${row.detach} detach, ${row.order}, ${row.stage}`;
  test(`popup child: ${label}`, { timeout: 60000 }, async (t) => {
    assertRow(label, row, await replay(t, stockGuard, row));
  });
}

const REPLACEMENT_FORWARDS = [
  'Runtime.evaluate',
  'Page.navigate',
  'DOM.getDocument',
  'DOM.querySelector',
  'Target.closeTarget',
  'Target.attachToTarget',
  'Fetch.enable',
];

test('popup child: the initial, explicit and event sessions are usable after verified ordinary recovery', {
  timeout: 60000,
}, async (t) => {
  const outcome = await replay(t, stockGuard, {
    opener: 'ordinary',
    detach: 'prompt',
    order: 'event-first',
    stage: 'replacement',
  });
  const { wire, timers, ids, from, attach, grantedIds } = outcome;
  assertProjected('auto-attached replacement', outcome);
  assert.equal(outcome.admitted, 'admitted');
  assert.equal(attach.result?.sessionId, ids.explicit);
  assert.notEqual(ids.auto, ids.explicit);
  assert.deepEqual(
    wire.delivered
      .slice(from)
      .filter((message) => message.params?.targetInfo?.targetId === ids.popup)
      .map(({ method, params }) => [
        method,
        params.sessionId,
        params.targetInfo.url,
        params.targetInfo.title,
        params.waitingForDebugger,
      ]),
    [
      ['Target.targetCreated', undefined, '', '', undefined],
      ['Target.attachedToTarget', ids.auto, '', '', true],
      ['Target.targetInfoChanged', undefined, OWN, OWN, undefined],
      ['Target.targetInfoChanged', undefined, HEALTHY, HEALTHY, undefined],
      ['Target.attachedToTarget', ids.child, HEALTHY, HEALTHY, false],
    ],
    'the popup is announced on each page it reaches'
  );
  const armed = wire.sent.findIndex(
    (m) => m.method === 'Fetch.enable' && String(m.sessionId).startsWith(`guard-${ids.popup}-`)
  );
  const resumes = wire.sent.filter(
    (m) => m.method === 'Runtime.runIfWaitingForDebugger' && m.sessionId === ids.auto
  );
  assert.equal(resumes.length, 1);
  assert.ok(armed >= 0 && wire.sent.indexOf(resumes[0]) > armed);
  assert.deepEqual(
    forwardedOn(wire, outcome.results),
    REPLACEMENT_FORWARDS,
    'the child session forwards what the replacement allows'
  );
  const autoIds = [];
  const replies = [];
  for (const [method, params] of commands(ids)) {
    const { id, answer } = wire.request(method, params, ids.auto);
    autoIds.push({ method, id });
    replies.push([method, await settle(timers, answer)]);
  }
  const forwarded = (sent) =>
    sent
      .filter(({ id }) => wire.reached.some(({ message }) => message.id === id))
      .map(({ method }) => method);
  assert.deepEqual(
    forwarded(autoIds),
    REPLACEMENT_FORWARDS,
    'the auto session forwards what the replacement allows'
  );
  assert.deepEqual(
    forwarded(grantedIds),
    REPLACEMENT_FORWARDS,
    'the explicit session forwards the same'
  );
  assert.deepEqual(
    wire.reached
      .filter(
        ({ message }) =>
          message.sessionId === ids.auto && autoIds.some(({ id }) => id === message.id)
      )
      .map(({ doc }) => doc.url)
      .filter((url) => url !== HEALTHY),
    [],
    'every command on the auto session lands on the verified replacement'
  );
  for (const [method, reply] of replies) {
    if (REPLACEMENT_FORWARDS.includes(method)) assert.equal(reply.error, undefined, method);
    else assert.match(reply.error?.message ?? '', /^slicc: refused/, method);
  }
  assert.ok(!JSON.stringify(replies).includes(ERROR_TEXT));
});

const guardSession = (ids) => (message) =>
  message.id >= GUARD_IDS && String(message.sessionId).startsWith(`guard-${ids.popup}-`);
const blankNavigation = (message) =>
  message.method === 'Page.navigate' && message.id >= GUARD_IDS && message.params?.url === BLANKED;

async function commandsOn(wire, timers, sessionId, ids) {
  const results = [];
  for (const [method, params] of commands(ids)) {
    const document = wire.pages[ids.popup].doc;
    const { id, answer } = wire.request(method, params, sessionId);
    results.push({ method, id, document, reply: await settle(timers, answer) });
  }
  return results;
}

function announcements(wire, from, sessionId) {
  return wire.delivered
    .slice(from)
    .filter(
      (message) =>
        message.method === 'Target.attachedToTarget' && message.params.sessionId === sessionId
    )
    .map(({ params }) => [params.targetInfo.url, params.targetInfo.title]);
}

function forwardedOn(wire, results) {
  return results
    .filter(({ id }) => wire.reached.some(({ message }) => message.id === id))
    .map(({ method }) => method);
}

async function healthyCommit(wire, timers, ids) {
  wire.navigate(ids.popup, HEALTHY);
  assert.ok(
    await until(timers, () => wire.pages[ids.popup].doc.url === HEALTHY, 30000),
    'the healthy page commits'
  );
}

async function recoverPopup(wire, timers, ids) {
  const ack = await settle(
    timers,
    wire.request('Page.navigate', { url: HEALTHY }, ids.auto).answer
  );
  assert.equal(ack?.error, undefined, 'a checked ordinary recovery navigation was forwarded');
  assert.equal(ack.result.loaderId, wire.pages[ids.popup].doc.loaderId);
  assert.equal(wire.pages[ids.popup].doc.url, HEALTHY);
}

async function lateAfterHealthy(t, protect) {
  const { wire, timers, ids, from } = await opened(t, protect, { opener: 'ordinary' });
  assert.ok(wire.pages[ids.popup].doc.error);
  assert.equal(wire.sent.some(blankNavigation), false);
  await recoverPopup(wire, timers, ids);
  await advance(timers, 1000);
  wire.attached(ids.child, errorInfo(ids));
  await advance(timers, 3000);
  return { wire, timers, ids, from };
}

async function healthyAfterError(t, protect) {
  const { wire, timers, ids, from } = await opened(t, protect, {
    opener: 'ordinary',
    beforeCreate: (fake) => fake.hold(blankNavigation),
  });
  assert.ok(wire.pages[ids.popup].doc.error, 'the error document is current');
  wire.attached(ids.child, errorInfo(ids));
  await advance(timers, 1000);
  wire.hold(() => false);
  for (const message of wire.held.filter(blankNavigation)) wire.release(message);
  assert.ok(wire.pages[ids.popup].doc.error);
  assert.equal(wire.sent.some(blankNavigation), false);
  await advance(timers, 1000);
  assert.deepEqual(announcements(wire, from, ids.child), [], 'no notice on the sealed loader');
  await recoverPopup(wire, timers, ids);
  await advance(timers, 3000);
  const results = await commandsOn(wire, timers, ids.child, ids);
  return { wire, timers, ids, from, results };
}

test('a pending sealed popup notice can publish the verified blocked replacement', async (t) => {
  const { wire, timers, ids, from } = await opened(t, stockGuard, { opener: 'ordinary' });
  assert.ok(wire.pages[ids.popup].doc.error);
  wire.attached(ids.child, errorInfo(ids));
  assert.ok(
    await until(timers, () => wire.guard().sessions.get(ids.child)?.popupNotice),
    'the unsolicited attachment is pending'
  );
  assert.deepEqual(announcements(wire, from, ids.child), []);
  wire.navigate(ids.popup, BLANKED);
  assert.ok(
    await until(timers, () => announcements(wire, from, ids.child).length),
    'the verified blocked page is announced'
  );
  assert.deepEqual(announcements(wire, from, ids.child), [[BLANKED, 'blocked']]);
});

for (const end of ['detached', 'destroyed', 'expired', 'held during proof', 'different root']) {
  test(`pending sealed popup notice: ${end}`, { timeout: 60000 }, async (t) => {
    const { wire, timers, ids, from } = await opened(t, stockGuard, { opener: 'ordinary' });
    assert.ok(wire.pages[ids.popup].doc.error);
    wire.attached(ids.child, errorInfo(ids));
    assert.ok(
      await until(timers, () => wire.guard().sessions.get(ids.child)?.popupNotice),
      'the unsolicited attachment is pending'
    );
    assert.deepEqual(announcements(wire, from, ids.child), []);
    const proof = (m) => m.sessionId === ids.child && m.method === 'Page.getFrameTree';
    if (end === 'detached') wire.detached(ids.child);
    else if (end === 'destroyed')
      wire.emit({ method: 'Target.targetDestroyed', params: { targetId: ids.popup } });
    else if (end === 'expired') {
      assert.ok(
        await until(timers, () =>
          wire.sent.some(
            (m) => m.method === 'Target.detachFromTarget' && m.params.sessionId === ids.child
          )
        ),
        'the unpublished session is detached at its deadline'
      );
    } else wire.hold(proof);
    if (end !== 'destroyed') await healthyCommit(wire, timers, ids);
    if (end === 'held during proof' || end === 'different root') {
      assert.ok(await until(timers, () => wire.held.some(proof)), 'replacement proof is pending');
      if (end === 'held during proof') hold(ids.popup);
      wire.hold(() => false);
      const frame = wire.frameOf(ids.popup);
      if (end === 'different root') frame.id = ids.opener;
      wire.release(wire.held.find(proof), { result: { frameTree: { frame } } });
    }
    assert.ok(
      await until(timers, () => !wire.guard().sessions.get(ids.child)?.popupNotice),
      'the pending notice was dropped'
    );
    assert.deepEqual(announcements(wire, from, ids.child), []);
    assert.ok(!wire.guard().published.has(ids.child));
    assert.ok(
      !wire.delivered
        .slice(from)
        .some((m) => m.method === 'Target.detachedFromTarget' && m.params.sessionId === ids.child),
      'a never-published session has no public detach'
    );
  });
}

async function failedRead(t, protect) {
  const { wire, timers, ids, from } = await opened(t, protect, {
    opener: 'ordinary',
    destination: EARLIER,
  });
  assert.ok(await until(timers, () => wire.guard().shown.has(ids.auto), 20000));
  Object.assign(wire.options, {
    unseenFailure: true,
    quietFrames: true,
    omitUnreachable: true,
    errorEntry: { url: DESTINATION, userTypedURL: HEALTHY, title: '' },
  });
  wire.navigate(ids.popup, DESTINATION);
  assert.ok(wire.pages[ids.popup].doc.error, 'the error document is current');
  wire.failTreeOnce(guardSession(ids));
  wire.attached(ids.child, { ...errorInfo(ids), url: EARLIER, title: '' });
  await advance(timers, 3000);
  const admitted = state(wire.guard(), ids.child);
  const results = await commandsOn(wire, timers, ids.child, ids);
  return { wire, timers, ids, from, results, admitted };
}

const HISTORY = {
  'current entry names an ordinary page': {
    errorEntry: { url: DESTINATION, userTypedURL: EARLIER, title: '' },
  },
  'current entry unusable': {
    history: [{ id: 0, url: EARLIER, userTypedURL: EARLIER, title: '' }],
    errorEntry: { url: ERROR_PAGE, userTypedURL: '', title: '' },
  },
  'no current index': {
    noIndex: true,
    history: [{ id: 0, url: EARLIER, userTypedURL: EARLIER, title: '' }],
    errorEntry: { url: ERROR_PAGE, userTypedURL: '', title: '' },
  },
};

async function historyShape(t, protect, shape) {
  return replay(t, protect, {
    ...EVIDENCE_ROW,
    unseenFailure: true,
    failEarly: true,
    omitUnreachable: true,
    ...HISTORY[shape],
  });
}

async function staleHint(t, protect) {
  const { wire, timers, ids, from } = await opened(t, protect, {
    opener: 'ordinary',
    destination: EARLIER,
    failing: [EARLIER],
  });
  await advance(timers, 3000);
  let errorHint = false;
  const stale = wire.frameOf(ids.popup);
  wire.hold((message) => {
    if (!errorHint || message.method !== 'Page.getFrameTree' || !guardSession(ids)(message))
      return false;
    return wire.pages[ids.popup].doc.error === true;
  });
  const mark = wire.delivered.length;
  errorHint = true;
  wire.emit({
    method: 'Target.targetInfoChanged',
    params: { targetInfo: { ...wire.pages[ids.popup].info } },
  });
  await advance(timers, 200);
  errorHint = false;
  wire.options.quietFrames = true;
  await healthyCommit(wire, timers, ids);
  await advance(timers, 500);
  wire.hold(() => false);
  for (const message of [...wire.held])
    wire.release(message, { result: { frameTree: { frame: stale } } });
  await advance(timers, 3000);
  const hints = wire.delivered
    .slice(mark)
    .filter((message) => message.method === 'Target.targetInfoChanged')
    .map(({ params }) => params.targetInfo.url);
  return { wire, ids, from, hints };
}

async function queried(t, protect) {
  const { wire, timers, ids } = await opened(t, protect, {
    opener: 'ordinary',
    beforeCreate: (fake) => fake.hold(blankNavigation),
  });
  assert.ok(wire.pages[ids.popup].doc.error, 'the error document is current');
  wire.attached(ids.child, errorInfo(ids));
  await advance(timers, 1000);
  const info = await settle(
    timers,
    wire.request('Target.getTargetInfo', { targetId: ids.popup }).answer
  );
  const listed = await settle(timers, wire.request('Target.getTargets').answer);
  return {
    info: info.result?.targetInfo,
    row: listed.result?.targetInfos?.find((entry) => entry.targetId === ids.popup),
  };
}

async function detachedDuringBlankPublication(t, protect) {
  const { wire, timers, ids, from } = await opened(t, protect, {
    opener: 'ordinary',
    destination: EARLIER,
  });
  await advance(timers, 3000);
  const empty = `${ids.child}-empty`;
  const guard = wire.guard();
  const outer = `${ids.popup}-outer`;
  guard.sessions.set(outer, { targetId: ids.opener });
  guard.shown.add(outer);
  let release;
  guard.watching.set(
    outer,
    new Promise((ok) => {
      release = ok;
    })
  );
  wire.sessions.set(empty, { targetId: ids.popup, parent: outer });
  wire.emit({
    method: 'Target.attachedToTarget',
    sessionId: outer,
    params: {
      sessionId: empty,
      targetInfo: { ...wire.pages[ids.popup].info, url: '', title: '', attached: true },
      waitingForDebugger: false,
    },
  });
  const held = await until(
    timers,
    () => guard.shown.has(empty) && guard.sessions.get(empty)?.announced,
    20000
  );
  wire.detached(empty);
  await advance(timers, 200);
  guard.published.add(outer);
  release(true);
  await advance(timers, 3000);
  return { wire, from, held, announced: announcements(wire, from, empty) };
}

async function detachedBeforeProof(t, protect) {
  const { wire, timers, ids, from } = await opened(t, protect, {
    opener: 'ordinary',
    destination: EARLIER,
  });
  assert.ok(await until(timers, () => wire.guard().shown.has(ids.auto), 20000));
  wire.attached(ids.child, { ...wire.pages[ids.popup].info });
  wire.detached(ids.child, true);
  const recorded = wire.guard().detachedSessions.has(ids.child);
  await advance(timers, 3000);
  const mark = wire.reached.length;
  const results = await commandsOn(wire, timers, ids.child, ids);
  return { wire, ids, from, mark, results, recorded };
}

const EVIDENCE = {
  'current entry unusable': {
    unseenFailure: true,
    failEarly: true,
    omitUnreachable: true,
    history: [{ id: 0, url: EARLIER, userTypedURL: EARLIER, title: '' }],
    errorEntry: { url: ERROR_PAGE, userTypedURL: '', title: '' },
  },
  'current entry unusable, frames unseen': {
    unseenFailure: true,
    quietFrames: true,
    omitUnreachable: true,
    history: [{ id: 0, url: EARLIER, userTypedURL: EARLIER, title: '' }],
    errorEntry: { url: ERROR_PAGE, userTypedURL: '', title: '' },
  },
  'unreachable URL present': {
    unseenFailure: true,
    failEarly: true,
    history: [{ id: 0, url: EARLIER, userTypedURL: EARLIER, title: '' }],
    errorEntry: { url: ERROR_PAGE, userTypedURL: '', title: '' },
  },
  'current entry protected': {
    unseenFailure: true,
    failEarly: true,
    omitUnreachable: true,
    history: [{ id: 0, url: EARLIER, userTypedURL: EARLIER, title: '' }],
  },
  'guard saw the failure': {
    omitUnreachable: true,
    history: [{ id: 0, url: EARLIER, userTypedURL: EARLIER, title: '' }],
    errorEntry: { url: ERROR_PAGE, userTypedURL: '', title: '' },
  },
};
const EVIDENCE_ROW = {
  opener: 'ordinary',
  detach: 'prompt',
  order: 'event-first',
  stage: 'error-held',
};

const errorEvents = (ids, publicUrl) => [
  ['Target.targetCreated', undefined, publicUrl, publicUrl],
  ['Target.attachedToTarget', ids.auto, publicUrl, publicUrl],
  ['Target.attachedToTarget', ids.child, publicUrl, publicUrl],
];
function assertPublished(
  label,
  outcome,
  { sealed = false, fromBlank = false, publicUrl = ERROR_PAGE } = {}
) {
  const { wire, ids, results, attach, admitted, eventDoc, events } = outcome;
  assert.equal(admitted, 'admitted', label);
  assert.equal(attach.result?.sessionId, ids.explicit, label);
  assert.equal(eventDoc.url, ERROR_PAGE, label);
  assert.deepEqual(
    forwardedOn(wire, results),
    sealed ? [...RECOVERY, 'Fetch.enable'] : REPLACEMENT_FORWARDS,
    label + ': forwards'
  );
  if (sealed) {
    assertNoReads(label, outcome);
    assertProjected(label, outcome);
    assert.equal(wire.guard().errorRecord(ids.popup)?.unreachableUrl, DESTINATION);
  }
  const expected = fromBlank
    ? [
        CREATED,
        ['Target.attachedToTarget', ids.auto, '', ''],
        ['Target.targetInfoChanged', undefined, publicUrl, publicUrl],
        ['Target.attachedToTarget', ids.child, publicUrl, publicUrl],
      ]
    : errorEvents(ids, publicUrl);
  assert.deepEqual(events, expected, label + ': metadata never carries unverified titles');
  assert.equal(wire.sent.some(blankNavigation), false);
}

for (const [name, options] of Object.entries(EVIDENCE)) {
  test(`popup child evidence: ${name}`, { timeout: 60000 }, async (t) => {
    const outcome = await replay(t, stockGuard, { ...EVIDENCE_ROW, ...options });
    if (name === 'unreachable URL present' || name === 'guard saw the failure') {
      const { wire, ids, from, admitted, results, grantedIds, attach, eventDoc, events } = outcome;
      assert.equal(eventDoc.url, ERROR_PAGE);
      assert.equal(wire.guard().errorRecord(ids.popup)?.unreachableUrl, DESTINATION);
      assert.notEqual(admitted, 'admitted');
      assert.deepEqual(announcements(wire, from, ids.child), []);
      assert.deepEqual(forwardedOn(wire, results), []);
      assert.ok(results.every(({ reply }) => reply.error));
      assert.equal(attach.result?.sessionId, ids.explicit);
      assert.deepEqual(forwardedOn(wire, grantedIds), [...RECOVERY, 'Fetch.enable']);
      assert.equal(results.find(({ method }) => method === 'Fetch.enable').pinned, true);
      const interception = grantedIds.find(({ method }) => method === 'Fetch.enable');
      assert.equal(interception.reply.error, undefined);
      assertNoReads(name, outcome);
      assertProjected(name, outcome);
      const expected =
        name === 'guard saw the failure'
          ? [
              CREATED,
              ['Target.attachedToTarget', ids.auto, '', ''],
              ['Target.targetInfoChanged', undefined, OWN, OWN],
            ]
          : [['Target.targetCreated', undefined, OWN, OWN]];
      assert.deepEqual(events, expected, name + ': metadata never carries unverified titles');
      assert.equal(wire.sent.some(blankNavigation), false);
    } else {
      assertPublished(name, outcome, {
        sealed: name === 'current entry protected',
        fromBlank: name === 'current entry unusable, frames unseen',
      });
    }
  });
}

test('popup child control: an ordinary popup is admitted and its commands reach the browser', {
  timeout: 60000,
}, async (t) => {
  const { wire, timers, ids } = await opened(t, stockGuard, {
    opener: 'ordinary',
    destination: EARLIER,
  });
  await until(timers, () => wire.guard().shown.has(ids.auto));
  const { id, answer } = wire.request('Runtime.evaluate', { expression: '1' }, ids.auto);
  const reply = await settle(timers, answer);
  assert.equal(reply.error, undefined, JSON.stringify(reply));
  assert.deepEqual(
    wire.reached.filter(({ message }) => message.id === id).map(({ message }) => message.method),
    ['Runtime.evaluate'],
    'the spy sees the forwarded command'
  );
});

async function detachedDuringProof(t, protect, settleFirst = 500) {
  const { wire, timers, ids } = await opened(t, protect, {
    opener: 'ordinary',
    destination: EARLIER,
  });
  await until(timers, () => wire.guard().shown.has(ids.auto));
  let childProved = false;
  const proving = (message) => {
    if (message.method !== 'Page.getFrameTree') return false;
    if (message.sessionId === ids.child) childProved = true;
    return childProved && String(message.sessionId).startsWith(`guard-${ids.popup}-`);
  };
  wire.hold(proving);
  wire.attached(ids.child, { ...wire.pages[ids.popup].info });
  assert.ok(
    await until(timers, () => wire.held.some(proving), 10000),
    'the child proof is in flight'
  );
  const from = wire.delivered.length;
  wire.sessions.delete(ids.child);
  wire.emit({
    method: 'Target.detachedFromTarget',
    params: { sessionId: ids.child, targetId: ids.popup },
  });
  await advance(timers, settleFirst);
  wire.hold(() => false);
  for (const message of wire.held.filter(proving)) wire.release(message);
  await advance(timers, 3000);
  const mark = wire.reached.length;
  const results = [];
  for (const [method, params] of commands(ids)) {
    const { id, answer } = wire.request(method, params, ids.child);
    results.push({ method, id, reply: await settle(timers, answer) });
  }
  return { wire, ids, from, mark, results };
}

function assertDetachedStays(label, { wire, ids, from, mark, results }) {
  const blocked = wire.guard().blocked.has(ids.child);
  assert.deepEqual(
    wire.delivered
      .slice(from)
      .filter(
        (message) =>
          message.method === 'Target.attachedToTarget' && message.params.sessionId === ids.child
      ),
    [],
    `${label}: a detached child is not announced`
  );
  assert.deepEqual(
    wire.reached
      .slice(mark)
      .filter(({ message }) => message.sessionId === ids.child)
      .map(({ message }) => message.method),
    [],
    `${label}: nothing reaches the browser on a detached child`
  );
  for (const entry of results)
    assert.ok(entry.reply?.error, `${label}: ${entry.method} is refused`);
  assert.ok(blocked, `${label}: the block a detach set stays`);
}

async function shownThenFailed(t, protect) {
  const { wire, timers, ids, from } = await opened(t, protect, {
    opener: 'ordinary',
    destination: EARLIER,
  });
  assert.ok(await until(timers, () => wire.guard().shown.has(ids.auto), 20000), 'admitted first');
  wire.hold(blankNavigation);
  wire.navigate(ids.popup, DESTINATION);
  assert.ok(await until(timers, () => wire.pages[ids.popup].doc.error === true, 20000));
  await advance(timers, 1000);
  const results = await commandsOn(wire, timers, ids.auto, ids);
  wire.hold(() => false);
  for (const message of wire.held.filter(blankNavigation)) wire.release(message);
  await advance(timers, 3000);
  return {
    wire,
    ids: { ...ids, child: ids.auto },
    from,
    results,
    admitted: state(wire.guard(), ids.auto),
  };
}

for (const race of ['new loader', 'contradictory history', 'history error']) {
  test(`a delayed current-history answer cannot authorize a popup read: ${race}`, async (t) => {
    const { wire, ids, timers } = await opened(t, stockGuard, {
      opener: 'ordinary',
      destination: EARLIER,
    });
    assert.ok(await until(timers, () => wire.guard().shown.has(ids.auto)));
    const page = wire.pages[ids.popup];
    page.doc = { url: ERROR_PAGE, loaderId: 'error-history', error: true, text: ERROR_TEXT };
    page.info = { ...page.info, url: ERROR_PAGE, title: 'unconfirmed' };
    page.history = [{ id: 1, url: DESTINATION, userTypedURL: EARLIER }];
    let reads = 0;
    wire.hold(
      (m) => m.method === 'Page.getNavigationHistory' && m.sessionId === ids.auto && ++reads === 2
    );
    const pending = wire.request('Runtime.evaluate', { expression: 'document.title' }, ids.auto);
    assert.ok(
      await until(timers, () => wire.held.length > 0, 1000),
      'the current history must be confirmed between error-tree reads'
    );
    const delayed = wire.held[0];
    wire.hold(() => false);
    if (race === 'new loader') await healthyCommit(wire, timers, ids);
    const history = {
      currentIndex: 0,
      entries: [{ id: 1, url: race === 'contradictory history' ? EARLIER : DESTINATION }],
    };
    wire.release(
      delayed,
      race === 'history error'
        ? { error: { code: -32000, message: 'history unavailable' } }
        : { result: history }
    );
    const answer = await settle(timers, pending.answer);
    assert.ok(
      answer?.error,
      'a changed document or conflicting second proof cannot release the original read'
    );
    assert.equal(answer.result, undefined);
    assert.ok(!wire.reached.some(({ message }) => message.id === pending.id));
    if (race !== 'new loader') await healthyCommit(wire, timers, ids);
    const fresh = await settle(
      timers,
      wire.request('Runtime.evaluate', { expression: 'document.title' }, ids.auto).answer
    );
    assert.equal(fresh.error, undefined);
    assert.equal(wire.pages[ids.popup].doc.url, HEALTHY);
  });
}

const RECOVERY = ['Page.navigate', 'Target.closeTarget', 'Target.attachToTarget'];
const MATRIX_ROW = (stage) => ({
  opener: 'ordinary',
  detach: 'prompt',
  order: 'event-first',
  stage,
});

const CASES = {
  'error-held child': async (t, protect) => {
    const outcome = await replay(t, protect, MATRIX_ROW('error-held'));
    return () => assertRow('error-held child', MATRIX_ROW('error-held'), outcome);
  },
  'replacement child': async (t, protect) => {
    const outcome = await replay(t, protect, MATRIX_ROW('replacement'));
    return () => assertRow('replacement child', MATRIX_ROW('replacement'), outcome);
  },
  'shown session after a protected failure': async (t, protect) => {
    const outcome = await shownThenFailed(t, protect);
    return () => {
      assert.deepEqual(
        outcome.wire.reached
          .filter(({ message, doc }) => doc?.error && message.sessionId === outcome.ids.auto)
          .map(({ message }) => message.method),
        [...RECOVERY, 'Fetch.enable'],
        'only 1.53 recovery and Fetch setup reach the retained error document'
      );
      assert.match(
        outcome.results.find(({ method }) => method === 'Target.attachToTarget').reply.result
          ?.sessionId ?? '',
        /^client-/,
        'the attach on the error document is granted'
      );
      assert.equal(outcome.admitted, 'admitted');
    };
  },
  'late error event after a healthy commit': async (t, protect) => {
    const outcome = await lateAfterHealthy(t, protect);
    return () => {
      assertProjected('late error event', outcome);
      assert.deepEqual(
        announcements(outcome.wire, outcome.from, outcome.ids.child),
        [[ERROR_PAGE, ERROR_PAGE]],
        'the attach event is published as sent'
      );
    };
  },
  'healthy commit after an error event': async (t, protect) => {
    const outcome = await healthyAfterError(t, protect);
    return () => {
      const { wire, ids, from, results } = outcome;
      assertProjected('healthy after error', outcome);
      assert.deepEqual(
        announcements(wire, from, ids.child),
        [[HEALTHY, HEALTHY]],
        'the pending attachment is announced once on the verified ordinary replacement'
      );
      assert.deepEqual(forwardedOn(wire, results), REPLACEMENT_FORWARDS, 'its commands work');
      assert.ok(results.every(({ document }) => document.url === HEALTHY));
    };
  },
  'failed frame read': async (t, protect) => {
    const outcome = await failedRead(t, protect);
    return () => {
      const { wire, ids, from, results, admitted } = outcome;
      assertProjected('failed frame read', outcome);
      assertNoReads('failed frame read', outcome);
      assert.equal(admitted, 'cut', 'an attachment without a valid tree proof is cut');
      assert.deepEqual(
        announcements(wire, from, ids.child),
        [],
        'failed frame read: not announced'
      );
      assert.deepEqual(forwardedOn(wire, results), [], 'failed frame read: forwards');
    };
  },
  ...Object.fromEntries(
    Object.keys(HISTORY).map((shape) => [
      `history: ${shape}`,
      async (t, protect) => {
        const outcome = await historyShape(t, protect, shape);
        return () =>
          assertPublished(shape, outcome, {
            sealed: shape === 'current entry names an ordinary page',
          });
      },
    ])
  ),
  'stale target hint': async (t, protect) => {
    const { hints } = await staleHint(t, protect);
    return () => {
      assert.equal(
        hints.at(-1),
        HEALTHY,
        `the last hint is the healthy page: ${JSON.stringify(hints)}`
      );
      assert.ok(
        !hints.slice(hints.indexOf(HEALTHY)).some((url) => url.startsWith('chrome-error:')),
        `no error hint after the healthy one: ${JSON.stringify(hints)}`
      );
    };
  },
  'queries about a withheld popup': async (t, protect) => {
    const { info, row } = await queried(t, protect);
    return () => {
      for (const entry of [info, row]) {
        assert.equal(entry?.url, OWN, 'metadata projects the verified failed origin');
        assert.equal(entry.title, OWN, 'metadata projects a neutral title');
        assert.ok(!JSON.stringify(entry).includes(DESTINATION));
      }
    };
  },
  'undone admission': async (t, protect) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    const ids = names();
    const wire = browser(t, protect, ids, { openerUrl: ORDINARY });
    const guard = wire.guard();
    const entry = { targetId: ids.popup, announced: true };
    guard.sessions.set(ids.child, entry);
    guard.shown.add(ids.child);
    guard.watching.set(ids.child, Promise.resolve(true));
    guard.navs.set(ids.popup, { admitted: true });
    guard.tabs.set(ids.popup, { admitted: true });
    guard.undoAdmission(ids.child, ids.popup, entry);
    const seen = [
      guard.shown.has(ids.child),
      guard.watching.has(ids.child),
      entry.announced,
      guard.navs.get(ids.popup).admitted,
      guard.tabs.get(ids.popup).admitted,
    ];
    return () =>
      assert.deepEqual(seen, [false, false, false, false, false], 'the undo forgets the admission');
  },
  'detach during an empty attach publication': async (t, protect) => {
    const { held, announced } = await detachedDuringBlankPublication(t, protect);
    return () => {
      assert.ok(held, 'the publication is in flight');
      assert.deepEqual(announced, [], 'a detached empty attach is not announced');
    };
  },
  'detach before the proof': async (t, protect) => {
    const outcome = await detachedBeforeProof(t, protect);
    return () => {
      assert.ok(outcome.recorded, 'receipt records the detach before the proof');
      assertDetachedStays('detach before proof', outcome);
    };
  },
  'detach during the proof': async (t, protect) => {
    const outcome = await detachedDuringProof(t, protect);
    return () => assertDetachedStays('detach during proof', outcome);
  },
  'ordinary failed popup with its own evidence': async (t, protect) => {
    const { wire, timers, ids, from } = await opened(t, protect, {
      opener: 'ordinary',
      destination: EARLIER,
      failing: [EARLIER],
    });
    await advance(timers, 3000);
    wire.attached(ids.child, errorInfo(ids));
    await advance(timers, 3000);
    const announced = announcements(wire, from, ids.child);
    const results = await commandsOn(wire, timers, ids.child, ids);
    return () => {
      assert.equal(announced.length, 1, 'the ordinary failure is announced');
      assert.deepEqual(forwardedOn(wire, results), REPLACEMENT_FORWARDS);
    };
  },
};

for (const [name, run] of Object.entries(CASES))
  test(`popup child: ${name}`, { timeout: 60000 }, async (t) => {
    (await run(t, stockGuard))();
  });

const MUTANT_ROWS = [
  ['early-admission', 'error-held child', /error-held child: current document/],
  ['no-cut', 'failed frame read', /an attachment without a valid tree proof is cut/],
  ['pass-through', 'detach during the proof', /a detached child is not announced/],
  [
    'query-neutral-only',
    'queries about a withheld popup',
    /metadata projects the verified failed origin/,
  ],
  ['undo-keeps-proof', 'undone admission', /the undo forgets the admission/],
  ['undo-keeps-record', 'undone admission', /the undo forgets the admission/],
  [
    'blank-without-parent-publication',
    'detach during an empty attach publication',
    /the publication is in flight/,
  ],
  ['detach-needs-record', 'detach before the proof', /receipt records the detach before the proof/],
  [
    'publish-unchecked',
    'detach during an empty attach publication',
    /a detached empty attach is not announced/,
  ],
  ['detached-admitted', 'detach during the proof', /the block a detach set stays/],
];

for (const [mutant, name, reason] of MUTANT_ROWS)
  test(`popup child mutant: ${mutant}`, { timeout: 60000 }, async (t) => {
    const check = await CASES[name](t, await loadGuard(mutant));
    assert.throws(check, reason);
  });

test('probe metadata arrival evidence', { timeout: 120000 }, async (t) => {
  const summary = {};
  const kind = (url) =>
    url === OWN ? 'origin' : url === ERROR_PAGE ? 'neutral' : url === '' ? 'empty' : 'other';
  for (const name of ['unreachable URL present', 'guard saw the failure', 'current entry protected']) {
    const log = [];
    const protect = (raw, origin, map) => {
      const capture = raw.captureGuard;
      raw.captureGuard = (g) => {
        capture(g);
        const notice = g.noticeDocument.bind(g);
        g.noticeDocument = (targetId) => {
          const root = g.documentRoots.get(targetId) ?? g.frameRoots.get(targetId) ?? targetId;
          const doc = g.ownOrigins.get(root);
          const fact = g.currentHostFact(targetId, root);
          const out = notice(targetId);
          log.push([
            'arrival',
            Boolean(doc),
            doc?.errorPage === true,
            doc?.frame === root,
            Boolean(doc?.loader),
            Boolean(doc?.failedUrl),
            Boolean(fact),
            Boolean(fact?.failed) && fact?.failed === doc?.failedUrl,
            Boolean(out),
          ]);
          return out;
        };
        const sealed = g.sealedTargetFields.bind(g);
        g.sealedTargetFields = (info, source) => {
          const out = sealed(info, source);
          if (source)
            log.push([
              'delivery',
              source.method,
              Boolean(g.noticeDocuments.get(source)),
              Boolean(g.noticeDocument(info.targetId)),
              out ? kind(out.url) : 'none',
            ]);
          return out;
        };
      };
      return stockGuard(raw, origin, map);
    };
    await t.test(name, { timeout: 60000 }, async (st) => {
      const outcome = await replay(st, protect, { ...EVIDENCE_ROW, ...EVIDENCE[name] });
      summary[name] = {
        log: log.slice(0, 80),
        events: outcome.events.map(([method, , url]) => [method, kind(url)]),
      };
    });
  }
  assert.fail(`PROBE ${JSON.stringify(summary)}`);
});
