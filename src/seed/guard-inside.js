import { attempt } from './guard-scene.js';
import { signsIn } from './guard-sign-in.js';
import { isHeld } from './held.js';

export const INSIDE =
  'slicc: refused: this frame is inside seven’s or the vault’s own page, so the guard doesn’t let it capture, close, reload or send input to that page; script the frame with Runtime.evaluate instead';
const list = (text) => new Set(text.trim().split(/\s+/));
const ROLES = list('seven slicc extra');
const TAB = list(`
  Page.captureScreenshot Page.captureSnapshot Page.printToPDF Page.startScreencast
  HeadlessExperimental.beginFrame Page.bringToFront Page.close Page.crash Page.reload
  Page.setWebLifecycleState Page.getNavigationHistory Page.navigateToHistoryEntry
  Page.resetNavigationHistory`);
const TARGETS = list('Target.closeTarget Target.activateTarget Browser.getWindowForTarget');

export class Inside {
  constructor(guard) {
    this.g = guard;
    this.proofs = new Map();
    this.probing = new Map();
  }

  parent(info) {
    return this.g.targets.get(info?.parentId ?? info?.parentFrameId);
  }

  owner(info) {
    let owner = this.parent(info);
    for (let i = 0; i < 16 && owner?.type === 'iframe' && this.g.is.target(owner); i += 1)
      owner = this.parent(owner);
    return owner;
  }

  top(info) {
    let at = info;
    for (let i = 0; i < 16 && at?.type === 'iframe'; i += 1) at = this.parent(at);
    return at;
  }

  framed(page) {
    const { g } = this;
    if (page?.type !== 'page' || isHeld(page.targetId) || g.heldLine(page)) return false;
    if (signsIn(page.url, { cut: g.route === 'link' })) return false;
    const verdict = attempt(() => g.is.targetClass(page));
    return Boolean(verdict?.protected && !verdict.sealed && ROLES.has(verdict.role));
  }

  holds(targetId) {
    const info = this.g.targets.get(targetId);
    return info?.type === 'iframe' && this.framed(this.top(info));
  }

  shows(info, owner) {
    if (!this.framed(owner)) return false;
    return !this.g.is.inheriting(info.url) || this.proofs.get(info.targetId) === info.url;
  }

  async vet(infos) {
    for (const info of infos ?? []) this.g.note(info);
    await Promise.all((infos ?? []).map((info) => this.prove(info)));
  }

  async prove(info) {
    if (info?.type !== 'iframe' || !this.g.is.inheriting(info.url)) return;
    if (!this.framed(this.owner(info))) return;
    const { targetId, url } = info;
    let probe = this.probing.get(targetId);
    if (!probe) {
      probe = this.probe(targetId).finally(() => this.probing.delete(targetId));
      this.probing.set(targetId, probe);
    }
    if ((await probe) === true) this.proofs.set(targetId, url);
    else this.proofs.delete(targetId);
  }

  async probe(targetId) {
    const { g } = this;
    const { promise, resolve } = Promise.withResolvers();
    g.peeking.set(targetId, promise);
    let sessionId;
    try {
      const answer = await g.internal('Target.attachToTarget', { targetId, flatten: true });
      sessionId = answer.result?.sessionId;
      if (sessionId) g.peeks.add(sessionId);
    } finally {
      resolve();
      if (g.peeking.get(targetId) === promise) g.peeking.delete(targetId);
    }
    if (!sessionId) return false;
    const tree = await g.internal('Page.getFrameTree', {}, sessionId);
    void g.internal('Target.detachFromTarget', { sessionId });
    const frame = tree.result?.frameTree?.frame;
    return Boolean(frame) && !g.protectedFrame({ ...frame, parentId: undefined });
  }

  targeted(method, params, session) {
    const targetId = params.targetId ?? session?.targetId;
    return TARGETS.has(method) && this.holds(targetId) ? INSIDE : null;
  }

  refusal(method, params, session) {
    if (!this.holds(session.targetId)) return null;
    if (/^(?:Input|LayerTree)\./.test(method) || TAB.has(method)) return INSIDE;
    const frames = this.g.guardians.get(session.targetId)?.frames;
    return params.frameId !== undefined && !frames?.has(params.frameId) ? INSIDE : null;
  }
}
