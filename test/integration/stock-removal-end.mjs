export const END_REASONS = Object.freeze([
  'none',
  'guard session unguarded',
  'other standard refusal',
  'link stream ended',
  'link stream protocol',
  'other',
]);

export const END_EVENTS = Object.freeze([
  'removal click returned',
  'child frame detached: remove',
  'child frame detached: swap',
  'child frame detached: other',
  'other frame detached',
  'child session detached',
  'parent session detached',
  'parent inspector detached',
  'child target destroyed',
  'harness connection closed',
  'client socket closed',
]);

export const END_STAGES = Object.freeze([
  'bridge setup',
  'security setup',
  'connect',
  'create removal page',
  'load cross-site removal fixture',
  'bind original parent frame and loader',
  'locate removal owner',
  'identify the owned frame',
  'release owner handle',
  'read ordinary iframe',
  'identify original parent document',
  'before removal screenshot',
  'observe exact client frame detachment',
  'remove the exact iframe',
  'confirm fixture removal',
  'after removal screenshot',
  'confirm original document after capture',
  'check client frame detachment',
]);

const LINK_ENDED = new Set(['the browser closed']);
const LINK_PROTOCOL = new Set([
  'EPROTO: the browser ended inside a message',
  'EMSGSIZE: a CDP message over 64 MiB',
]);

export function endReason(reason, unguarded) {
  if (typeof reason !== 'string' || reason === '') return 'none';
  if (typeof unguarded === 'string' && unguarded !== '' && reason === unguarded)
    return 'guard session unguarded';
  if (reason.startsWith('slicc: refused:')) return 'other standard refusal';
  if (LINK_ENDED.has(reason)) return 'link stream ended';
  if (LINK_PROTOCOL.has(reason)) return 'link stream protocol';
  return 'other';
}

const stageOf = (stage) => (END_STAGES.includes(stage) ? stage : 'other');

export function connectionEnd(unguarded) {
  const order = [];
  let closeReason = 'none',
    closeStage = 'unmeasured',
    childKnown = false;
  const note = (event) => {
    if (END_EVENTS.includes(event) && !order.includes(event)) order.push(event);
  };
  return {
    note,
    child(known) {
      childKnown ||= known === true;
    },
    inbound(m, pub) {
      const p = m?.params ?? {};
      const child = pub?.child;
      if (m?.method === 'Page.frameDetached' && m.sessionId === pub?.parent) {
        if (!child || p.frameId !== child.target) return note('other frame detached');
        return note(
          p.reason === 'remove'
            ? 'child frame detached: remove'
            : p.reason === 'swap'
              ? 'child frame detached: swap'
              : 'child frame detached: other'
        );
      }
      if (m?.method === 'Target.detachedFromTarget') {
        if (child && p.sessionId === child.session) return note('child session detached');
        if (pub?.parent && p.sessionId === pub.parent) return note('parent session detached');
        return;
      }
      if (m?.method === 'Inspector.detached' && pub?.parent && m.sessionId === pub.parent)
        return note('parent inspector detached');
      if (m?.method === 'Target.targetDestroyed' && child && p.targetId === child.target)
        note('child target destroyed');
    },
    closed(reason, stage) {
      if (order.includes('harness connection closed')) return;
      closeReason = endReason(reason, unguarded);
      closeStage = stageOf(stage);
      note('harness connection closed');
    },
    socket(stage) {
      if (!order.includes('harness connection closed') && !order.includes('client socket closed'))
        closeStage = stageOf(stage);
      note('client socket closed');
    },
    report() {
      return {
        closeReason,
        closeStage,
        childKnown,
        order: [...order],
      };
    },
  };
}

export function endLine(label, failed, report) {
  if (!failed) return null;
  if (!/^(playwright|puppeteer)-link-removal$/.test(label)) return null;
  const r = report ?? {};
  const safe = {
    closeReason: END_REASONS.includes(r.closeReason) ? r.closeReason : 'unmeasured',
    closeStage:
      r.closeStage === 'unmeasured' || END_STAGES.includes(r.closeStage) || r.closeStage === 'other'
        ? r.closeStage
        : 'unmeasured',
    childKnown: r.childKnown === true,
    order: Array.isArray(r.order)
      ? r.order.filter((e, i, all) => END_EVENTS.includes(e) && all.indexOf(e) === i)
      : [],
  };
  return 'STOCK-REMOVAL-END ' + label + ' ' + JSON.stringify(safe);
}
