import { SCRIPTS } from '../../src/seed/guard.js';
import { fakeBrowser, flush, ORDINARY } from './guard-fake.mjs';
import { context } from './guard-mixed-fixture.mjs';

const BIND = 'Runtime.addBinding';
const CALL = 'Runtime.bindingCalled';
const site = new URL(ORDINARY).origin;
const name = 'stockBinding';

export async function rig(t, route, frames) {
  const b = fakeBrowser(t, { route: { kind: route } });
  b.page('page', ORDINARY, { frames });
  const session = await b.attach('page');
  const host = b.guardian('page');
  const doc = (id, frame = 'page', origin = site, opts) => {
    const p = context(id, frame, origin, opts);
    for (const sessionId of [host, session])
      b.emit({ method: 'Runtime.executionContextCreated', params: p, sessionId });
  };
  const call = (id, payload = 'ordinary', n = name) =>
    b.emit({
      method: CALL,
      params: { name: n, executionContextId: id, payload },
      sessionId: session,
    });
  const mark = (m, p) => b.request(m, p, session);
  const evals = [];
  const funcs = new Map();
  const installed = (key) => funcs.get(key) ?? new Set();
  b.replies.set(BIND, ({ name, executionContextId }) => {
    if (route === 'link') return { error: { code: -32000, message: SCRIPTS } };
    const set = installed(`u-${executionContextId}`);
    set.add(name);
    funcs.set(`u-${executionContextId}`, set);
    return {};
  });
  b.replies.set('Runtime.evaluate', ({ uniqueContextId: key, contextId, expression }) => {
    evals.push([key, expression]);
    const prop = expression.match(/"([\w-]+)"/)?.[1];
    const set = installed(key);
    const value = expression.startsWith('!(')
      ? !set.has(prop)
      : expression.startsWith('typeof')
        ? set.has(prop)
        : expression.startsWith('delete')
          ? set.delete(prop)
          : contextId !== undefined;
    return { result: { type: 'boolean', value } };
  });
  doc(1);
  await flush();
  return { b, host, session, doc, call, mark, evals, funcs };
}
