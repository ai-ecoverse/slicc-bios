import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardHost, ROW_MS, targets } from './guard-set.mjs';

const wide = 'stockBoundaryBinding';
const source = `this.stockBoundaryMark = location.href; this.${wide}?.(location.href)`;
const read =
  '({ url: location.href, origin: self.origin, binding: typeof this.stockBoundaryBinding, marked: Object.hasOwn(this, "stockBoundaryMark") })';
const attach = (c, targetId) => c.send('Target.attachToTarget', { targetId, flatten: true });
async function notice(c, start, label, check) {
  const found = c.events.slice(start).find(check);
  if (found) return found;
  try {
    return await c.waitEvent(check, 15000);
  } catch (e) {
    throw new Error(
      `${label}: saw ${JSON.stringify(
        c.events
          .slice(start)
          .map((e) => e.method)
          .slice(-20)
      )}: ${e.message}`
    );
  }
}

for (const path of ['devtools', 'extension', 'link'])
  test(`${path}: an independent reader measures startup and binding presence in a protected child and the document left by a protected navigation`, {
    timeout: ROW_MS,
  }, async (t) => {
    const host = await guardHost(t, path);
    const made = await host(path)({});
    const { unguarded: reader, client } = made;
    t.after(made.close);
    const { targetId } = await reader.send('Target.createTarget', {
      url: 'about:blank',
      background: true,
    });
    t.after(() => reader.send('Target.closeTarget', { targetId }).catch(() => {}));
    const { sessionId: raw } = await attach(reader, targetId);
    const ask = (method, params = {}) => reader.send(method, params, raw);
    await ask('Page.enable');
    await ask('Runtime.enable');
    const inner = `${targets.vault}/doc?n=stock-child`;
    const parent = `${targets['ordinary-same-site']}/oopif-nest?mid=${encodeURIComponent(inner)}`;
    const start = reader.events.length;
    await ask('Page.navigate', { url: parent });
    const child = await notice(
      reader,
      start,
      `child commit ${inner}`,
      (e) =>
        e.sessionId === raw && e.method === 'Page.frameNavigated' && e.params.frame.url === inner
    );
    const ctx = await notice(
      reader,
      start,
      'protected child default realm',
      (e) =>
        e.sessionId === raw &&
        e.method === 'Runtime.executionContextCreated' &&
        e.params.context.auxData?.isDefault &&
        e.params.context.auxData.frameId === child.params.frame.id
    );
    const measure = async (uniqueContextId) => {
      const out = await ask('Runtime.evaluate', {
        uniqueContextId,
        expression: read,
        returnByValue: true,
      });
      assert.equal(out.exceptionDetails, undefined);
      return out.result.value;
    };
    const { sessionId } = await attach(client, targetId);
    const send = (method, params = {}) => client.send(method, params, sessionId);
    await send('Runtime.enable');
    const script = await send('Page.addScriptToEvaluateOnNewDocument', { source });
    assert.ok(script.identifier);
    const first = await send('Runtime.addBinding', { name: wide }).then(
      () => true,
      (e) => {
        assert.match(e.message, /slicc: refused:/);
        return false;
      }
    );
    assert.deepEqual(await measure(ctx.params.context.uniqueId), {
      url: inner,
      origin: new URL(inner).origin,
      binding: 'undefined',
      marked: false,
    });
    const ordinary = `${targets.ordinary}/doc?n=stock-next`;
    const going = client.events.length;
    await ask('Page.navigate', { url: ordinary });
    await notice(
      client,
      going,
      `published ordinary realm at ${ordinary}`,
      (e) =>
        e.method === 'Runtime.executionContextCreated' &&
        e.sessionId === sessionId &&
        e.params.context.origin === targets.ordinary &&
        e.params.context.auxData?.isDefault
    );
    if (first) await send('Runtime.removeBinding', { name: wide });
    if (path === 'link')
      await assert.rejects(send('Runtime.addBinding', { name: wide }), /slicc: refused:/);
    else await send('Runtime.addBinding', { name: wide });
    const calledFrom = client.events.length;
    const next = ordinary + '-witness';
    await ask('Page.navigate', { url: next });
    if (path !== 'link')
      await notice(
        client,
        calledFrom,
        `startup binding call from ${next}`,
        (e) =>
          e.sessionId === sessionId &&
          e.method === 'Runtime.bindingCalled' &&
          e.params.name === wide &&
          e.params.payload === next
      );
    const blockedFrom = reader.events.length;
    const denied = await ask('Page.navigate', { url: inner });
    assert.equal(denied.errorText, 'net::ERR_BLOCKED_BY_CLIENT', JSON.stringify(denied));
    const blocked = await notice(
      reader,
      blockedFrom,
      'blocked protected navigation in the same target',
      (e) =>
        e.method === 'Page.frameNavigated' &&
        e.sessionId === raw &&
        e.params.frame.id === targetId &&
        e.params.frame.unreachableUrl === inner
    );
    const errorCtx = await notice(
      reader,
      blockedFrom,
      'default context of the error document',
      (e) =>
        e.sessionId === raw &&
        e.method === 'Runtime.executionContextCreated' &&
        e.params.context.auxData?.isDefault &&
        e.params.context.auxData.frameId === targetId
    );
    const measured = await measure(errorCtx.params.context.uniqueId);
    assert.equal(blocked.params.frame.url, 'chrome-error://chromewebdata/');
    assert.deepEqual(
      [measured.binding, measured.marked],
      ['undefined', false],
      JSON.stringify(measured)
    );
    assert.deepEqual(
      client.events.filter(
        (e) =>
          e.method === 'Runtime.bindingCalled' &&
          e.params.name === wide &&
          e.params.payload === inner
      ),
      []
    );
  });
