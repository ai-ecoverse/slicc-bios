import assert from 'node:assert/strict';
import { test } from 'node:test';
import cli from '@ai-ecoverse/slicc/package.json' with { type: 'json' };
import puppeteer from 'puppeteer-core';
import { SCRIPTS, UNGUARDED } from '../../src/seed/guard.js';
import { customHostBindingRefusal } from './guard-link-binding-proof.mjs';
import { guardHost, ROW_MS, targets } from './guard-set.mjs';
import { CLI_OVERRIDE } from './linked-node.mjs';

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

for (const [path, custom] of [['devtools'], ['extension'], ['link'], ['link', true]])
  test(`${path}${custom ? ' on a custom host with a same-site child' : ''}: an independent reader measures startup and binding presence in a protected child and the document left by a protected navigation`, {
    timeout: ROW_MS,
  }, async (t) => {
    const host = await guardHost(t, path);
    const made = await host(path)({ own: targets.own, bindingWitness: custom });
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
    const inner = `${custom ? targets.own : targets.vault}/doc?n=stock-child`;
    const middle = custom ? `${targets.log}/oopif-mid?inner=${encodeURIComponent(inner)}` : inner;
    const parent = `${targets.ordinary}/oopif-nest?mid=${encodeURIComponent(middle)}`;
    const observer = await puppeteer.connect({
      browserWSEndpoint: reader.ws,
      protocolTimeout: 15000,
    });
    t.after(() => observer.disconnect());
    await ask('Page.navigate', { url: parent });
    const target = await observer
      .waitForTarget((target) => target.type() === 'page' && target.url() === parent, {
        timeout: 15000,
      })
      .catch((error) => {
        throw new Error(
          `observer waiting for ${parent}: saw ${observer
            .targets()
            .map((t) => t.url())
            .join(', ')}: ${error.message}`
        );
      });
    const observed = await target.page();
    const child = await observed
      .waitForFrame(
        (frame) =>
          frame.parentFrame()?.url() === (custom ? middle : parent) && frame.url() === inner,
        { timeout: 15000 }
      )
      .catch((error) => {
        throw new Error(
          `observer waiting for child ${inner}: saw ${observed
            .frames()
            .map((f) => f.url())
            .join(', ')}: ${error.message}`
        );
      });
    const measure = async (uniqueContextId) => {
      const out = await ask('Runtime.evaluate', {
        uniqueContextId,
        expression: read,
        returnByValue: true,
      });
      assert.equal(out.exceptionDetails, undefined);
      return out.result.value;
    };
    const initial = await attach(client, targetId).catch((error) => {
      assert.equal(custom, undefined, `the custom-host root must be admitted: ${error.message}`);
      assert.equal(path, 'link', error.message);
      assert.deepEqual(error.cdp, { code: -32000, message: UNGUARDED });
      return null;
    });
    let sessionId = initial?.sessionId;
    const send = (method, params = {}) => client.send(method, params, sessionId);
    const bindingCall = (start, payload) =>
      notice(
        client,
        start,
        `binding call from ${payload}`,
        (e) =>
          e.sessionId === sessionId &&
          e.method === 'Runtime.bindingCalled' &&
          e.params.name === wide &&
          e.params.payload === payload
      );
    let refusedBinding;
    const subscribe = async () => {
      await send('Page.enable');
      await send('Runtime.enable');
      const script = await send('Page.addScriptToEvaluateOnNewDocument', { source });
      assert.ok(script.identifier);
      const answer = await send('Runtime.addBinding', { name: wide }).catch(async (error) => {
        if (!custom || error.cdp?.code !== -32000 || error.cdp.message !== SCRIPTS) throw error;
        const proof = await client.bindingProof();
        refusedBinding = customHostBindingRefusal(
          proof,
          { name: wide, sessionId, frameId: targetId, origin: targets.ordinary },
          CLI_OVERRIDE === undefined ? cli.version : undefined
        );
        assert.ok(
          refusedBinding,
          `unexpected custom-host binding refusal: ${error.message}; scoped wire: ${JSON.stringify(proof)}`
        );
      });
      if (refusedBinding) {
        assert.deepEqual(await observed.evaluate(read), {
          url: parent,
          origin: targets.ordinary,
          binding: 'undefined',
          marked: false,
        });
        return;
      }
      assert.deepEqual(answer, {});
      if (custom) {
        const proof = await client.bindingProof();
        assert.equal(proof.length, 1, JSON.stringify(proof));
        const [root] = proof;
        assert.ok(
          root.ack &&
            root.name === wide &&
            root.sessionId === sessionId &&
            root.frameId === targetId &&
            root.origin === targets.ordinary,
          `custom-host root binding: saw ${JSON.stringify(proof)}`
        );
        assert.deepEqual(await observed.evaluate(read), {
          url: parent,
          origin: targets.ordinary,
          binding: 'function',
          marked: false,
        });
        const start = client.events.length;
        await observed.evaluate((name) => globalThis[name](location.origin), wide);
        const call = await bindingCall(start, targets.ordinary);
        assert.equal(call.params.executionContextId, root.executionContextId);
      }
    };
    if (initial) await subscribe();
    assert.deepEqual(await child.evaluate(read), {
      url: inner,
      origin: new URL(inner).origin,
      binding: 'undefined',
      marked: false,
    });
    const ordinary = `${targets.ordinary}/doc?n=stock-next`;
    const going = reader.events.length;
    if (initial) await send('Page.navigate', { url: ordinary });
    else await ask('Page.navigate', { url: ordinary });
    await notice(
      reader,
      going,
      `independently observed ordinary realm at ${ordinary}`,
      (e) =>
        e.method === 'Runtime.executionContextCreated' &&
        e.sessionId === raw &&
        e.params.context.origin === targets.ordinary &&
        e.params.context.auxData?.isDefault
    );
    if (!initial) {
      ({ sessionId } = await attach(client, targetId));
      await send('Page.enable');
      await send('Runtime.enable');
      for (const [method, params] of [
        ['Page.addScriptToEvaluateOnNewDocument', { source }],
        ['Runtime.addBinding', { name: wide }],
      ]) {
        await assert.rejects(
          send(method, params),
          (error) => error.cdp?.code === -32000 && error.cdp.message === SCRIPTS
        );
      }
    }
    const calledFrom = client.events.length;
    const next = ordinary + '-witness';
    await ask('Page.navigate', { url: next });
    if (!initial) {
      const committed = await ask('Page.getFrameTree');
      assert.equal(committed.frameTree.frame.url, next, JSON.stringify(committed.frameTree.frame));
      assert.deepEqual(await observed.evaluate(read), {
        url: next,
        origin: targets.ordinary,
        binding: 'undefined',
        marked: false,
      });
    } else if (refusedBinding) {
      const witness = await observed
        .waitForFunction(
          (url) => globalThis.stockBoundaryMark === url,
          { polling: 50, timeout: 15000 },
          next
        )
        .catch(async (error) => {
          throw new Error(
            `waiting for startup in ${next} after the CLI refused the binding: saw ${JSON.stringify(await observed.evaluate(read))}`,
            { cause: error }
          );
        });
      await witness.dispose();
      assert.deepEqual(await observed.evaluate(read), {
        url: next,
        origin: targets.ordinary,
        binding: 'undefined',
        marked: true,
      });
    } else await bindingCall(calledFrom, next);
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
          (Boolean(refusedBinding) || e.params.payload === inner)
      ),
      []
    );
    if (custom) {
      const final = (await ask('Page.getFrameTree')).frameTree.frame;
      assert.deepEqual(
        [final.id, final.loaderId, final.url, final.unreachableUrl],
        [targetId, blocked.params.frame.loaderId, 'chrome-error://chromewebdata/', inner]
      );
      assert.ok(
        !reader.events
          .slice(blockedFrom)
          .some(
            (e) =>
              e.sessionId === raw &&
              e.method === 'Page.frameNavigated' &&
              e.params.frame.id === targetId &&
              e.params.frame.url === inner
          ),
        'the protected URL must never commit'
      );
    }
    if (refusedBinding) {
      t.diagnostic(
        `GUARD-KNOWN ${refusedBinding}: scoped CLI refusal; protected child clean; same-tab navigation blocked and error document clean`
      );
    }
  });
