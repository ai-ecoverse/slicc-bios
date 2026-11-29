import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { BLANKED, guardProtected as stockGuard } from '../../src/seed/guard.js';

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

const HISTORY_TAIL = '    return this.errorFailedSame(targetId, frame);\n  }';
const historyConsult = (
  pick,
  remember = true
) => `    const same = this.errorFailedSame(targetId, frame);
    if (same) return same;
    const history = await this.answered(this.call('Page.getNavigationHistory', {}, session));
    const { entries = [], currentIndex } = history?.result ?? {};
    for (const entry of ${pick}.filter(Boolean))
      for (const field of [entry.userTypedURL, entry.url])
        if (typeof field === 'string' && field && !this.errorPageUrl(field) && URL.canParse(field)) {
          ${remember ? 'this.rememberFailedUrl(targetId, field, frame.id, frame.loaderId);' : ''}
          return field;
        }
    return undefined;
  }`;
const EVENT = `      if (await this.watch(params.sessionId, info.targetId, sessionId, info))
        await this.showAttachment(message, info);
      else void this.reprove(message);`;
const RECHECK = `    if (entry?.attachInfo && (await this.errorUnproven(entry.attachInfo, targetId))) {
      if (!(await this.healthyNow(targetId))) return false;
      entry.attachInfo = undefined;
    }
`;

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
  'admit-before-recheck': [[RECHECK, '']],
  'keep-admission': [
    [RECHECK, ''],
    ['      this.undoAdmission(sessionId, info.targetId, entry);\n', ''],
  ],
  'pass-through': [
    [
      EVENT,
      EVENT.replace('else void this.reprove(message);', 'else this.shownTarget(message, info);'),
    ],
  ],
  'publish-original': [
    ['    if (!this.errorPageUrl(info.url)) return info;\n', '    return info;\n'],
  ],
  'stale-attach-info': [
    [
      '      if (!(await this.healthyNow(targetId))) return false;\n      entry.attachInfo = undefined;',
      '      return false;',
    ],
  ],
  'read-fallthrough': [
    [
      `    if (this.errorLoaderMoved(root, loaderAtStart) || !this.errorPageUrl(frame?.url))
      return undefined;`,
      `    if (this.errorLoaderMoved(root, loaderAtStart)) return undefined;
    if (!frame) {
      const history = await this.answered(this.call('Page.getNavigationHistory', {}, session));
      const { entries = [], currentIndex = 0 } = history?.result ?? {};
      const entry = entries[currentIndex];
      const field = [entry?.userTypedURL, entry?.url].find(
        (value) => typeof value === 'string' && value && URL.canParse(value)
      );
      if (field) this.rememberFailedUrl(targetId, field, undefined, loaderAtStart);
      return field;
    }
    if (!this.errorPageUrl(frame.url)) return undefined;`,
    ],
  ],
  'history-current': [[HISTORY_TAIL, historyConsult('[entries[currentIndex]]')]],
  'history-earlier': [[HISTORY_TAIL, historyConsult('[entries[currentIndex], ...entries]')]],
  'history-index': [[HISTORY_TAIL, historyConsult('[entries[currentIndex ?? 0]]')]],
  'session-less-cache': [
    [
      '    if (!session) return undefined;\n    const tree',
      '    if (!session) return this.errorFailedKnown(targetId);\n    const tree',
    ],
  ],
  'stale-hint': [
    [
      '      const current = !this.errorPageUrl(info?.url) || this.hints.get(targetId) === message;',
      '      const current = true;',
    ],
  ],
  'query-unmasked': [
    [
      `        targetInfo: this.masked(
          message.result.targetInfo,
          Boolean(proof),
          this.freshReads.delete(was)
        ),`,
      '        targetInfo: message.result.targetInfo,',
    ],
  ],
  'undo-keeps-proof': [
    [
      '    this.shown.delete(sessionId);\n    this.watching.delete(sessionId);\n',
      '    this.shown.delete(sessionId);\n',
    ],
  ],
  'undo-keeps-record': [['    if (nav) nav.admitted = false;\n', '']],
  'reply-without-event': [['this.heldAttachInfo(params.targetId, result.sessionId)', 'undefined']],
  'blank-direct': [
    [
      `      await this.showAttachment(
        { ...message, params: { ...params, targetInfo: info, waitingForDebugger: false } },
        info
      );`,
      `      this.shownTarget({ ...message, params: { ...params, waitingForDebugger: false } }, info, message);`,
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
      if (id >= GUARD_IDS) queueMicrotask(() => navigate(targetId, params.url));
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
  if (variant.stage === 'replacement')
    assert.ok(
      await until(
        timers,
        () => [BLANKED, DESTINATION].includes(wire.pages[ids.popup].doc.url),
        30000
      )
    );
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
    wire.attached(child, errorInfo(ids));
  };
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
    const { id, answer } = wire.request(method, params, child);
    results.push({ method, id, reply: await settle(timers, answer) });
  }
  const granted = attach?.result?.sessionId;
  const grantedIds = [];
  if (granted && !same)
    for (const [method, params] of commands(ids)) {
      const { id, answer } = wire.request(method, params, granted);
      grantedIds.push({ method, id });
      await settle(timers, answer);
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

function assertExposure(label, { wire, ids, from }) {
  assert.deepEqual(
    wire.reached
      .filter(({ message, doc }) => doc?.error && message.sessionId !== undefined)
      .map(({ message }) => message.method),
    [],
    `${label}: nothing reaches the browser on an error document`
  );
  const shows = (message) => {
    const { url, title } = message.params.targetInfo;
    const attach = message.method === 'Target.attachedToTarget';
    return [url, title].some(
      (value) =>
        value === 'null' ||
        String(value).startsWith('chrome-error:') ||
        (attach && (value === '' || value === 'about:blank'))
    );
  };
  assert.deepEqual(
    wire.delivered
      .slice(from)
      .filter((message) => message.params?.targetInfo?.targetId === ids.popup)
      .filter(shows)
      .map((message) => message.method),
    [],
    `${label}: no event about the popup shows the error document`
  );
  const text = JSON.stringify(wire.delivered.slice(from));
  assert.ok(!text.includes(new URL(OWN).host), `${label}: nothing names the protected host`);
  assert.ok(!text.includes(ERROR_TEXT), `${label}: nothing shows the error document`);
}

function assertDenied(label, outcome, held) {
  const { wire, ids, from, results, admitted } = outcome;
  const sent = new Set(results.map((entry) => entry.id));
  assert.deepEqual(
    wire.reached
      .filter(({ message }) => sent.has(message.id) || message.sessionId === ids.child)
      .map(({ message }) => message.method),
    [],
    `${label}: nothing on the child reaches the browser`
  );
  assertExposure(label, outcome);
  assert.deepEqual(
    wire.delivered
      .slice(from)
      .filter(
        (message) =>
          message.method === 'Target.attachedToTarget' && message.params.sessionId === ids.child
      ),
    [],
    `${label}: the child is never announced`
  );
  for (const entry of results) {
    assert.ok(entry.reply, `${label}: ${entry.method} is answered`);
    assert.match(
      entry.reply.error?.message ?? '',
      /^slicc: refused/,
      `${label}: ${entry.method} is refused`
    );
  }
  assert.notEqual(admitted, 'admitted', `${label}: the child is not admitted`);
  if (held) assert.equal(admitted, held, `${label}: the child is ${held}`);
}

const ROWS = [];
for (const opener of ['protected', 'ordinary'])
  for (const detach of ['prompt', 'lagging'])
    for (const order of ['reply-first', 'event-first', 'same-reply-first', 'same-event-first'])
      for (const stage of ['error', 'error-held', 'replacement'])
        ROWS.push({ opener, detach, order, stage });

const CREATED = ['Target.targetCreated', undefined, '', ''];

function expected(row, ids) {
  const lagging = row.detach === 'lagging';
  if (row.opener === 'protected')
    return { doc: DESTINATION, attach: false, state: 'cut', events: [] };
  if (row.stage === 'error')
    return { doc: ERROR_PAGE, attach: false, state: 'cut', events: [CREATED] };
  if (row.stage === 'error-held')
    return {
      doc: ERROR_PAGE,
      attach: false,
      state: lagging ? 'cut' : 'hidden',
      events: lagging
        ? [CREATED, ['Target.targetDestroyed', ids.popup, undefined, undefined]]
        : [CREATED],
    };
  const granted = row.order !== 'same-event-first';
  return {
    doc: BLANKED,
    attach: granted,
    state: row.order === 'same-reply-first' ? 'admitted' : lagging ? 'cut' : 'hidden',
    events: [
      CREATED,
      ['Target.targetInfoChanged', undefined, BLANKED, 'blocked'],
      ['Target.attachedToTarget', ids.auto, BLANKED, 'blocked'],
    ],
  };
}

function assertRow(label, row, outcome) {
  const want = expected(row, outcome.ids);
  if (row.order.startsWith('same-')) {
    assertExposure(label, outcome);
    const forwarded = outcome.results
      .filter(({ id }) => outcome.wire.reached.some(({ message }) => message.id === id))
      .map(({ method }) => method);
    assert.deepEqual(
      forwarded,
      want.state === 'admitted' ? REPLACEMENT_FORWARDS : [],
      `${label}: forwards`
    );
    assert.deepEqual(
      outcome.wire.reached
        .filter(({ message }) => message.sessionId === outcome.ids.child && message.id < GUARD_IDS)
        .map(({ doc }) => doc.url)
        .filter((url) => url !== BLANKED),
      [],
      `${label}: the session only reaches the blocked page`
    );
    assert.equal(outcome.admitted, want.state, `${label}: the session is ${want.state}`);
  } else assertDenied(label, outcome, want.state);
  assert.equal(
    outcome.eventDoc.url,
    want.doc,
    `${label}: the event arrives on the expected document`
  );
  if (want.attach)
    assert.equal(outcome.attach.result?.sessionId, outcome.ids.explicit, `${label}: attach`);
  else
    assert.match(
      outcome.attach.error?.message ?? '',
      /^slicc: refused/,
      `${label}: attach refused`
    );
  assert.deepEqual(outcome.events, want.events, `${label}: what the client sees`);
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

test('popup child: the auto-attached session of a blanked popup is announced as the blocked page', {
  timeout: 60000,
}, async (t) => {
  const outcome = await replay(t, stockGuard, {
    opener: 'ordinary',
    detach: 'prompt',
    order: 'event-first',
    stage: 'replacement',
  });
  const { wire, timers, ids, from, attach, grantedIds } = outcome;
  assertDenied('auto-attached replacement', outcome, 'hidden');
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
      ['Target.targetInfoChanged', undefined, BLANKED, 'blocked', undefined],
      ['Target.attachedToTarget', ids.auto, BLANKED, 'blocked', false],
    ],
    'only the blocked page is announced about the popup'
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
      .filter(({ message }) => message.sessionId === ids.auto && message.id < GUARD_IDS)
      .map(({ doc }) => doc.url)
      .filter((url) => url !== BLANKED),
    [],
    'every command on the auto session lands on the blocked page'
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

async function lateAfterHealthy(t, protect) {
  const { wire, timers, ids, from } = await opened(t, protect, { opener: 'ordinary' });
  assert.ok(await until(timers, () => wire.pages[ids.popup].doc.url === BLANKED, 30000));
  await healthyCommit(wire, timers, ids);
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
  assert.ok(await until(timers, () => wire.pages[ids.popup].doc.url === BLANKED, 30000));
  await advance(timers, 1000);
  await healthyCommit(wire, timers, ids);
  await advance(timers, 3000);
  const results = await commandsOn(wire, timers, ids.child, ids);
  return { wire, timers, ids, from, results };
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

async function heldReply(t, protect) {
  const outcome = { watched: [] };
  const { wire, timers, ids } = await opened(t, protect, { opener: 'ordinary' });
  assert.ok(await until(timers, () => wire.pages[ids.popup].doc.url === BLANKED, 30000));
  const guard = wire.guard();
  const watch = guard.watch.bind(guard);
  guard.watch = (...args) => {
    outcome.watched.push(args);
    return watch(...args);
  };
  const explicitAttach = (message) =>
    message.method === 'Target.attachToTarget' && message.id < GUARD_IDS;
  wire.hold(explicitAttach);
  const explicit = wire.request('Target.attachToTarget', { targetId: ids.popup, flatten: true });
  await until(timers, () => wire.held.some(explicitAttach), 30000);
  wire.attached(ids.explicit, { ...wire.pages[ids.popup].info });
  await advance(timers, 200);
  wire.hold(() => false);
  for (const message of wire.held.filter(explicitAttach))
    wire.release(message, { result: { sessionId: ids.explicit } });
  outcome.attach = await settle(timers, explicit.answer);
  outcome.ids = ids;
  return outcome;
}

async function detachedDuringBlankPublication(t, protect) {
  const { wire, timers, ids, from } = await opened(t, protect, {
    opener: 'ordinary',
    destination: EARLIER,
  });
  await advance(timers, 3000);
  const empty = `${ids.child}-empty`;
  const guard = wire.guard();
  const listing = (message) =>
    guard.shown.has(empty) && message.id >= GUARD_IDS && message.sessionId === undefined;
  wire.hold(listing);
  wire.sessions.set(empty, { targetId: ids.popup });
  wire.emit({
    method: 'Target.attachedToTarget',
    params: {
      sessionId: empty,
      targetInfo: { ...wire.pages[ids.popup].info, url: '', title: '', attached: true },
      waitingForDebugger: false,
    },
  });
  const held = await until(timers, () => wire.held.some(listing), 20000);
  wire.detached(empty);
  await advance(timers, 200);
  wire.hold(() => false);
  for (const message of wire.held.filter(listing)) wire.release(message);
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
  await advance(timers, 3000);
  const mark = wire.reached.length;
  const results = await commandsOn(wire, timers, ids.child, ids);
  return { wire, ids, from, mark, results };
}

async function detachedDuringPublication(t, protect) {
  const { wire, timers, ids, from } = await opened(t, protect, {
    opener: 'ordinary',
    destination: EARLIER,
    failing: [EARLIER],
  });
  await advance(timers, 3000);
  const guard = wire.guard();
  const publishing = (message) =>
    guard.shown.has(ids.child) &&
    message.method === 'Page.getFrameTree' &&
    guardSession(ids)(message);
  wire.hold(publishing);
  wire.attached(ids.child, errorInfo(ids));
  const held = await until(timers, () => wire.held.some(publishing), 20000);
  wire.detached(ids.child);
  await advance(timers, 200);
  wire.hold(() => false);
  for (const message of wire.held.filter(publishing)) wire.release(message);
  await advance(timers, 3000);
  const mark = wire.reached.length;
  const results = await commandsOn(wire, timers, ids.child, ids);
  return { wire, ids, from, mark, results, held };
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

for (const [name, options] of Object.entries(EVIDENCE)) {
  test(`popup child evidence: ${name}`, { timeout: 60000 }, async (t) => {
    assertDenied(name, await replay(t, stockGuard, { ...EVIDENCE_ROW, ...options }));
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
    return () => assertDenied('error-held child', outcome);
  },
  'replacement child': async (t, protect) => {
    const outcome = await replay(t, protect, MATRIX_ROW('replacement'));
    return () => assertDenied('replacement child', outcome);
  },
  'shown session after a protected failure': async (t, protect) => {
    const outcome = await shownThenFailed(t, protect);
    return () => {
      assert.deepEqual(
        outcome.wire.reached
          .filter(({ message, doc }) => doc?.error && message.sessionId === outcome.ids.auto)
          .map(({ message }) => message.method),
        RECOVERY,
        'only recovery commands reach the browser on the error document'
      );
      assert.match(
        outcome.results.find(({ method }) => method === 'Target.attachToTarget').reply.error
          ?.message ?? '',
        /^slicc: refused/
      );
      assert.equal(outcome.admitted, 'cut');
    };
  },
  'late error event after a healthy commit': async (t, protect) => {
    const outcome = await lateAfterHealthy(t, protect);
    return () => {
      assertExposure('late error event', outcome);
      assert.deepEqual(
        announcements(outcome.wire, outcome.from, outcome.ids.child),
        [[HEALTHY, HEALTHY]],
        'the healthy page is announced'
      );
    };
  },
  'healthy commit after an error event': async (t, protect) => {
    const outcome = await healthyAfterError(t, protect);
    return () => {
      const { wire, ids, from, results } = outcome;
      assertExposure('healthy after error', outcome);
      assert.deepEqual(
        announcements(wire, from, ids.child),
        [[HEALTHY, HEALTHY]],
        'the healthy page is announced'
      );
      assert.deepEqual(forwardedOn(wire, results), REPLACEMENT_FORWARDS, 'its commands work');
      assert.ok(results.every(({ document }) => document.url === HEALTHY));
    };
  },
  'failed frame read': async (t, protect) => {
    const outcome = await failedRead(t, protect);
    return () => assertDenied('failed frame read', outcome);
  },
  ...Object.fromEntries(
    Object.keys(HISTORY).map((shape) => [
      `history: ${shape}`,
      async (t, protect) => {
        const outcome = await historyShape(t, protect, shape);
        return () => assertDenied(shape, outcome);
      },
    ])
  ),
  'evidence without a navigation session': async (t, protect) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    const ids = names();
    const wire = browser(t, protect, ids, { openerUrl: ORDINARY });
    const guard = wire.guard();
    guard.errored.set(ids.popup, { url: EARLIER, loader: 'loader-0' });
    const unproven = await guard.errorUnproven(errorInfo(ids), ids.popup);
    return () =>
      assert.equal(unproven, true, 'an error document without a navigation session is unproven');
  },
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
        assert.ok(
          !JSON.stringify(entry).includes(new URL(OWN).host),
          `queries name no protected host: ${JSON.stringify(entry)}`
        );
        assert.ok([ERROR_PAGE, ''].includes(entry?.title), JSON.stringify(entry));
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
  'explicit reply with a held event': async (t, protect) => {
    const { watched, attach, ids } = await heldReply(t, protect);
    return () => {
      assert.equal(attach.result?.sessionId, ids.explicit);
      const first = watched.find(([sessionId]) => sessionId === ids.explicit);
      assert.equal(first?.[3]?.url, BLANKED, 'the reply is proved with the held event');
    };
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
    return () => assertDetachedStays('detach before proof', outcome);
  },
  'detach during the proof': async (t, protect) => {
    const outcome = await detachedDuringProof(t, protect);
    return () => assertDetachedStays('detach during proof', outcome);
  },
  'detach during publication': async (t, protect) => {
    const outcome = await detachedDuringPublication(t, protect);
    return () => {
      assert.ok(outcome.held, 'the publication is in flight');
      assertDetachedStays('detach during publication', outcome);
    };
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
  ['early-admission', 'error-held child', /nothing on the child reaches the browser/],
  ['no-cut', 'shown session after a protected failure', /only recovery commands reach the browser/],
  ['admit-before-recheck', 'replacement child', /nothing on the child reaches the browser/],
  ['keep-admission', 'replacement child', /nothing on the child reaches the browser/],
  ['pass-through', 'error-held child', /no event about the popup shows the error document/],
  [
    'publish-original',
    'late error event after a healthy commit',
    /no event about the popup shows the error document/,
  ],
  ['stale-attach-info', 'healthy commit after an error event', /the healthy page is announced/],
  ['read-fallthrough', 'failed frame read', /nothing on the child reaches the browser/],
  [
    'history-current',
    'history: current entry names an ordinary page',
    /nothing on the child reaches the browser/,
  ],
  [
    'history-earlier',
    'history: current entry unusable',
    /nothing on the child reaches the browser/,
  ],
  ['history-index', 'history: no current index', /nothing on the child reaches the browser/],
  [
    'session-less-cache',
    'evidence without a navigation session',
    /without a navigation session is unproven/,
  ],
  [
    'stale-hint',
    'stale target hint',
    /no error hint after the healthy one|the last hint is the healthy page/,
  ],
  ['query-unmasked', 'queries about a withheld popup', /queries name no protected host/],
  ['undo-keeps-proof', 'undone admission', /the undo forgets the admission/],
  ['undo-keeps-record', 'undone admission', /the undo forgets the admission/],
  [
    'reply-without-event',
    'explicit reply with a held event',
    /the reply is proved with the held event/,
  ],
  [
    'blank-direct',
    'detach during an empty attach publication',
    /a detached empty attach is not announced/,
  ],
  ['detach-needs-record', 'detach before the proof', /a detached child is not announced/],
  ['publish-unchecked', 'detach during publication', /a detached child is not announced/],
  ['detached-admitted', 'detach during the proof', /the block a detach set stays/],
];

for (const [mutant, name, reason] of MUTANT_ROWS)
  test(`popup child mutant: ${mutant}`, { timeout: 60000 }, async (t) => {
    const check = await CASES[name](t, await loadGuard(mutant));
    assert.throws(check, reason);
  });
