import { Documents } from './guard-documents.js';
import { attempt } from './guard-scene.js';

const SCRIPT = 'Page.addScriptToEvaluateOnNewDocument';
const DROP = 'Page.removeScriptToEvaluateOnNewDocument';
const BIND = 'Runtime.addBinding';
const UNBIND = 'Runtime.removeBinding';
const CALLED = 'Runtime.bindingCalled';
const PREFIX = 'slicc-document-';
const LIMIT = 128;
const permit = (g, method, params, facts, extra, filter, explain = false) => {
  if (!facts) return;
  const { page, addressed } = facts;
  const question = { method, params, page, addressed: { ...addressed, ...extra } };
  const decision = attempt(() => g.is.command(question));
  if (decision?.action === 'refuse' && explain) return g.mixed.refusal(decision.reason);
  if (decision?.action !== 'allow' || decision.replyFilter !== filter) return;
  return attempt(() =>
    g.is.reply({
      ...question,
      result: {},
      observed: { revision: page.revision, mixed: facts.mixed },
    })
  )?.result;
};
const scoped = (params, ctx) =>
  params.executionContextId !== undefined
    ? params.executionContextId === ctx.id
    : params.executionContextName
      ? !ctx.auxData.isDefault && ctx.name === params.executionContextName
      : ctx.auxData.isDefault === true;
const binding = (s, doc, name) => s.startup?.bindings.get(name)?.copies.get(doc);

export class Startup extends Documents {
  interceptCut(method, p, sid) {
    if (method !== 'Fetch.requestPaused') return;
    const blocked = !p.request?.url || this.g.is.url(p.request.url);
    const answer = blocked ? 'Fetch.failRequest' : 'Fetch.continueRequest';
    const params = blocked
      ? { requestId: p.requestId, errorReason: 'BlockedByClient' }
      : { requestId: p.requestId };
    void this.g.internal(answer, params, sid);
  }

  handles(method, params, inert) {
    return (
      method === BIND ||
      method === UNBIND ||
      (method === SCRIPT && !inert(params.source)) ||
      (method === DROP &&
        typeof params.identifier === 'string' &&
        params.identifier.startsWith(PREFIX))
    );
  }

  state(s) {
    return (s.startup ??= { scripts: new Map(), bindings: new Map() });
  }

  async command({ method, params, sessionId: sid }, s) {
    const facts = this.facts(s, sid);
    if (!facts || !['devtools', 'extension', 'link'].includes(this.g.route)) return;
    const state = this.state(s);
    if (method === DROP) return state.scripts.delete(params.identifier) ? {} : undefined;
    if (method === SCRIPT) return this.registerScript(s, params, facts, state);
    if (method === UNBIND) {
      const answer = permit(
        this.g,
        method,
        params,
        facts,
        { bindingScoped: true },
        'removeBinding'
      );
      if (answer && state.bindings.has(params.name) && (await this.remove(s, sid, params.name)))
        return answer;
      return;
    }
    return this.registerBinding(s, sid, params, facts, state);
  }

  async registerScript(s, params, facts, state) {
    if (
      this.g.unproved.has(s.targetId) ||
      params.worldName ||
      typeof params.source !== 'string' ||
      params.source.length > 8 * 1024 * 1024 ||
      state.scripts.size >= LIMIT
    )
      return;
    const id = PREFIX + crypto.randomUUID();
    const host = this.g.guardians.get(s.targetId);
    const root = [...(this.live.get(host)?.values() ?? [])].find(
      (d) => d.ctx.auxData.isDefault && host.frames.get(facts.addressed.frame.frameId) === d.frame
    );
    if (!root || !(await this.authorized(s, facts.addressed.sessionId, root))) return;
    facts = this.facts(s, facts.addressed.sessionId, root);
    const answer = permit(
      this.g,
      SCRIPT,
      params,
      facts,
      { startupMode: 'guardInstalled', clientScriptIdentifier: id },
      'clientScriptIdentifier'
    );
    if (answer?.identifier === id) {
      host.startupRegistered = true;
      host.drove = true;
      state.scripts.set(id, {
        params,
        seen: new WeakSet(this.g.guardians.get(s.targetId).frames.values()),
      });
      return answer;
    }
  }

  async bindingTargets(s, sid, params, facts) {
    const host = this.g.guardians.get(s.targetId);
    const selected = this.placed(s, params.executionContextId);
    const candidates = selected ? [selected] : [...(this.live.get(host)?.values() ?? [])];
    const docs = candidates.filter((d) => this.facts(s, sid, d));
    if (
      params.executionContextId !== undefined &&
      !docs.some(
        (d) =>
          d.ctx.id === params.executionContextId &&
          (d.ctx.auxData.isDefault === true || selected === d) &&
          s.published?.get(d.ctx.id) === d.ctx.uniqueId
      )
    )
      return;
    if (
      params.executionContextName &&
      ![...(s.worldScripts?.values() ?? [])].includes(params.executionContextName) &&
      ![...(s.placed?.keys() ?? [])].some(
        (id) => this.placed(s, id)?.ctx.name === params.executionContextName
      )
    )
      return;
    const wide = params.executionContextId === undefined && !params.executionContextName;
    const root = docs.find(
      (d) => d.ctx.auxData.isDefault && d.frame.id === facts.addressed.frame.frameId
    );
    const destinations = docs.filter((d) => scoped(params, d.ctx));
    const first = wide ? root : (destinations[0] ?? root);
    if (!first) return;
    if (!wide || this.g.route !== 'link') return { first, destinations };
    const eligible = [first];
    for (const child of destinations) {
      if (child === first) continue;
      const verified = await this.verify(s, sid, child);
      if (!verified) return;
      if (await this.authorized(s, sid, child, verified)) eligible.push(child);
    }
    return { first, destinations: eligible };
  }

  async registerBinding(s, sid, params, facts, state) {
    const existing = state.bindings.get(params.name);
    if (!existing && state.bindings.size >= LIMIT) return;
    const targets = await this.bindingTargets(s, sid, params, facts);
    if (!targets) return;
    const { first, destinations } = targets;
    if (existing) {
      if (
        JSON.stringify(params) === JSON.stringify(existing.params) &&
        destinations.every((d) => existing.copies.get(d)?.acknowledged)
      )
        return {};
      return;
    }
    if (this.g.unproved.has(s.targetId) && first.ctx.auxData.isDefault && scoped(params, first.ctx))
      return;
    const record = {
      params,
      copies: new Map(),
      pending: new WeakMap(),
      generation: crypto.randomUUID(),
    };
    const answer = await this.available(s, sid, first, params, true);
    if (!answer || typeof answer === 'string') return answer;
    first.host.drove = true;
    state.bindings.set(params.name, record);
    for (const doc of destinations) {
      if (!(await this.install(s, sid, doc, record))) {
        await this.remove(s, sid, params.name);
        return;
      }
    }
    return this.facts(s, sid, first) && answer;
  }

  async check(sid, doc, expression) {
    const out = await this.ask(
      'Runtime.evaluate',
      {
        uniqueContextId: doc.ctx.uniqueId,
        expression,
        returnByValue: true,
        throwOnSideEffect: true,
        disableBreaks: true,
        silent: true,
      },
      sid
    );
    return !out?.exceptionDetails && out?.result?.type === 'boolean' && out.result.value === true;
  }

  releaseAllowed(facts) {
    return permit(
      this.g,
      SCRIPT,
      { source: 'void 0' },
      facts,
      { startupMode: 'guardInstalled', clientScriptIdentifier: 'release', startupRelease: true },
      'clientScriptIdentifier'
    );
  }

  async authorized(s, sid, doc, verified) {
    let facts = verified ?? (await this.verify(s, sid, doc));
    if (facts && !this.releaseAllowed(facts)) facts = await this.clustered(s, sid, doc);
    return facts && this.releaseAllowed(facts) && facts;
  }

  async available(s, sid, doc, params, explain = false) {
    const facts = await this.authorized(s, sid, doc);
    if (!facts || typeof params.name !== 'string') return;
    if (!(await this.check(sid, doc, `!(${JSON.stringify(params.name)} in this)`))) return;
    const now = this.facts(s, sid, doc);
    if (now?.page.revision !== facts.page.revision) return;
    const bindingNameCheck = { ...now.addressed.realm, name: params.name, absent: true };
    return permit(
      this.g,
      BIND,
      params,
      now,
      { bindingScoped: true, bindingNameCheck },
      params.executionContextId === undefined ? 'emulateBinding' : 'ack',
      explain
    );
  }

  namedWorld(s, doc, name) {
    const visible = s.publicWorlds?.get(doc.ctx.id);
    return (
      visible?.frame === doc.frame &&
      visible.host === doc.host &&
      visible.ctx.name === name &&
      visible.ctx.uniqueId === doc.ctx.uniqueId &&
      s.published?.get(doc.ctx.id) === doc.ctx.uniqueId
    );
  }

  install(s, sid, doc, record) {
    const worldName = this.g.route === 'link' && record.params.executionContextName;
    if (worldName && !this.namedWorld(s, doc, worldName)) return false;
    if (!record.pending.has(doc)) {
      const copy = this.copy(s, sid, doc, record, worldName).finally(() =>
        record.pending.delete(doc)
      );
      record.pending.set(doc, copy);
    }
    return record.pending.get(doc);
  }

  async copy(s, sid, doc, record, worldName) {
    const { name } = record.params;
    const params = { name, executionContextId: doc.ctx.id };
    const current = () => s.startup.bindings.get(name) === record && this.facts(s, sid, doc);
    if (!(await this.available(s, sid, doc, params)) || !current() || record.copies.size >= 1024)
      return false;
    const revision = current().page.revision;
    const confined = () => this.namedWorld(s, doc, worldName) && current()?.addressed.confinedWorld;
    if (worldName) {
      if (!confined()) return false;
      const placed = await this.ask(
        'Page.createIsolatedWorld',
        { frameId: doc.frame.id, worldName },
        sid
      );
      if (
        placed?.executionContextId !== doc.ctx.id ||
        !confined() ||
        current().page.revision !== revision
      )
        return false;
    }
    const result = await this.ask(BIND, params, sid);
    if (
      !result ||
      typeof result !== 'object' ||
      Array.isArray(result) ||
      Object.keys(result).length ||
      !current()
    )
      return false;
    const key = JSON.stringify(name);
    if (!(await this.check(sid, doc, `typeof this[${key}] === 'function'`))) return false;
    const facts = await this.authorized(s, sid, doc);
    if (!current() || facts?.page.revision !== revision || (worldName && !confined())) return false;
    record.copies.set(doc, {
      ...facts.addressed.realm,
      bindingGeneration: record.generation,
      acknowledged: true,
      documentResponse: facts.addressed.documentResponse,
    });
    return true;
  }

  async remove(s, sid, name) {
    const record = s.startup.bindings.get(name);
    s.startup.bindings.delete(name);
    const answer = await this.ask(UNBIND, { name }, sid);
    if (!answer) return false;
    for (const doc of record.copies.keys()) {
      if (!(await this.verify(s, sid, doc))) continue;
      const out = await this.ask(
        'Runtime.evaluate',
        {
          uniqueContextId: doc.ctx.uniqueId,
          expression: `delete this[${JSON.stringify(name)}]`,
          returnByValue: true,
          silent: true,
        },
        sid
      );
      if (out?.result?.value !== true) return false;
    }
    return true;
  }

  retired(s, method, p) {
    if (method === 'Runtime.executionContextsCleared') {
      s?.published?.clear();
      s?.placed?.clear();
      s?.publicWorlds?.clear();
    }
    if (method === 'Runtime.executionContextDestroyed') {
      s?.published?.delete(p.executionContextId);
      s?.placed?.delete(p.executionContextId);
      s?.publicWorlds?.delete(p.executionContextId);
    }
    if (method === 'Runtime.executionContextCreated') s?.published?.delete(p.context?.id);
  }

  observed(s, p) {
    const host = s && this.g.guardians.get(s.targetId);
    const publicDoc = s && this.placed(s, p.executionContextId);
    const doc =
      publicDoc && binding(s, publicDoc, p.name)
        ? publicDoc
        : this.live.get(host)?.get(p.executionContextId);
    const receipt = s && binding(s, doc, p.name);
    return receipt && s.published?.get(doc.ctx.id) === doc.ctx.uniqueId && { receipt, doc };
  }

  event(s, { method, params, sessionId }, at) {
    if (
      !at ||
      binding(s, at.doc, params.name) !== at.receipt ||
      s.published?.get(at.doc.ctx.id) !== at.doc.ctx.uniqueId
    )
      return false;
    const facts = this.facts(s, sessionId, at.doc);
    if (!facts) return false;
    if (at.receipt.documentResponse) {
      if (
        this.responses.get(at.doc.host)?.get(at.doc.frame.id)?.headers !==
        at.receipt.documentResponse.headers
      )
        return false;
      facts.addressed.realm.originAgentCluster = true;
      facts.addressed.documentResponse = {
        ...at.receipt.documentResponse,
        revision: facts.page.revision,
      };
    }
    if (!this.releaseAllowed(facts)) return false;
    const realm = { ...facts.addressed.realm, published: true };
    const receipt = { ...at.receipt, revision: realm.revision };
    const context = {
      ...facts.addressed,
      realm,
      startupBinding: true,
      startupReleased: true,
      installedBindings: { [params.name]: receipt },
      queued: true,
      observed: { ...at.receipt, published: true, startupReleased: true, mixed: facts.mixed },
    };
    return (
      attempt(() => this.g.is.event({ method, params, page: facts.page, context }))?.action ===
      'pass'
    );
  }

  runtime(host, target, method, p) {
    if (
      method === 'Runtime.executionContextsCleared' ||
      method === 'Runtime.executionContextDestroyed'
    ) {
      for (const s of this.g.sessions.values()) {
        if (s.targetId === target) {
          this.retired(s, method, p);
          if (s.startup) this.forget(s, method, p.executionContextId);
        }
      }
    }
    const doc = this.context(host, method, p);
    if (!doc) return;
    for (const [sid, s] of this.g.sessions)
      if (s.targetId === target && s.startup) void this.release(s, sid, doc).catch(() => {});
  }

  forget(s, method, id) {
    for (const record of s.startup.bindings.values()) {
      for (const doc of record.copies.keys()) {
        if (method === 'Runtime.executionContextsCleared' || id === doc.ctx.id)
          record.copies.delete(doc);
      }
    }
  }

  published(s, { method, params, sessionId }) {
    publication(s, method, params);
    this.publishedWorld(s, params.context);
    if (this.g.route !== 'link' || !s.startup || method !== 'Runtime.executionContextCreated')
      return;
    const ctx = params.context;
    const host = this.g.guardians.get(s.targetId);
    const doc = this.live.get(host)?.get(ctx?.id);
    if (doc?.ctx.uniqueId && doc.ctx.uniqueId === ctx.uniqueId)
      void this.release(s, sessionId, doc).catch(() => {});
  }

  async release(s, sid, doc) {
    if (!this.facts(s, sid, doc)) return;
    for (const record of s.startup.bindings.values()) {
      if (
        record.params.executionContextId !== undefined ||
        !scoped(record.params, doc.ctx) ||
        record.copies.has(doc)
      )
        continue;
      if (!(await this.install(s, sid, doc, record))) return;
    }
    return this.scripts(s, sid, doc);
  }

  async scripts(s, sid, doc) {
    if (!doc.ctx.auxData.isDefault || !this.commits.has(doc.frame)) return;
    for (const [id, script] of s.startup.scripts) {
      if (script.seen.has(doc.frame)) continue;
      const facts = await this.authorized(s, sid, doc);
      if (!facts || s.startup.scripts.get(id) !== script) return;
      if (script.seen.has(doc.frame)) continue;
      script.seen.add(doc.frame);
      await this.ask(
        'Runtime.evaluate',
        { expression: script.params.source, uniqueContextId: doc.ctx.uniqueId, silent: true },
        sid
      );
    }
  }
}

function publication(s, method, p) {
  if (method === 'Runtime.executionContextsCleared') s.published?.clear();
  if (method === 'Runtime.executionContextDestroyed') s.published?.delete(p.executionContextId);
  if (method === 'Runtime.executionContextCreated' && p.context?.uniqueId) {
    s.published ??= new Map();
    if (s.published.size < 1024) s.published.set(p.context.id, p.context.uniqueId);
  }
}

export const isBindingEvent = (method) => method === CALLED;
