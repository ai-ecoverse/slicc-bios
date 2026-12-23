import { attempt, fact, flatten, GUARD_WORLD, keep } from './guard-scene.js';

const sameFrame = (a, b) =>
  a &&
  b &&
  ['id', 'loaderId', 'url', 'parentId', 'securityOrigin', 'unreachableUrl'].every(
    (k) => fact(a)[k] === fact(b)[k]
  );

export class Documents {
  constructor(g) {
    this.g = g;
    this.live = new WeakMap();
    this.moving = new WeakSet();
    this.commits = new WeakSet();
    this.responses = new WeakMap();
    this.creating = new WeakMap();
  }

  privateWorld(name) {
    return name === GUARD_WORLD;
  }

  dispatch(s, call) {
    if (!s || call.method !== 'Page.createIsolatedWorld') return;
    const host = this.g.guardians.get(s.targetId);
    const frame = host?.frames.get(call.params.frameId);
    if (frame?.loaderId) this.creating.set(call, { host, frame, name: call.params.worldName });
  }

  world(s, call, result) {
    if (!s) return;
    const { method, params: p } = call;
    if (method === 'Page.removeScriptToEvaluateOnNewDocument') s.worldScripts?.delete(p.identifier);
    if (!p.worldName) return;
    if (
      method === 'Page.addScriptToEvaluateOnNewDocument' &&
      typeof result.identifier === 'string' &&
      p.includeCommandLineAPI !== true
    ) {
      s.worldScripts ??= new Map();
      keep(s.worldScripts, result.identifier, p.worldName, 128);
      return;
    }
    if (method !== 'Page.createIsolatedWorld' || !result.executionContextId) return;
    const creation = this.creating.get(call);
    if (!creation || creation.host.frames.get(p.frameId) !== creation.frame) return;
    s.placed ??= new Map();
    keep(s.placed, result.executionContextId, creation, 256);
  }

  placed(s, id) {
    const doc = s.publicWorlds?.get(id);
    const creation = s.placed?.get(id);
    return creation &&
      doc?.frame === creation.frame &&
      doc.host === creation.host &&
      doc.ctx.name === creation.name
      ? doc
      : undefined;
  }

  publishedWorld(s, ctx) {
    if (
      !ctx?.uniqueId ||
      ctx.auxData?.isDefault !== false ||
      this.g.is.foreignWorld(ctx.origin) ||
      ctx.name === GUARD_WORLD
    )
      return;
    const host = this.g.guardians.get(s.targetId);
    const frame = host?.frames.get(ctx.auxData.frameId);
    if (!frame?.loaderId) return;
    s.publicWorlds ??= new Map();
    keep(s.publicWorlds, ctx.id, { host, frame, ctx, session: s }, 256);
  }

  moved(host, method, p) {
    const frame = host.frames.get(p.frameId ?? p.frame?.id);
    if (
      method === 'Page.frameNavigated' &&
      p.frame?.loaderId &&
      p.type !== 'BackForwardCacheRestore'
    )
      this.commits.add(p.frame);
    if (
      frame &&
      [
        'Fetch.requestPaused',
        'Page.frameStartedNavigating',
        'Page.frameDetached',
        'Page.documentOpened',
      ].includes(method)
    )
      this.moving.add(frame);
    if (
      method === 'Network.responseReceived' &&
      p.type === 'Document' &&
      p.frameId &&
      p.loaderId &&
      p.response?.headers
    ) {
      const responses = this.responses.get(host) ?? new Map();
      keep(responses, p.frameId, {
        loader: p.loaderId,
        url: p.response.url,
        headers: p.response.headers,
      });
      this.responses.set(host, responses);
    }
  }

  context(host, method, p) {
    if (method === 'Runtime.executionContextsCleared') return void this.live.delete(host);
    const list = this.live.get(host) ?? new Map();
    if (method === 'Runtime.executionContextDestroyed')
      return void list.delete(p.executionContextId);
    const ctx = p.context;
    if (method !== 'Runtime.executionContextCreated' || !ctx?.uniqueId || !ctx.id) return;
    list.delete(ctx.id);
    const frame = host.frames.get(ctx.auxData?.frameId);
    if (!frame?.loaderId || this.g.is.foreignWorld(ctx.origin)) return;
    const doc = { ctx, frame, host };
    keep(list, ctx.id, doc);
    this.live.set(host, list);
    return ctx.name === GUARD_WORLD ? undefined : doc;
  }

  current(s, host, doc) {
    if (host !== doc.host || host.frames.get(doc.frame.id) !== doc.frame) return false;
    const { ctx } = doc;
    return doc.session
      ? this.placed(s, ctx.id) === doc && s.published?.get(ctx.id) === ctx.uniqueId
      : this.live.get(host)?.get(ctx.id) === doc;
  }

  bindEvaluation({ method, params }, s) {
    if (
      this.g.route !== 'devtools' ||
      method !== 'Runtime.evaluate' ||
      !['page', 'iframe'].includes(s?.type) ||
      params.contextId !== undefined ||
      params.uniqueContextId !== undefined
    )
      return;
    const host = this.g.guardians.get(s.targetId);
    const root = host && this.g.mixed.decide(host, s.targetId).frames[0]?.id;
    const defaults = [...(this.live.get(host)?.values() ?? [])].filter(
      ({ frame, ctx }) =>
        ctx.auxData.isDefault && frame.id === root && host.frames.get(root) === frame
    );
    const doc = defaults.length === 1 && defaults[0];
    if (
      !doc ||
      this.g.cut.has(s.targetId) ||
      this.g.is.frame({ ...doc.frame, contextOrigin: doc.ctx.origin }, true)
    )
      return this.g.mixed.refusal('world.unavailable');
    params.uniqueContextId = doc.ctx.uniqueId;
  }

  linkedRealm(s, doc, root) {
    return (
      s.published?.get(doc.ctx.id) === doc.ctx.uniqueId &&
      (doc.frame.id === root || this.commits.has(doc.frame))
    );
  }

  facts(s, sid, doc) {
    const g = this.g;
    if (!s || g.closed || g.sessions.get(sid) !== s) return;
    const host = g.guardians.get(s.targetId);
    const info = g.targets.get(s.targetId);
    if (
      !host?.sessionId ||
      !info ||
      !['page', 'iframe'].includes(info.type) ||
      g.hidden(info, g.sessions.get(s.parent)) ||
      g.mixed.cut(host, s.targetId)
    )
      return;
    const facts = g.mixed.facts(s, host, sid);
    if (this.moving.has(host.frames.get(facts.addressed.frame?.frameId))) return;
    if (!doc) return facts;
    if (doc.ctx.name === GUARD_WORLD) return;
    const { ctx, frame } = doc;
    if (!this.current(s, host, doc)) return;
    if (
      g.route === 'link' &&
      ctx.auxData.isDefault &&
      !this.linkedRealm(s, doc, facts.addressed.frame?.frameId)
    )
      return;
    let at = frame;
    const visited = new Set();
    for (;;) {
      if (visited.has(at)) return;
      visited.add(at);
      if (this.moving.has(at) || g.is.frame(at, true) || !facts.byId.has(at.id)) return;
      if (at.id === facts.addressed.frame?.frameId) break;
      at = host.frames.get(at.parentId);
      if (!at) return;
    }
    const realm = {
      ...facts.receipt(frame),
      id: ctx.id,
      uniqueId: ctx.uniqueId,
      origin: ctx.origin,
      isDefault: ctx.auxData.isDefault === true,
    };
    facts.addressed.realm = realm;
    const confined =
      !realm.isDefault &&
      ctx.auxData.type === 'isolated' &&
      (this.placed(s, ctx.id) === doc || [...(s.worldScripts?.values() ?? [])].includes(ctx.name));
    if (confined) facts.addressed.confinedWorld = realm;
    return facts;
  }

  async ask(method, params, sid) {
    const answer = await this.g.internal(method, params, sid);
    return !answer.error && answer.sessionId === sid ? answer.result : undefined;
  }

  async clustered(s, sid, doc) {
    const { host, frame } = doc;
    const response = this.responses.get(host)?.get(frame.id);
    if (!response || response.loader !== frame.loaderId || response.url !== frame.url.split('#')[0])
      return;
    const result = await this.ask(
      'Page.createIsolatedWorld',
      { frameId: frame.id, worldName: GUARD_WORLD },
      host.sessionId
    );
    const world = this.live.get(host)?.get(result?.executionContextId);
    if (world?.ctx.name !== GUARD_WORLD || world.frame !== frame || !this.facts(s, sid, doc))
      return;
    const out = await this.ask(
      'Runtime.evaluate',
      {
        uniqueContextId: world.ctx.uniqueId,
        expression: 'window.originAgentCluster',
        throwOnSideEffect: true,
        returnByValue: true,
        silent: true,
      },
      host.sessionId
    );
    const facts = await this.verify(s, sid, doc);
    if (
      !facts ||
      out?.exceptionDetails ||
      out?.result?.value !== true ||
      this.responses.get(host)?.get(frame.id) !== response
    )
      return;
    facts.addressed.realm.originAgentCluster = true;
    facts.addressed.documentResponse = { ...facts.addressed.realm, headers: response.headers };
    return facts;
  }

  async verify(s, sid, doc) {
    if (!this.facts(s, sid, doc)) return;
    const tree = await this.ask('Page.getFrameTree', {}, doc.session ? doc.host.sessionId : sid);
    const frames = flatten(tree?.frameTree);
    const verdict = attempt(() => this.g.is.page({ frames: frames.map(fact) }));
    const ids = new Map(frames.map((frame) => [frame.id, frame]));
    let frame = ids.get(doc.frame.id);
    const visited = new Set();
    while (frame && !visited.has(frame)) {
      visited.add(frame);
      const owner = verdict?.frames[frame.id];
      if (
        !owner ||
        owner.protected ||
        owner.sealed ||
        !sameFrame(frame, doc.host.frames.get(frame.id))
      )
        return;
      if (frame === frames[0]) return this.facts(s, sid, doc);
      frame = ids.get(frame.parentId);
    }
  }
}
