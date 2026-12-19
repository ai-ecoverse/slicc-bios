export const GUARD_WORLD = 'slicc-guard-measure';

const FIELDS = ['id', 'parentId', 'loaderId', 'url', 'securityOrigin', 'unreachableUrl'];
const FRAMED = /^(?:IFRAME|FRAME|FENCEDFRAME|PORTAL)$/;
const BOX =
  'function(){const r=this.getBoundingClientRect(),s=getComputedStyle(this);return {x:r.x,y:r.y,width:r.width,height:r.height,left:this.clientLeft+parseFloat(s.paddingLeft),top:this.clientTop+parseFloat(s.paddingTop),flat:Math.abs(r.width-this.offsetWidth)<1&&Math.abs(r.height-this.offsetHeight)<1}}';
const VIEW =
  '({width:innerWidth,height:innerHeight,deviceScaleFactor:devicePixelRatio,scrollOffsetX:scrollX,scrollOffsetY:scrollY,offsetTop:0})';
const FOCUS =
  '(()=>{let n=document.activeElement;while(n?.shadowRoot?.activeElement)n=n.shadowRoot.activeElement;return n})()';

export const fact = (frame) => {
  const out = {};
  for (const key of FIELDS) {
    const value = key === 'unreachableUrl' ? (frame?.[key] ?? frame?.unreachableURL) : frame?.[key];
    if (typeof value === 'string') out[key] = value;
  }
  const seen = frame?.defaultContext;
  if (seen && typeof seen === 'object') out.defaultContext = { ...seen };
  return out;
};
export const flatten = (node) =>
  node?.frame ? [node.frame, ...(node.childFrames ?? []).flatMap(flatten)] : [];
export const attempt = (run) => {
  try {
    return run();
  } catch {
    return null;
  }
};
export const keep = (map, key, value, max = 4096) => {
  if (map.size >= max) map.delete(map.keys().next().value);
  map.set(key, value);
};

export class Scene {
  constructor({ guard, is, worlds, session, guardian, sessionId }) {
    Object.assign(this, { guard, is, worlds, session, guardian, sessionId });
    this.host = guardian.sessionId;
    this.peeks = [];
    this.frames = [];
    this.docs = new Map();
  }

  async ask(method, params = {}, on = this.host) {
    const answer = await this.guard.internal(method, params, on ?? undefined);
    if (answer.error || !answer.result) throw new Error(answer.error?.message ?? method);
    return answer.result;
  }

  release(objectId, on) {
    if (objectId) void this.guard.internal('Runtime.releaseObject', { objectId }, on);
  }

  close() {
    for (const id of this.peeks)
      void this.guard.internal('Target.detachFromTarget', { sessionId: id });
  }

  async peek(targetId) {
    const { promise, resolve } = Promise.withResolvers();
    this.guard.peeking.set(targetId, promise);
    try {
      const answer = await this.guard.internal('Target.attachToTarget', {
        targetId,
        flatten: true,
      });
      const sessionId = answer.result?.sessionId;
      if (sessionId) {
        this.guard.peeks.add(sessionId);
        this.peeks.push(sessionId);
      }
      return sessionId ?? null;
    } finally {
      resolve();
      if (this.guard.peeking.get(targetId) === promise) this.guard.peeking.delete(targetId);
    }
  }

  async discover() {
    const [tree, { targetInfos = [] }] = await Promise.all([
      this.ask('Page.getFrameTree'),
      this.ask('Target.getTargets', {}, null),
    ]);
    this.frames = flatten(tree.frameTree).map(fact);
    const root = this.frames[0];
    if (!root?.id) return false;
    delete root.parentId;
    for (const frame of this.frames) this.docs.set(frame.id, this.host);
    const parentOf = (t) =>
      t.parentFrameId ?? (t.parentId === this.session.targetId ? root.id : t.parentId);
    const known = (id) => this.frames.some((frame) => frame.id === id);
    for (let i = 0; i < 64; i += 1) {
      const info = targetInfos.find(
        (t) => t.type === 'iframe' && known(parentOf(t)) && !known(t.targetId)
      );
      if (!info) return true;
      const entry = { id: info.targetId, parentId: parentOf(info), url: info.url ?? '' };
      this.frames.push(entry);
      if (!(await this.open(entry))) return false;
    }
    return true;
  }

  async open(entry) {
    const typed = { ...entry, type: 'iframe' };
    if (attempt(() => this.is.capture(typed)) !== 'allow') return true;
    const inner = await this.peek(entry.id).catch(() => null);
    const tree =
      inner &&
      (await this.ask('Page.getFrameTree', {}, inner).then(
        (r) => flatten(r.frameTree).map(fact),
        () => null
      ));
    if (!tree?.length || tree[0].id !== entry.id) return !this.is.frame(typed);
    Object.assign(entry, tree[0], { parentId: entry.parentId });
    this.frames.push(...tree.slice(1));
    for (const frame of tree) this.docs.set(frame.id, inner);
    return true;
  }

  classify() {
    this.decided = attempt(() => this.is.page({ frames: this.frames }));
    if (!this.decided) return false;
    this.byId = new Map(this.frames.map((frame) => [frame.id, frame]));
    this.shown = this.frames.filter((frame) => !this.covered(frame));
    this.root = this.shown[0];
    this.origins = new Map([[this.root.id, { x: 0, y: 0 }]]);
    return true;
  }

  blank(frame) {
    return this.decided.frames[frame.id]?.capture === 'blank';
  }

  covered(frame) {
    for (let p = this.byId.get(frame.parentId); p; p = this.byId.get(p.parentId))
      if (this.blank(p)) return true;
    return false;
  }

  world(frameId) {
    const key = `${this.docs.get(frameId)}/${frameId}/${this.byId.get(frameId)?.loaderId ?? ''}`;
    if (!this.worlds.has(key)) {
      const made = { frameId, worldName: GUARD_WORLD };
      const pending = this.ask('Page.createIsolatedWorld', made, this.docs.get(frameId));
      keep(
        this.worlds,
        key,
        pending.then((r) => r.executionContextId),
        256
      );
      pending.catch(() => this.worlds.delete(key));
    }
    return this.worlds.get(key);
  }

  async rect(frame) {
    const on = this.docs.get(frame.parentId);
    if (!on) throw new Error('unhosted');
    const { backendNodeId } = await this.ask('DOM.getFrameOwner', { frameId: frame.id }, on);
    const executionContextId = await this.world(frame.parentId);
    const { object } = await this.ask('DOM.resolveNode', { backendNodeId, executionContextId }, on);
    const called = { objectId: object.objectId, functionDeclaration: BOX, returnByValue: true };
    const r = await this.ask('Runtime.callFunctionOn', called, on).finally(() =>
      this.release(object.objectId, on)
    );
    if (r.exceptionDetails || !r.result?.value) throw new Error('box');
    return r.result.value;
  }

  async origin(frame) {
    if (this.origins.has(frame.id)) return this.origins.get(frame.id);
    const at = await this.origin(this.byId.get(frame.parentId));
    const r = await this.rect(frame);
    if (!r.flat) throw new Error('transformed');
    const value = { x: at.x + r.x + r.left, y: at.y + r.y + r.top };
    this.origins.set(frame.id, value);
    return value;
  }

  async measureView() {
    const contextId = await this.world(this.root.id);
    const view = await this.ask('Runtime.evaluate', {
      expression: VIEW,
      contextId,
      returnByValue: true,
    });
    if (view.exceptionDetails || !view.result?.value) throw new Error('viewport');
    ({ cssVisualViewport: this.visual } = await this.ask('Page.getLayoutMetrics'));
    this.viewport = {
      ...view.result.value,
      pageScaleFactor: this.visual?.scale,
      offsetX: this.visual?.offsetX,
      offsetY: this.visual?.offsetY,
    };
  }

  async measureBoxes() {
    for (const frame of this.shown.slice(1)) {
      if (!this.blank(frame)) continue;
      const placed = await Promise.all([
        this.origin(this.byId.get(frame.parentId)),
        this.rect(frame),
      ]).catch(() => null);
      if (!placed) continue;
      const [at, r] = placed;
      frame.box = { x: at.x + r.x, y: at.y + r.y, width: r.width, height: r.height };
      frame.documentBox = {
        ...frame.box,
        x: frame.box.x + this.viewport.scrollOffsetX,
        y: frame.box.y + this.viewport.scrollOffsetY,
      };
    }
  }

  receipt(frame) {
    return (
      frame && {
        sessionId: this.sessionId,
        revision: this.revision,
        frameId: frame.id,
        loaderId: frame.loaderId,
      }
    );
  }

  async owners() {
    const found = new Map();
    for (const frame of this.shown.slice(1)) {
      if (this.docs.get(frame.parentId) !== this.host) continue;
      const owner = await this.ask('DOM.getFrameOwner', { frameId: frame.id }).catch(() => null);
      if (owner?.backendNodeId) found.set(owner.backendNodeId, frame);
    }
    return found;
  }

  nearest(frame) {
    let at = frame;
    while (at && this.covered(at)) at = this.byId.get(at.parentId);
    return at;
  }

  nested(frame) {
    return (
      this.docs.get(frame.id) !== this.host &&
      this.shown.some((other) => other.parentId === frame.id)
    );
  }

  async hit(owners, { x, y }) {
    const at = { x: Math.floor(x), y: Math.floor(y) };
    const hit = await this.ask('DOM.getNodeForLocation', at).catch(() => null);
    const frame = this.nearest(owners.get(hit?.backendNodeId) ?? this.byId.get(hit?.frameId));
    return frame && !this.nested(frame) ? { ...this.receipt(frame), x, y } : undefined;
  }

  async focus(owners) {
    const contextId = await this.world(this.root.id);
    const found = await this.ask('Runtime.evaluate', { expression: FOCUS, contextId }).catch(
      () => null
    );
    const objectId = found?.result?.objectId;
    if (!objectId) return undefined;
    const described = await this.ask('DOM.describeNode', { objectId, depth: 0 })
      .catch(() => null)
      .finally(() => this.release(objectId, this.host));
    const node = described?.node;
    const owner = owners.get(node?.backendNodeId);
    if (owner)
      return this.shown.some((f) => f.parentId === owner.id) ? undefined : this.receipt(owner);
    const closed = node?.shadowRoots?.some((root) => root.shadowRootType === 'closed');
    return node?.nodeType === 1 && !FRAMED.test(node.nodeName ?? '') && !closed
      ? this.receipt(this.root)
      : undefined;
  }

  async measure({ boxes = false, point = null, focus = false, visibility = false }) {
    this.stamp = this.guardian.revision;
    if (!(await this.discover()) || !this.classify()) return null;
    const mixed = this.decided.mixed;
    const measuring = mixed && (boxes || point || focus);
    if (measuring) {
      await this.measureView();
      await this.measureBoxes();
    }
    this.revision = JSON.stringify([this.guardian.revision, this.shown, this.viewport ?? null]);
    const ids = this.shown.map((frame) => frame.id);
    const addressed = {
      level: 'page',
      visibility: 'public',
      sessionId: this.sessionId,
      targetId: this.session.targetId,
      revision: this.revision,
      frame: this.receipt(this.root),
      boundFrames: ids,
      ownFrames: ids.filter((id) => this.docs.get(id) === this.host),
    };
    if (measuring && (point || focus)) {
      const owners = await this.owners();
      if (point) addressed.hit = await this.hit(owners, point);
      if (focus) addressed.focus = await this.focus(owners);
    }
    const page = { frames: this.shown, revision: this.revision };
    if (this.viewport) page.viewport = this.viewport;
    const alone = this.frames.length === 1;
    let hidden = false;
    if (visibility) {
      const contextId = await this.world(this.root.id);
      if (contextId !== undefined) {
        const read = await this.ask('Runtime.evaluate', {
          expression: 'document.hidden',
          contextId,
          returnByValue: true,
        });
        hidden = read.result?.value === true;
      }
    }
    return { page, mixed, alone, hidden, visual: this.visual, addressed, stamp: this.stamp };
  }
}
