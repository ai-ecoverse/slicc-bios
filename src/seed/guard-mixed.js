import { blanked } from './guard-pixels.js';
import { attempt, fact, GUARD_WORLD, keep, Scene } from './guard-scene.js';
import { signsIn } from './guard-sign-in.js';

export { GUARD_WORLD };

const list = (text) => new Set(text.trim().split(/\s+/));
const CAPTURES = list('Page.captureScreenshot Page.printToPDF Page.startScreencast');
const SURFACES =
  list(`${[...CAPTURES].join(' ')} Page.captureSnapshot HeadlessExperimental.beginFrame
  LayerTree.makeSnapshot LayerTree.loadSnapshot LayerTree.replaySnapshot LayerTree.profileSnapshot
  LayerTree.snapshotCommandLog`);
const INPUTS = list(`Input.dispatchMouseEvent Input.dispatchDragEvent Input.dispatchTouchEvent
  Input.dispatchKeyEvent`);
const POINTED = list(`Input.synthesizeTapGesture Input.synthesizeScrollGesture
  Input.synthesizePinchGesture Input.emulateTouchFromMouseEvent`);
const TYPED = list('Input.insertText Input.imeSetComposition');
const SETTLED = list('Network.loadingFinished Network.loadingFailed');
const ANSWERS = list(`Fetch.continueRequest Fetch.continueResponse Fetch.continueWithAuth
  Fetch.fulfillRequest Fetch.failRequest`);
const DRIVES =
  /^(?:Page\.(?:navigate|reload|navigateToHistoryEntry|setDocumentContent)|Runtime\.(?:evaluate|callFunctionOn|runScript)|Input\.|DOM\.(?:set|remove|move|copy|undo|redo))/;
const FRAME_EVENTS = /^Page\.(?:frameAttached|frameDetached|frameNavigated|documentOpened)$/;
const UNPROJECTABLE = 'reply.unprojectable';

const scoped = (sessionId) => (sessionId === undefined ? {} : { sessionId });

function surfaceParams(params, visual) {
  const c = params.clip;
  const inside =
    params.fromSurface !== false &&
    params.captureBeyondViewport === true &&
    c &&
    visual?.scale === 1 &&
    c.x >= visual.pageX &&
    c.y >= visual.pageY &&
    c.width > 0 &&
    c.height > 0 &&
    c.x + c.width <= visual.pageX + visual.clientWidth &&
    c.y + c.height <= visual.pageY + visual.clientHeight;
  return inside ? { ...params, captureBeyondViewport: false } : params;
}

function stageOf(method, params) {
  if (method === 'Fetch.authRequired') return 'auth';
  const answered =
    params.responseStatusCode !== undefined || params.responseErrorReason !== undefined;
  return answered ? 'response' : 'request';
}

export class Mixed {
  constructor(guard, fallback) {
    this.g = guard;
    this.is = guard.is;
    this.fallback = fallback;
    this.generation = 0;
    this.worlds = new Map();
  }

  refusal(reason) {
    const text = attempt(() => this.is.refusal(reason));
    return typeof text === 'string' ? text : this.fallback;
  }

  signsIn(url) {
    return signsIn(url, { cut: this.g.route === 'link' });
  }

  local(guardian, targetId) {
    const all = [...guardian.frames.values()].map(fact).filter((frame) => frame.id);
    const ids = new Map(all.map((frame) => [frame.id, frame]));
    const root = ids.get(targetId) ?? all.find((frame) => !ids.has(frame.parentId));
    if (!root) return [];
    delete root.parentId;
    const kept = [root];
    for (let i = 0; i < kept.length; i += 1)
      for (const frame of all)
        if (frame.parentId === kept[i].id && !kept.includes(frame)) kept.push(frame);
    return kept;
  }

  decide(guardian, targetId) {
    if (guardian.decided?.revision !== guardian.revision) {
      const frames = this.local(guardian, targetId);
      const decision = attempt(() => this.is.page({ frames }));
      guardian.decided = { revision: guardian.revision, frames, decision };
    }
    return guardian.decided;
  }

  cut(guardian, targetId) {
    const { frames, decision } = this.decide(guardian, targetId);
    const root = frames[0] && decision?.frames[frames[0].id];
    return (
      !root ||
      root.protected ||
      root.sealed ||
      frames.some((frame) => !decision.frames[frame.id]?.protected && this.signsIn(frame.url))
    );
  }

  strict(guardian, targetId) {
    const { frames, decision } = this.decide(guardian, targetId);
    if (!decision) return true;
    return frames.slice(1).some((frame) => {
      const verdict = decision.frames[frame.id];
      return verdict?.protected && !verdict.sealed && verdict.role !== 'extension';
    });
  }

  addresses() {
    const own = new Set();
    const attached = new Set([...this.g.sessions.values()].map((entry) => entry.targetId));
    for (const targetId of attached) {
      const guardian = this.g.guardians.get(targetId);
      if (!guardian || this.g.cut.has(targetId)) continue;
      const { frames, decision } = this.decide(guardian, targetId);
      for (const { id, url, loaderId } of frames) {
        const verdict = decision?.frames[id];
        const ordinary = verdict && !verdict.protected && !verdict.sealed;
        if (ordinary && loaderId && url && !this.signsIn(url)) own.add(url);
      }
    }
    return own;
  }

  opener({ openerId, openerFrameId }) {
    const guardian = this.g.guardians.get(openerId);
    if (!guardian || typeof openerFrameId !== 'string') return false;
    return this.decide(guardian, openerId).decision?.frames[openerFrameId]?.protected === true;
  }

  intercept(
    guardian,
    targetId,
    { frameId, request, requestId, resourceType, redirectedRequestId },
    sid
  ) {
    const answer = (method, how = {}) => void this.g.internal(method, { requestId, ...how }, sid);
    const parent = guardian.frames.get(frameId)?.parentId;
    const embedded =
      frameId !== targetId &&
      parent &&
      !guardian.driven &&
      !guardian.drove &&
      !this.signsIn(request?.url);
    if (!this.is.url(request?.url) || embedded) return answer('Fetch.continueRequest');
    if (!guardian.startupRegistered && !parent && redirectedRequestId)
      return answer('Fetch.fulfillRequest', { responseCode: 204 });
    if (resourceType === 'Document' && this.rooted(targetId, frameId)) this.g.cutTarget(targetId);
    answer('Fetch.failRequest', { errorReason: 'BlockedByClient' });
  }

  rooted(targetId, frameId) {
    const frames = this.g.guardians.get(targetId)?.frames;
    if (!frames || frameId === undefined || frameId === targetId) return true;
    return frames.has(frameId) && !frames.get(frameId).parentId;
  }

  evidence(guardian, method, params) {
    const { auxData, origin } = params.context ?? {};
    const frame = guardian.frames.get(auxData?.frameId);
    const named = auxData?.isDefault === true || auxData?.type === 'default';
    if (method !== 'Runtime.executionContextCreated' || !named || !frame?.loaderId) return;
    if (typeof origin !== 'string' || !origin) return;
    frame.defaultContext = { frameId: frame.id, loaderId: frame.loaderId, origin };
    guardian.revision += 1;
  }

  moved(guardian, targetId, method, params) {
    if (FRAME_EVENTS.test(method)) guardian.revision += 1;
    if (method === 'Page.frameRequestedNavigation' && params.frameId === targetId)
      guardian.drove ||= guardian.driven;
    if (method !== 'Page.frameNavigated' || params.frame?.id !== targetId) return;
    guardian.driven = guardian.drove;
    guardian.drove = false;
  }

  drive(session, method) {
    const guardian = session && this.g.guardians.get(session.targetId);
    if (guardian && DRIVES.test(method)) guardian.drove = true;
  }

  stale(call, session) {
    const guardian = session && this.g.guardians.get(session.targetId);
    return Boolean(
      guardian &&
        call.stamp !== undefined &&
        call.stamp !== guardian.revision &&
        this.strict(guardian, session.targetId) &&
        !call.method.startsWith('Input.')
    );
  }

  facts(session, guardian, sessionId) {
    const { frames, decision } = this.decide(guardian, session.targetId);
    const revision = String(guardian.revision);
    const ids = frames.map((frame) => frame.id);
    const receipt = (frame) =>
      frame && {
        sessionId,
        revision,
        frameId: frame.id,
        ...(frame.loaderId ? { loaderId: frame.loaderId } : {}),
      };
    return {
      page: { frames, revision },
      mixed: decision?.mixed !== false,
      byId: new Map(frames.map((frame) => [frame.id, frame])),
      receipt,
      addressed: {
        level: 'page',
        visibility: 'public',
        sessionId,
        targetId: session.targetId,
        revision,
        frame: receipt(frames[0]),
        boundFrames: ids,
        ownFrames: ids,
      },
    };
  }

  async measure(session, guardian, sessionId, want) {
    const scene = new Scene({
      guard: this.g,
      is: this.is,
      worlds: this.worlds,
      session,
      guardian,
      sessionId,
    });
    try {
      return await scene.measure(want);
    } catch {
      this.worlds.clear();
      return null;
    } finally {
      scene.close();
    }
  }

  equivalent(method, params) {
    if (INPUTS.has(method) || SURFACES.has(method)) return [method, params];
    if (POINTED.has(method))
      return ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: params.x, y: params.y }];
    if (TYPED.has(method)) return ['Input.dispatchKeyEvent', { type: 'keyDown' }];
    return [null, null];
  }

  proofs(facts, session, method, params) {
    const out = {};
    const frame = typeof params.frameId === 'string' && facts.byId.get(params.frameId);
    if (frame) out.frame = facts.receipt(frame);
    const realm = session.realms.get(params.uniqueContextId);
    if (realm) out.realm = { ...realm, revision: facts.page.revision };
    const request = session.receipts.get(params.requestId);
    if (request) {
      out.request = { ...request, revision: facts.page.revision };
      out.requestGeneration = request.generation;
    }
    if (method === 'Page.screencastFrameAck' && session.cast?.frames.has(params.sessionId))
      out.cast = { ...facts.addressed.frame, id: params.sessionId };
    if (session.handles.has(params.handle))
      out.stream = { ...facts.addressed.frame, handle: params.handle, kind: 'ordinaryResource' };
    return out;
  }

  scope(message, session) {
    const guardian = session && this.g.guardians.get(session.targetId);
    if (!guardian?.sessionId || !['page', 'iframe'].includes(session.type)) return null;
    const top = session.type === 'page';
    const strict = this.strict(guardian, session.targetId);
    const surface = top && SURFACES.has(message.method);
    const input = top && message.method.startsWith('Input.');
    if (!strict && !surface && !input) return null;
    const [asked, given] = strict
      ? [message.method, message.params]
      : this.equivalent(message.method, message.params);
    return asked ? { guardian, strict, surface, input, asked, given } : null;
  }

  async observe(message, session, { guardian, surface, input, asked, given }) {
    if (!surface && !input) return this.facts(session, guardian, message.sessionId);
    return this.measure(session, guardian, message.sessionId, {
      boxes: CAPTURES.has(message.method),
      visibility: message.method === 'Page.captureScreenshot',
      point: Number.isFinite(given.x) && Number.isFinite(given.y) ? given : null,
      focus: asked === 'Input.dispatchKeyEvent',
    });
  }

  seen(measured) {
    const { page, mixed, alone, stamp } = measured;
    return { seen: page.revision, mixed, alone, stamp };
  }

  shown(cast, message) {
    keep(cast.frames, message.params.sessionId, true, 256);
    return message;
  }

  cast(session, params, measured) {
    if (params === undefined) return;
    session.cast = { params, ...this.seen(measured), frames: new Map() };
  }

  async plan(message, session) {
    const { method, params } = message;
    if (method === 'Page.stopScreencast' && session) session.cast = undefined;
    const scope = this.scope(message, session);
    if (!scope) return null;
    const measured = await this.observe(message, session, scope);
    if (!measured) return this.refusal(UNPROJECTABLE);
    const project = { params: { ...params }, before: scope.surface ? measured : undefined };
    const starts = method === 'Page.startScreencast' ? project.params : undefined;
    if (!scope.strict && !measured.mixed) {
      if (scope.surface) message.project = project;
      this.cast(session, starts, measured);
      return null;
    }
    const proved = scope.strict && !scope.surface && !scope.input;
    const addressed = {
      ...measured.addressed,
      ...(proved ? this.proofs(measured, session, method, params) : {}),
    };
    const page = measured.page;
    const decision = attempt(() =>
      this.is.command({ method: scope.asked, params: scope.given, page, addressed })
    );
    if (!decision) return this.refusal('engine.failure');
    if (decision.action !== 'allow') return this.refusal(decision.reason);
    if (scope.surface || proved) {
      const observed = { revision: page.revision, mixed: measured.mixed };
      message.project = { ...project, addressed, observed };
    }
    if (method === 'Page.captureScreenshot')
      message.params = surfaceParams(params, measured.visual);
    this.cast(session, starts, measured);
    return null;
  }

  release(call, message, session, result) {
    if (typeof result?.stream === 'string') session.handles.add(result.stream);
    const out = this.g.post(call, result, session);
    if (typeof out === 'string') return this.g.refuse(call, out);
    this.g.deliver({ ...message, ...scoped(call.sessionId), result: out });
  }

  async reply(call, message, session) {
    const project = call.project;
    const guardian = session && this.g.guardians.get(session.targetId);
    if (!guardian) return this.g.refuse(call, this.refusal(UNPROJECTABLE));
    if (project.before) return this.captured(call, message, session, guardian);
    const now = this.facts(session, guardian, call.sessionId);
    const facts = {
      method: call.method,
      params: project.params,
      page: now.page,
      addressed: project.addressed,
      observed: project.observed,
    };
    const answer = message.error
      ? { ...facts, backendError: message.error }
      : { ...facts, result: message.result };
    const decision = attempt(() => this.is.reply(answer));
    if (!decision?.result)
      return this.g.refuse(call, this.refusal(decision?.reason ?? 'engine.failure'));
    if (ANSWERS.has(call.method)) session.receipts.delete(project.params.requestId);
    return this.release(call, message, session, decision.result);
  }

  async captured(call, message, session, guardian) {
    const { before, params } = call.project;
    if (message.error) return this.g.deliver({ ...message, ...scoped(call.sessionId) });
    if (this.settled(before, guardian))
      return this.release(call, message, session, message.result ?? {});
    const after = await this.measure(session, guardian, call.sessionId, {
      boxes: CAPTURES.has(call.method),
    });
    if (!after) return this.g.refuse(call, this.refusal(UNPROJECTABLE));
    const mixed = before.mixed || after.mixed || before.page.revision !== after.page.revision;
    const result = message.result ?? {};
    if (!mixed) return this.release(call, message, session, result);
    if (!CAPTURES.has(call.method)) return this.g.refuse(call, this.refusal(UNPROJECTABLE));
    const observed = { mixed, revision: before.page.revision };
    const decision = attempt(() =>
      this.is.reply({ method: call.method, params, result, page: after.page, observed })
    );
    const rects = decision?.result?.rects;
    if (!Array.isArray(rects))
      return this.g.refuse(call, this.refusal(decision?.reason ?? UNPROJECTABLE));
    if (!rects.length || call.method === 'Page.startScreencast')
      return this.release(call, message, session, result);
    const shot = call.method === 'Page.captureScreenshot';
    const data =
      shot && (await blanked(result.data, rects, params.format, params.quality).catch(() => null));
    if (!data) return this.g.refuse(call, this.refusal(UNPROJECTABLE));
    return this.release(call, message, session, { ...result, data });
  }

  settled(seen, guardian) {
    return seen.alone && !seen.mixed && seen.stamp === guardian.revision;
  }

  async frame(message, session, guardian) {
    const { params, sessionId } = message;
    const cast = session.cast;
    if (this.settled(cast, guardian)) return this.shown(cast, message);
    const now = await this.measure(session, guardian, sessionId, { boxes: true });
    const seen = { revision: cast.seen, mixed: cast.mixed };
    if (now) Object.assign(cast, this.seen(now));
    const shown = (out) => this.shown(cast, out);
    if (now && !now.mixed && !seen.mixed) return shown(message);
    const context = now && {
      ...now.addressed,
      observed: { ...now.addressed.frame, ...seen },
      screencastParams: cast.params,
    };
    const decision =
      now &&
      attempt(() => this.is.event({ method: message.method, params, page: now.page, context }));
    const rects = decision?.action === 'rewrite' ? decision.params?.rects : null;
    const format = cast.params.format ?? 'jpeg';
    const data =
      Array.isArray(rects) &&
      (await blanked(params.data, rects, format, cast.params.quality).catch(() => null));
    if (data) return shown({ ...message, params: { ...params, data } });
    void this.g.internal('Page.screencastFrameAck', { sessionId: params.sessionId }, sessionId);
    return null;
  }

  unplaced(guardian, method, params) {
    const id = params.context?.auxData?.frameId;
    return (
      method === 'Runtime.executionContextCreated' &&
      typeof id === 'string' &&
      !guardian.frames.has(id)
    );
  }

  created(facts, context) {
    const frame = facts.byId.get(context?.auxData?.frameId);
    const realm = {
      ...facts.receipt(frame),
      id: context?.id,
      uniqueId: context?.uniqueId,
      isDefault: context?.auxData?.isDefault === true,
      published: true,
      origin: context?.origin,
    };
    return { owner: frame, realm };
  }

  realmOf(facts, session, params) {
    const details = params.exceptionDetails ?? params;
    const unique =
      params.executionContextUniqueId ?? session.realmIds.get(details.executionContextId);
    const realm = session.realms.get(unique) ?? null;
    return { owner: realm ? facts.byId.get(realm.frameId) : facts.page.frames[0], realm };
  }

  requestOf(facts, session, method, params) {
    const fresh = method === 'Network.requestWillBeSent' || method.startsWith('Fetch.');
    const known = session.receipts.get(params.requestId);
    const owner = facts.byId.get(fresh ? params.frameId : known?.frameId);
    if (!fresh) return { owner, request: known && { ...known, revision: facts.page.revision } };
    const request = {
      ...facts.receipt(owner),
      generation: String(++this.generation),
      requestId: params.requestId,
      kind: method.startsWith('Fetch.') ? 'fetch' : 'network',
      stage: stageOf(method, params),
      url: params.request?.url,
      published: true,
    };
    return { owner, request };
  }

  attribute(facts, session, method, params) {
    if (method === 'Runtime.executionContextCreated') return this.created(facts, params.context);
    if (method.startsWith('Runtime.')) return this.realmOf(facts, session, params);
    if (/^(?:Network|Fetch)\./.test(method)) return this.requestOf(facts, session, method, params);
    const id = params.frame?.id ?? params.frameId;
    return { owner: typeof id === 'string' ? facts.byId.get(id) : facts.page.frames[0] };
  }

  context(facts, session, method, params) {
    const { owner, realm, request } = this.attribute(facts, session, method, params);
    const at = facts.receipt(owner) ?? { sessionId: facts.addressed.sessionId };
    const context = { ...facts.addressed, frame: at };
    const observed = { ...at, mixed: facts.mixed };
    if (realm) {
      context.realm = { ...realm, revision: facts.page.revision };
      observed.uniqueId = realm.uniqueId;
    }
    if (request) {
      context.request = request;
      context.requestGeneration = request.generation;
      observed.generation = request.generation;
    }
    return { ...context, observed };
  }

  learned(session, method, params, context) {
    const { realm, request } = context;
    if (method === 'Runtime.executionContextCreated' && realm) {
      keep(session.realms, realm.uniqueId, realm);
      keep(session.realmIds, realm.id, realm.uniqueId);
    }
    if (method === 'Runtime.executionContextDestroyed' && realm) {
      session.realms.delete(realm.uniqueId);
      session.realmIds.delete(realm.id);
    }
    if (method === 'Runtime.executionContextsCleared') {
      session.realms.clear();
      session.realmIds.clear();
    }
    if (SETTLED.has(method)) session.receipts.delete(params.requestId);
    else if (request) keep(session.receipts, params.requestId, request);
  }

  async event(message, session) {
    const { method, params = {}, sessionId } = message;
    const guardian = this.g.guardians.get(session.targetId);
    if (!guardian) return message;
    if (method === 'Page.screencastFrame' && session.cast && session.type === 'page')
      return this.frame(message, session, guardian);
    if (!this.strict(guardian, session.targetId) && !this.unplaced(guardian, method, params))
      return message;
    const facts = this.facts(session, guardian, sessionId);
    const context = this.context(facts, session, method, params);
    const decision = attempt(() => this.is.event({ method, params, page: facts.page, context }));
    if (decision?.action === 'internal') this.settle(message);
    if (decision?.action !== 'pass' && decision?.action !== 'rewrite') return null;
    this.learned(session, method, params, context);
    return decision.action === 'rewrite' ? { ...message, params: decision.params } : message;
  }

  settle({ method, params, sessionId }) {
    const { requestId } = params;
    if (method === 'Fetch.authRequired')
      return void this.g.internal(
        'Fetch.continueWithAuth',
        { requestId, authChallengeResponse: { response: 'CancelAuth' } },
        sessionId
      );
    if (method === 'Fetch.requestPaused')
      void this.g.internal('Fetch.continueRequest', { requestId }, sessionId);
  }
}
