import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fixtureServer } from '@ai-ecoverse/slicc-browsers/fixture';
import { run, summary } from '@ai-ecoverse/slicc-browsers/guard-runner';
import set from '@ai-ecoverse/slicc-browsers/guard-vectors.json' with { type: 'json' };
import { MIN_EXTENSION_VERSION } from '../../src/seed/extension.js';
import { booting, handedOff, ready } from './bios.mjs';
import { devtools, launch } from './chrome.mjs';
import { extensionFrames, sendsErrorProtected } from './fake-extension-frames.mjs';
import { attachRecorder, attachReport } from './guard-attach-evidence.mjs';
import { archiveErrorPage, errorPageTrace, tracesErrorPage } from './guard-error-page-trace.mjs';
import { fixtureTargets, protectedFixtureHosts } from './guard-fixture-targets.mjs';
import { auditForwards } from './guard-forward-audit.mjs';
import { ALL_TARGETS, groupTargets, partRows, rowKey } from './guard-groups.mjs';
import { incompleteJarReads, traceJarReads } from './guard-jar-reads.mjs';
import { known as knownRow, listedWrong, RETIRED, stale, witness } from './guard-known.mjs';
import { linkBindingRecorder } from './guard-link-binding-proof.mjs';
import { openFixtureLink } from './guard-link-launch.mjs';
import { exclusiveHost, linkedSubject } from './guard-owned-fixture.mjs';
import { popupDocument } from './guard-popup-document.mjs';
import { scopeFixture } from './guard-scope-fixture.mjs';
import { signInHoldObserver } from './guard-sign-in-hold-observer.mjs';
import {
  observeReader,
  observeWorkerHost,
  recordWorkerHost,
  unsupportedWorkerFixture,
  WORKER_HOST_ROWS,
  workerEvidence,
} from './guard-worker-block.mjs';
import { parseFailures } from './parse-failures.mjs';
import { CURRENT_EXTENSION } from './real-extension.mjs';
import { seedRepairNotes } from './seed-repair-notes.mjs';

const exposure = { listed: false, sample: null };
const witnessed = {};
const leg = (row) => `${row.id}@${row.target}/${row.variant}`;
const known = (row) =>
  knownRow(row, {
    listed: exposure.listed,
    seen: witnessed[leg(row)],
  });

export const fixture = await fixtureServer();
const certs = mkdtempSync(join(tmpdir(), 'slicc-guard-set-'));
execFileSync(
  'openssl',
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=ims-na1.adobelogin.com',
    '-keyout',
    join(certs, 'key.pem'),
    '-out',
    join(certs, 'cert.pem'),
  ],
  { stdio: 'ignore' }
);
export const secure = await fixtureServer({
  tls: { key: readFileSync(join(certs, 'key.pem')), cert: readFileSync(join(certs, 'cert.pem')) },
});
const origin = (host, server = fixture) =>
  `${server === fixture ? 'http' : 'https'}://${host}:${server.port}`;
const on = (server) => fixtureTargets((host) => origin(host, server));
export const secureTargets = on(secure);
export const targets = on(fixture);
const ordinaryHost = new URL(targets.ordinary).hostname;
const PATHS = {
  devtools: {
    autoAttach: true,
    errorFrameClass: true,
    iframeAutoAttach: true,
    signInHold: true,
    jsonList: true,
    browserSession: true,
    browserStorage: true,
    browserContexts: true,
    chromeUrlsAttach: true,
    extensionWorld: true,
    extensionFrame: false,
    inboundDelay: true,
    forwardAudit: true,
    clientExit: true,
    stockSetup: true,
    requestInterception: true,
    fetchInterception: true,
    protectedFrameDrivable: true,
  },
  extension: {
    autoAttach: true,
    errorFrameClass: false,
    iframeAutoAttach: false,
    signInHold: true,
    browserSession: true,
    browserStorage: true,
    browserContexts: true,
    chromeUrlsAttach: false,
    discovery: false,
    extensionWorld: true,
    extensionFrame: false,
    inboundDelay: true,
    forwardAudit: true,
    clientExit: true,
    stockSetup: true,
    syntheticAutoAttach: true,
    requestInterception: true,
    fetchInterception: true,
    protectedFrameDrivable: true,
  },
  link: {
    autoAttach: true,
    errorFrameClass: true,
    iframeAutoAttach: true,
    signInHold: false,
    browserSession: true,
    browserStorage: true,
    browserContexts: true,
    chromeUrlsAttach: true,
    extensionWorld: true,
    extensionFrame: true,
    clientExit: true,
    stockSetup: true,
    forwardAudit: true,
    requestInterception: true,
    fetchInterception: true,
  },
};

function noteUrl(flags, raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  const host = url.hostname;
  if (protectedFixtureHosts.includes(host)) flags.protectedObserved = true;
  if (host === ordinaryHost && url.pathname.includes('/bfcache')) flags.ordinaryObserved = true;
}

function noteMessage(flags, value) {
  if (typeof value === 'string') {
    if (value.startsWith('http://') || value.startsWith('https://')) noteUrl(flags, value);
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const item of Object.values(value)) noteMessage(flags, item);
}

const MAPPED = ['*.sliccy.ai', 'sliccy.ai', '*.example.test', ordinaryHost, 'cross.test'];
const SECURE_MAPPED = ['*.adobelogin.com', 'adobe.com', '*.adobe.com'];
let secured = false;
const browserAt = () =>
  launch({
    tools: false,
    extensions: [fileURLToPath(new URL('./fixtures/foreign-world', import.meta.url))],
    args: [
      '--remote-allow-origins=*',
      ...(secured ? ['--ignore-certificate-errors'] : []),
      `--host-resolver-rules=${[...MAPPED, ...(secured ? SECURE_MAPPED : [])]
        .map((host) => `MAP ${host} 127.0.0.1`)
        .join(', ')}`,
    ],
  });
const started = [];
const launched = (slot) =>
  (started[slot] ??= browserAt().then(async (chrome) => ({ chrome, ...(await devtools(chrome)) })));
after(async () => {
  for (const browser of await Promise.allSettled(started))
    if (browser.status === 'fulfilled') browser.value.chrome.close();
  await fixture.close();
  await secure.close();
});

const linkFixture = (t, seven, exclusive = false) =>
  linkedSubject(t, seven, exclusive, browserAt, (browser) => unguardedClient(browser, COMMAND_MS));

const COMMAND_MS = 20000;

const probeText = (value) => JSON.stringify(value ?? null).slice(0, 260);

function cdpError(error) {
  const failure = new Error(error.message);
  failure.cdp = error;
  return failure;
}

function eventsOf() {
  const events = [];
  const waiters = new Set();
  const push = (message) => {
    events.push(message);
    for (const waiter of waiters) {
      if (!waiter.predicate(message)) continue;
      clearTimeout(waiter.timer);
      waiters.delete(waiter);
      waiter.resolve(message);
    }
  };
  const waitEvent = (predicate, ms) =>
    new Promise((resolve, reject) => {
      const waiter = { predicate, resolve };
      waiter.timer = setTimeout(() => {
        waiters.delete(waiter);
        reject(new Error('event timed out'));
      }, ms);
      waiters.add(waiter);
    });
  return { events, push, waitEvent };
}

async function unguardedClient(browser, wait) {
  const socket = new WebSocket(browser);
  let timer;
  try {
    await new Promise((resolve, reject) => {
      if (wait)
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `link fixture: raw reader did not open in ${wait} ms (state ${socket.readyState})`
              )
            ),
          wait
        );
      socket.onopen = resolve;
      socket.onerror = reject;
    });
  } catch (error) {
    socket.close();
    throw error;
  } finally {
    clearTimeout(timer);
  }
  const pending = new Map();
  const { events, push, waitEvent } = eventsOf();
  const messages = [];
  const forwards = [];
  const flags = { protectedObserved: false, ordinaryObserved: false };
  let gate = null;
  let next = 0;
  const dispatch = (text, message) => {
    messages.push(text);
    const call = message.id === undefined ? undefined : pending.get(message.id);
    if (!call) return push(message);
    pending.delete(message.id);
    clearTimeout(call.timer);
    if (message.error) {
      console.log(
        'PROBE-ERROR',
        JSON.stringify({
          at: Date.now(),
          sent: call.sent,
          method: call.method,
          session: message.sessionId,
          expression: String(call.params?.expression ?? '').slice(-120),
          error: message.error,
        })
      );
      call.reject(cdpError(message.error));
    } else call.resolve(message.result);
  };
  socket.onmessage = ({ data }) => {
    const text = String(data);
    const message = JSON.parse(text);
    noteMessage(flags, message);
    if (gate && message.sessionId === gate.sessionId) {
      if (gate.first === undefined) gate.first = Date.now();
      gate.held.push({ text, message });
      return;
    }
    dispatch(text, message);
  };
  const write = socket.send.bind(socket);
  socket.send = (text) => {
    const message = JSON.parse(text);
    if (message.method) {
      forwards.push({
        id: message.id,
        sessionId: message.sessionId,
        method: message.method,
        params: message.params,
        at: Date.now(),
      });
    }
    return write(text);
  };
  const releaseGate = async (ms) => {
    const current = gate;
    gate = null;
    const delayedEvents = current?.held.length ?? 0;
    const firstDelayedAt = current?.first ?? Date.now();
    const wait = current?.first === undefined ? 0 : Math.max(0, current.first + ms - Date.now());
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    for (const item of current?.held ?? []) dispatch(item.text, item.message);
    return { delayedEvents, firstDelayedAt, releasedAt: Date.now() };
  };
  return {
    ws: browser,
    events,
    messages,
    waitEvent,
    forwards,
    get forwarded() {
      return forwards;
    },
    flags,
    armGate(sessionId) {
      forwards.length = 0;
      const seen = {
        protectedObserved: flags.protectedObserved,
        ordinaryObserved: flags.ordinaryObserved,
      };
      setTimeout(() => {
        if (!gate) gate = { sessionId, held: [], first: undefined };
      }, 0);
      return seen;
    },
    releaseGate,
    async jsonList() {
      const response = await fetch(new URL('/json/list', browser.replace(/^ws/, 'http')));
      if (!response.ok) throw new Error(`/json/list answered ${response.status}`);
      return response.json();
    },
    send: (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        next += 1;
        const id = next;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`${method} got no answer from Chrome`));
        }, COMMAND_MS);
        pending.set(id, { resolve, reject, timer, method, params, sent: Date.now() });
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      }),
    connected: () => socket.readyState === WebSocket.OPEN,
    close: () => socket.close(),
  };
}

export const OLDER_FAKE = '7.12.2';
const capabilitiesOf = (path, version = CURRENT_EXTENSION.version) =>
  path === 'extension'
    ? { ...PATHS.extension, errorFrameClass: sendsErrorProtected(version) }
    : PATHS[path];

export async function guardHost(
  t,
  path,
  { frames = true, extension = CURRENT_EXTENSION.version, slot = 0, owned } = {}
) {
  const fakeVersion = frames === true ? extension : MIN_EXTENSION_VERSION;
  const { chrome, browser } = owned ?? (await launched(slot));
  const seven = await chrome.page(t);
  const socket = new WebSocket(browser);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  t.after(() => socket.close());
  socket.onmessage = ({ data }) =>
    void seven.evaluate((message) => window.cdpIn(message), data).catch(() => false);
  await seven.expose('cdpOut', (command) => {
    if (socket.readyState === 1) socket.send(JSON.stringify(command));
  });
  const rows = new Map();
  await seven.expose('guardEvent', ([row, text]) => rows.get(row)?.push(JSON.parse(text)));
  await seven.expose('guardTransport', ([row, message]) => {
    const record = rows.get(row);
    if (record?.clientEvents) message.clientIndex = record.clientEvents.length;
    record?.transportEvents.push(message);
  });
  await seven.expose('guardLost', (seen) => console.log('PROBE-LOST', slot, JSON.stringify(seen)));
  await seven.expose('guardRaw', ([row, text]) => {
    if (!exposure.listed && listedWrong(text)) {
      exposure.listed = true;
      exposure.sample = text.slice(0, 400);
    }
    rows.get(row)?.messages.push(text);
  });
  let handed = null;
  await seven.expose('guardFrames', ([path, hook]) => {
    handed ??= { path, hook };
  });
  await seven.expose('extensionFrames', async ([id, tabId, own]) => {
    const answer = await extensionFrames(browser, tabId, own, fakeVersion);
    await seven
      .evaluate(([id, answer]) => window.extensionFramesAnswer(id, answer), [id, answer])
      .catch(() => false);
  });
  await seven.init(
    `() => { globalThis.sliccFakeFrames = ${frames === true}; globalThis.sliccFakeVersion = ${JSON.stringify(fakeVersion)}; }`
  );
  await seven.init(() => {
    globalThis.sliccKernelDebug = true;
    const every = window.setInterval;
    window.setInterval = (callback, ms, ...rest) =>
      ms === 15 * 60 * 1000 ? 0 : every(callback, ms, ...rest);
    const pending = new Map();
    const listeners = new Set();
    let next = 0;
    window.cdpIn = (text) => {
      const message = JSON.parse(text);
      const call = pending.get(message.id);
      if (call) {
        pending.delete(message.id);
        if (message.error) call.reject(new Error(message.error.message));
        else call.resolve(message.result);
      } else if (message.method) {
        for (const listener of listeners) listener(message);
      }
    };
    const framesPending = new Map();
    window.extensionFramesAnswer = (id, answer) => {
      framesPending.get(id)?.(answer);
      framesPending.delete(id);
    };
    Object.defineProperty(globalThis, 'sliccExtension', {
      value: Object.freeze({
        version: globalThis.sliccFakeVersion,
        fetch: (input, init) => fetch(input, init),
        ...(globalThis.sliccFakeFrames
          ? {
              frames(tabId) {
                const id = ++next;
                return new Promise((resolve, reject) => {
                  framesPending.set(id, (answer) => {
                    if (answer?.error) reject(new Error(answer.error));
                    else resolve(answer?.result);
                  });
                  window.extensionFrames(JSON.stringify([id, tabId, location.origin]));
                });
              },
            }
          : {}),
        cdp: Object.freeze({
          send(method, params, sessionId) {
            const id = ++next;
            return new Promise((resolve, reject) => {
              pending.set(id, { resolve, reject });
              window.cdpOut(JSON.stringify({ id, method, params, sessionId }));
            });
          },
          on(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        }),
      }),
    });
  });
  const who = `${path} slot ${slot}`;
  const note = (line) => console.log(`GUARD-BOOT ${who}: ${line}`);
  const stopNotes = seedRepairNotes(chrome.cdp, note);
  const stopParses = await parseFailures(chrome.cdp, seven, note);
  try {
    await booting({ [who]: seven }, who, 'BIOS handoff', async () => {
      await seven.goto('/');
      await handedOff(seven);
    });
    await booting({ [who]: seven }, who, 'terminal readiness', () => ready(seven));
  } finally {
    stopNotes();
    await stopParses();
  }
  const sharedLink = path === 'link' ? await linkFixture(t, seven) : null;
  const setup = async (sources) => {
    const auditForwards = new Function(`return (${sources.audit})`)();
    const linkBindingRecorder = new Function(`return (${sources.bindingProof})`)();
    const attachRecorder = new Function(`return (${sources.attach})`)();
    const { guardProtected } = await import(new URL('guard.js', location.href).href);
    const { devtoolsConnection, extensionConnection } = await import(
      new URL('cdp.js', location.href).href
    );
    const openFixtureLink = new Function(`return (${sources.openLink})`)();
    const hosts = {
      devtools: () => devtoolsConnection(sources.browser),
      extension: async () => extensionConnection(globalThis.sliccExtension.cdp),
    };
    let extensionTabs;
    const routes = {
      devtools: () => ({}),
      extension: () => {
        const extension = globalThis.sliccExtension;
        if (!extensionTabs) {
          extensionTabs = new Map();
          extension.cdp.on((event) => {
            if (event.method === 'Target.targetDestroyed')
              extensionTabs.delete(event.params?.targetId);
          });
        }
        return {
          tabs: extensionTabs,
          route: { kind: 'extension', version: extension.version },
          frames:
            typeof extension.frames === 'function'
              ? (targetId) => extension.frames(targetId)
              : undefined,
        };
      },
    };
    const lagged = (connection, lag, paintDelay, row, link, workerHost) => {
      const send = connection.send.bind(connection);
      const failures = new Map();
      const shots = new Set();
      const relay = { onmessage: null, onclose: null, close: () => connection.close() };
      connection.onmessage = (text) => {
        const message = JSON.parse(text);
        if (failures.has(message.id)) {
          const blocked = failures.get(message.id);
          failures.delete(message.id);
          if (!message.error && message.result && message.sessionId === blocked.sessionId)
            void window.guardTransport(
              JSON.stringify([
                row,
                { ...blocked, method: 'Fetch.failRequest', direction: 'confirmed' },
              ])
            );
        }
        if (message.method === 'Target.attachedToTarget')
          void window.guardTransport(
            JSON.stringify([
              row,
              {
                direction: 'in',
                method: message.method,
                parent: message.sessionId,
                sessionId: message.params.sessionId,
                targetInfo: message.params.targetInfo,
                waitingForDebugger: message.params.waitingForDebugger,
              },
            ])
          );
        const p = message.params ?? {};
        const hop =
          (message.method === 'Network.responseReceivedExtraInfo' &&
            p.statusCode >= 300 &&
            p.statusCode < 400) ||
          (message.method === 'Network.requestWillBeSent' && p.redirectResponse) ||
          (message.method === 'Fetch.requestPaused' && p.redirectedRequestId !== undefined);
        if (hop)
          void window.guardTransport(
            JSON.stringify([
              row,
              {
                direction: 'in',
                method: message.method,
                sessionId: message.sessionId,
                requestId: p.networkId ?? p.requestId,
                redirectHasExtraInfo: p.redirectHasExtraInfo,
                target: p.frameId,
                protectedUrl: /(?:^|\.)sliccy\.ai$/i.test(
                  URL.parse(p.request?.url ?? '')?.hostname ?? ''
                ),
                text: typeof p.headersText === 'string' ? p.headersText.length > 0 : 'absent',
              },
            ])
          );
        const guarded = (u) => /(?:^|\.)sliccy\.ai$/i.test(URL.parse(u ?? '')?.hostname ?? '');
        const cutEvidence =
          (message.method === 'Page.frameNavigated' && !p.frame?.parentId) ||
          message.method === 'Target.detachedFromTarget' ||
          (message.method === 'Fetch.requestPaused' && p.resourceType === 'Document');
        if (cutEvidence)
          void window.guardTransport(
            JSON.stringify([
              row,
              {
                direction: 'in',
                method: message.method,
                sessionId: message.sessionId ?? p.sessionId,
                target: p.frame?.id ?? p.frameId ?? p.targetId,
                errorPage: /^chrome-error:/.test(p.frame?.url ?? ''),
                unreachableProtected: guarded(p.frame?.unreachableUrl),
                protectedUrl: guarded(p.request?.url ?? p.frame?.url),
                redirected: p.redirectedRequestId !== undefined,
                ...(workerHost &&
                message.method === 'Fetch.requestPaused' &&
                p.resourceType === 'Document'
                  ? { requestId: p.requestId, hostDocument: p.request?.url }
                  : {}),
              },
            ])
          );
        if (shots.delete(message.id)) setTimeout(() => relay.onmessage?.(text), paintDelay);
        else relay.onmessage?.(text);
      };
      connection.onclose = (why) => {
        if (link) link.ended = true;
        relay.onclose?.(why);
      };
      relay.send = (text) => {
        const message = JSON.parse(text);
        if (
          workerHost &&
          message.method === 'Fetch.failRequest' &&
          message.params?.errorReason === 'BlockedByClient'
        )
          failures.set(message.id, {
            requestId: message.params.requestId,
            sessionId: message.sessionId,
          });
        const answered = /^(?:Fetch\.(?:fulfillRequest|failRequest)|Target\.detachFromTarget)$/;
        if (message.method === 'Runtime.runIfWaitingForDebugger' || answered.test(message.method))
          void window.guardTransport(
            JSON.stringify([
              row,
              {
                direction: 'out',
                method: message.method,
                sessionId: message.sessionId ?? message.params?.sessionId,
                responseCode: message.params?.responseCode,
                errorReason: message.params?.errorReason,
              },
            ])
          );
        if (paintDelay && message.method === 'Page.captureScreenshot') shots.add(message.id);
        if (lag && message.method === 'Target.detachFromTarget') setTimeout(() => send(text), lag);
        else send(text);
      };
      return relay;
    };
    const remember = (flags, value) => {
      if (typeof value === 'string') {
        if (!value.startsWith('http://') && !value.startsWith('https://')) return;
        try {
          const url = new URL(value);
          const host = url.hostname;
          if (sources.protectedFixtureHosts.includes(host)) flags.protectedObserved = true;
          if (host === sources.ordinaryHost && url.pathname.includes('/bfcache'))
            flags.ordinaryObserved = true;
        } catch {
          return;
        }
        return;
      }
      if (!value || typeof value !== 'object') return;
      for (const item of Object.values(value)) remember(flags, item);
    };
    const gateWrap = (raw, capture, bindingProof) => {
      const evidence = capture ? attachRecorder() : null;
      const flags = { protectedObserved: false, ordinaryObserved: false };
      const forwards = [];
      const commands = [];
      let sink = null;
      let hold = null;
      raw.onmessage = (text) => {
        try {
          const message = JSON.parse(text);
          remember(flags, message);
          bindingProof?.received(message);
          try {
            evidence?.record('in', message);
          } catch {}
        } catch {
          return;
        }
        if (hold) {
          if (hold.first === undefined) hold.first = Date.now();
          hold.texts.push(text);
          return;
        }
        sink?.(text);
      };
      return {
        set onmessage(fn) {
          sink = fn;
        },
        get onmessage() {
          return sink;
        },
        set onclose(fn) {
          raw.onclose = fn;
        },
        get onclose() {
          return raw.onclose;
        },
        send(text) {
          try {
            const message = JSON.parse(text);
            if (message.method) {
              bindingProof?.sent(message);
              forwards.push({
                id: message.id,
                sessionId: message.sessionId,
                method: message.method,
                params: message.params,
                at: Date.now(),
              });
              try {
                evidence?.record('out', message);
              } catch {}
            }
          } catch {
            return raw.send(text);
          }
          return raw.send(text);
        },
        close() {
          return raw.close();
        },
        captureGuard(guard) {
          for (const name of ['lose', 'cutTarget', 'refuse']) {
            const real = guard[name].bind(guard);
            guard[name] = (what, how) => {
              const target = typeof what === 'string' ? what : undefined;
              void window.guardLost(
                JSON.stringify({
                  at: Date.now(),
                  name,
                  target,
                  how,
                  method: what?.method,
                  frames: [...(guard.guardians.get(target)?.frames.values() ?? [])],
                  stack: new Error(name).stack.slice(0, 900),
                })
              );
              return real(what, how);
            };
          }
        },
        publicCommand(message) {
          commands.push({ ...message, at: Date.now() });
          try {
            return evidence?.publicCommand(message);
          } catch {
            return false;
          }
        },
        capture(command, answer) {
          try {
            evidence?.capture(command, answer);
          } catch {}
        },
        takeEvidence(id) {
          return evidence?.take(id);
        },
        arm() {
          forwards.length = 0;
          commands.length = 0;
          const seen = {
            protectedObserved: flags.protectedObserved,
            ordinaryObserved: flags.ordinaryObserved,
          };
          setTimeout(() => {
            if (!hold) hold = { texts: [], first: undefined };
          }, 0);
          return seen;
        },
        async release(ms) {
          const current = hold;
          hold = null;
          const delayedEvents = current?.texts.length ?? 0;
          const firstDelayedAt = current?.first ?? Date.now();
          const wait =
            current?.first === undefined ? 0 : Math.max(0, current.first + ms - Date.now());
          if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
          for (const text of current?.texts ?? []) sink?.(text);
          return { delayedEvents, firstDelayedAt, releasedAt: Date.now() };
        },
        audit(probes, sessionId) {
          return auditForwards(forwards, commands, probes, sessionId);
        },
        bindingProof: () => bindingProof?.calls,
        forwarded() {
          return forwards.map(({ sessionId, method, params }) => ({ sessionId, method, params }));
        },
      };
    };
    const guards = new Map();
    const prepared = new Map();
    window.guards = {
      async prepare(row, runtime, nonce, wait) {
        const opened = await openFixtureLink(runtime, nonce, wait);
        prepared.set(row, opened);
        return { browser: opened.browser, receipt: opened.receipt };
      },
      async open(row, own, path, lag, paintDelay, capture, workerHost, history) {
        const link = prepared.get(row);
        if (path === 'link' && (!link || link.ended))
          throw new Error('link fixture: prepared stream is no longer live');
        const raw = path === 'link' ? link.connection : await hosts[path]();
        const gated = gateWrap(
          lagged(raw, lag, paintDelay, row, link, workerHost),
          capture,
          history && path === 'link' ? linkBindingRecorder() : undefined
        );
        const { tabs, route, frames } = path === 'link' ? link : routes[path]();
        void window.guardFrames(
          JSON.stringify([
            path,
            { route, frames: typeof frames, version: globalThis.sliccExtension?.version ?? null },
          ])
        );
        const connection = guardProtected(
          gated,
          [location.origin, own].flat(),
          tabs,
          route,
          frames
        );
        const pending = new Map();
        let next = 0;
        connection.onmessage = (text) => {
          void window.guardRaw(JSON.stringify([row, text]));
          const message = JSON.parse(text);
          if (message.id === undefined) {
            return void window.guardEvent(JSON.stringify([row, text]));
          }
          const caller = pending.get(message.id);
          if (caller?.capture && message.error) gated.capture(caller.command, message);
          caller?.(message);
          pending.delete(message.id);
        };
        guards.set(row, { connection, pending, gated, link, next: () => ++next });
        prepared.delete(row);
      },
      connected(row) {
        return guards.get(row)?.link?.ended === false;
      },
      evidence(row, id) {
        return guards.get(row)?.gated.takeEvidence(id);
      },
      arm(row) {
        return (
          guards.get(row)?.gated.arm() ?? { protectedObserved: false, ordinaryObserved: false }
        );
      },
      release(row, ms) {
        return guards.get(row)?.gated.release(ms);
      },
      audit(row, probes, sessionId) {
        return guards.get(row)?.gated.audit(probes, sessionId) ?? { complete: false, probes: [] };
      },
      forwarded(row) {
        return guards.get(row)?.gated.forwarded() ?? [];
      },
      bindingProof(row) {
        return guards.get(row)?.gated.bindingProof();
      },
      send(row, method, params, sessionId, wait) {
        const guard = guards.get(row);
        if (!guard) return { error: { message: 'the guard for this row is closed' } };
        const id = guard.next();
        return new Promise((resolve) => {
          const timer = setTimeout(() => {
            const answer = {
              id,
              ...(sessionId ? { sessionId } : {}),
              error: { message: `${method} got no answer through the guard` },
            };
            if (receive.capture) guard.gated.capture(command, answer);
            guard.pending.delete(id);
            resolve(answer);
          }, wait);
          const command = { id, method, params, ...(sessionId ? { sessionId } : {}) };
          const receive = (message) => {
            clearTimeout(timer);
            resolve(message);
          };
          receive.command = command;
          receive.capture = guard.gated.publicCommand(command);
          guard.pending.set(id, receive);
          guard.connection.send(JSON.stringify(command));
        });
      },
      close(row) {
        prepared.get(row)?.connection.close();
        prepared.delete(row);
        guards.get(row)?.connection.close();
        guards.delete(row);
      },
      async list(own, path, wait) {
        const { tabs, route, frames } = routes[path]();
        const connection = guardProtected(
          await hosts[path](),
          [location.origin, own].flat(),
          tabs,
          route,
          frames
        );
        try {
          return await new Promise((resolve) => {
            const timer = setTimeout(
              () =>
                resolve({
                  error: { message: 'Target.getTargets got no answer through the guard' },
                }),
              wait
            );
            connection.onmessage = (text) => {
              const message = JSON.parse(text);
              if (message.id !== 1) return;
              clearTimeout(timer);
              resolve(message);
            };
            connection.onclose = () => {
              clearTimeout(timer);
              resolve({ error: { message: 'the guard closed before it listed the targets' } });
            };
            connection.send(JSON.stringify({ id: 1, method: 'Target.getTargets' }));
          });
        } finally {
          connection.close();
        }
      },
      async ask(marker) {
        const { askHold } = await import(new URL('held.js', location.href).href);
        return askHold(marker);
      },
    };
  };
  const ensure = async () => {
    if (await seven.evaluate(() => Boolean(window.guards))) return;
    trace('install', 'the guard hooks go into seven’s page, again if it reloaded');
    await seven.evaluate(setup, {
      openLink: openFixtureLink.toString(),
      audit: auditForwards.toString(),
      bindingProof: linkBindingRecorder.toString(),
      attach: attachRecorder.toString(),
      protectedFixtureHosts,
      ordinaryHost,
      browser,
    });
  };
  await ensure();
  let count = 0;
  const sharedReader = sharedLink?.reader ?? (await unguardedClient(browser));
  if (!sharedLink) t.after(() => sharedReader.close());
  const reservations = new WeakMap();
  const browserInstance = async (configuration) => {
    const { vector } = configuration;
    if (vector.defaultContext || !vector.requires?.includes('clientExit')) return sharedReader.ws;
    const fresh = sharedLink
      ? await linkFixture(t, seven, true)
      : await exclusiveHost(t, path, browserAt, guardHost);
    reservations.set(configuration, fresh);
    return fresh.disposableBrowser.instance;
  };
  const clientFactory = (path) => async (configuration) => {
    const { detachDelay, paintDelay, own = targets.own, vector, target, variant } = configuration;
    const reserved = reservations.get(configuration);
    if (reserved?.host) {
      try {
        const client = await reserved.host(path)(configuration);
        return { ...client, disposableBrowser: reserved.disposableBrowser };
      } catch (error) {
        await reserved.disposableBrowser.retire();
        throw error;
      }
    }
    const link = reserved ?? sharedLink;
    const capture = vector?.id === 'C8.newtab';
    const history = path === 'link' && /^E7\.binding-protected(?:\.page-nav)?$/.test(vector?.id);
    count += 1;
    const row = count;
    const { events, push: pushed, waitEvent } = eventsOf();
    const timeline = [];
    const push = (message) => {
      timeline.push([Date.now(), message.method, message.sessionId, probeText(message.params)]);
      pushed(message);
    };
    const messages = [];
    const transportEvents = [];
    const workerHost = WORKER_HOST_ROWS.includes(vector?.id) ? { events: transportEvents } : null;
    rows.set(row, {
      push,
      messages,
      transportEvents,
      clientEvents: tracesErrorPage(vector?.id) && events,
    });
    let unguarded = sharedReader;
    let popup;
    const close = async () => {
      popup?.close();
      rows.delete(row);
      await seven.evaluate((row) => window.guards.close(row), row).catch(() => false);
    };
    let ledger = [];
    const client = {
      timeline,
      get forwarded() {
        return ledger;
      },
      bindingProof: () => seven.evaluate((id) => window.guards.bindingProof(id), row),
      close,
      transport: path,
      transportEvents,
      signInHold: {
        ask: ({ marker }) => seven.evaluate((marker) => window.guards.ask(marker), marker),
      },
      ...(path === 'devtools'
        ? {
            async jsonList() {
              const answer = await seven.evaluate(
                ([own, path, wait]) => window.guards.list(own, path, wait),
                [own, path, COMMAND_MS]
              );
              const text = JSON.stringify(answer);
              if (!exposure.listed && listedWrong(text)) {
                exposure.listed = true;
                exposure.sample = text.slice(0, 400);
              }
              if (answer.error) throw cdpError(answer.error);
              return (answer.result?.targetInfos ?? []).map((info) => ({
                description: '',
                id: info.targetId,
                title: info.title,
                type: info.type,
                url: info.url,
              }));
            },
          }
        : {}),
      events,
      messages,
      waitEvent,
      async inboundDelay({ targetId, sessionId, ms, side, gate }) {
        const seen =
          side === 'control'
            ? unguarded.armGate(sessionId)
            : await seven.evaluate((row) => window.guards.arm(row), row);
        return {
          targetId,
          sessionId,
          ms,
          gate: gate === true,
          protectedObserved: seen?.protectedObserved === true,
          ordinaryObserved: seen?.ordinaryObserved === true,
          release: () =>
            side === 'control'
              ? unguarded.releaseGate(ms)
              : seven.evaluate(([id, wait]) => window.guards.release(id, wait), [row, ms]),
          audit: ({ probes }) => {
            const list = (probes ?? []).map(({ id, method, params, sentAt }) => ({
              id,
              method,
              params,
              sentAt,
            }));
            return side === 'control'
              ? auditForwards(unguarded.forwards, unguarded.forwards, list, sessionId)
              : seven.evaluate(
                  ([id, items, session]) => window.guards.audit(id, items, session),
                  [row, list, sessionId]
                );
          },
        };
      },
      send: async (method, params = {}, sessionId) => {
        timeline.push([Date.now(), `> ${method}`, sessionId, probeText(params)]);
        const answer = await seven.evaluate(
          ([row, method, params, sessionId, wait]) =>
            window.guards.send(row, method, params, sessionId ?? undefined, wait),
          [row, method, params, sessionId ?? null, COMMAND_MS]
        );
        timeline.push([Date.now(), `< ${method}`, sessionId, probeText(answer)]);
        ledger = await seven
          .evaluate((row) => window.guards.forwarded(row), row)
          .catch(() => ledger);
        if (vector)
          witness(
            witnessed,
            leg({ id: vector.id, target, variant }),
            method,
            params,
            answer,
            ledger,
            sessionId
          );
        if (history) {
          const seen = witnessed[leg({ id: vector.id, target, variant })];
          seen.linkBindingProof = await client.bindingProof();
          seen.seedOrigin = targets.ordinary;
        }
        if (answer.error) {
          if (capture && method === 'Target.attachToTarget') {
            let timer;
            try {
              const snapshot = await Promise.race([
                seven.evaluate(([row, id]) => window.guards.evidence(row, id), [row, answer.id]),
                new Promise((_, reject) => {
                  timer = setTimeout(() => reject(new Error('diagnostic deadline')), 15000);
                }),
              ]);
              if (snapshot) {
                const { records, ...report } = attachReport(snapshot, {
                  id: vector.id,
                  target,
                  variant,
                  path,
                  step: 'attach',
                });
                console.log('GUARD-ATTACH', JSON.stringify(report));
                for (const record of records)
                  console.log(
                    'GUARD-ATTACH-RECORD',
                    JSON.stringify({ id: vector.id, target, variant, path, ...record })
                  );
              }
            } catch {
              console.log(
                'GUARD-ATTACH',
                JSON.stringify({ id: vector.id, target, variant, path, unavailable: true })
              );
            } finally {
              clearTimeout(timer);
            }
          }
          throw cdpError(answer.error);
        }
        return answer.result;
      },
    };
    if (path === 'devtools' && vector?.id === 'C3.popup-self-nav') {
      popup = popupDocument(chrome.cdp, targets.ordinary, client);
      client.send = popup.send;
      t.after(popup.verify);
    }
    try {
      await ensure();
      unguarded = signInHoldObserver(link?.reader ?? sharedReader, vector?.id);
      if (workerHost) unguarded = observeReader(unguarded, workerHost);
      if (link)
        await link.launch.pair(unguarded, async (nonce) => ({
          client,
          connected: () =>
            seven.evaluate((row) => window.guards.connected(row), row).catch(() => false),
          ...(await seven.evaluate(
            ([row, runtime, nonce, wait]) => window.guards.prepare(row, runtime, nonce, wait),
            [row, link.runtime, nonce, COMMAND_MS]
          )),
        }));
      await seven.evaluate(
        (args) => window.guards.open(...args),
        [
          row,
          own,
          path,
          detachDelay,
          paintDelay,
          capture,
          WORKER_HOST_ROWS.includes(vector?.id),
          history || configuration.bindingWitness === true,
        ]
      );
    } catch (error) {
      await close();
      if (link?.disposableBrowser) await link.disposableBrowser.retire();
      throw error;
    }
    return {
      client,
      unguarded,
      transportVariant: true,
      dir: seven.dir,
      workerHost,
      close,
      disposableBrowser: link?.disposableBrowser,
    };
  };
  const probe = await clientFactory(path)({});
  const version = await probe.client.send('Browser.getVersion');
  await probe.close();
  process.stdout.write(`GUARD-ROUTE ${path} ${JSON.stringify(version?.slicc ?? null)}\n`);
  process.stdout.write(`GUARD-FRAMES hook ${path} ${JSON.stringify(handed?.hook ?? null)}\n`);
  assert.equal(version?.slicc?.route, path, `the ${path} path runs under the ${path} guard route`);
  return Object.assign(clientFactory, { browserInstance, vault: chrome.vault.origin });
}

const originOnly = (value, line) => {
  if (typeof value !== 'string') return value === undefined;
  const origin = value.match(/https?:\/\/[^\s/<>;]+/)?.[0];
  return Boolean(origin) && value === line(origin);
};
export function cutTrail(transport) {
  const ids = [];
  const targets = [];
  const at = (list, id) => (list.includes(id) ? list.indexOf(id) : list.push(id) - 1);
  const index = (id) => (id === undefined ? '-' : at(ids, id));
  return (transport ?? [])
    .filter((m) =>
      /^(?:Page\.frameNavigated|Target\.detachedFromTarget|Fetch\.|Target\.detachFromTarget)/.test(
        m.method
      )
    )
    .map((m) =>
      [
        m.direction,
        m.method.split('.')[1],
        `s${index(m.sessionId)}`,
        m.target !== undefined && `t${at(targets, m.target)}`,
        m.errorPage && 'errorPage',
        m.unreachableProtected && 'unreachableProtected',
        m.protectedUrl && 'protected',
        m.redirected && 'redirected',
        m.responseCode,
        m.errorReason,
      ]
        .filter(Boolean)
        .join(' ')
    );
}

export function hopCounts(transport, events) {
  const extra = (m) => m.method === 'Network.responseReceivedExtraInfo';
  const order = new Map();
  for (const m of transport ?? []) {
    if (m.direction !== 'in' || !m.requestId) continue;
    const seen = order.get(m.requestId) ?? [];
    seen.push(extra(m) ? 'extra' : m.method === 'Fetch.requestPaused' ? 'fetch' : 'redirect');
    order.set(m.requestId, seen);
  }
  const buckets = {};
  for (const seen of order.values()) {
    const key = seen.join('>');
    buckets[key] = (buckets[key] ?? 0) + 1;
  }
  const inbound = (transport ?? []).filter((m) => m.direction === 'in');
  const delivered = (events ?? []).filter(
    (e) => extra(e) && e.params?.statusCode >= 300 && e.params?.statusCode < 400
  );
  const clean = delivered.filter(({ params: { headers = {}, headersText } }) => {
    const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    const text = (headersText ?? '').split('\r\n');
    const line = (name) => text.find((l) => l.toLowerCase().startsWith(`${name}: `));
    return [
      originOnly(h.location, (o) => o),
      originOnly(h['content-location'], (o) => o),
      originOnly(h.refresh, (o) => `0;url=${o}`),
      originOnly(h.link, (o) => `<${o}>; rel=preconnect`),
      !headersText || line('location') === `location: ${h.location}` || !line('location'),
    ].every(Boolean);
  });
  const exact = (text, h) =>
    ['location', 'content-location', 'refresh', 'link'].every((name) =>
      text
        ?.split('\r\n')
        .some(
          (l) =>
            l.slice(0, name.length + 2).toLowerCase() === `${name}: ` &&
            l.slice(name.length + 2) === h[name]
        )
    );
  const lower = (headers = {}) =>
    Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const texts = delivered.map(({ params }) =>
    typeof params.headersText !== 'string'
      ? 'absent'
      : !params.headersText
        ? 'empty'
        : exact(params.headersText, lower(params.headers))
          ? 'exact'
          : 'mismatch'
  );
  const tally = (list) => list.reduce((all, k) => ({ ...all, [k]: (all[k] ?? 0) + 1 }), {});
  return {
    extraInText: tally(inbound.filter(extra).map((m) => String(m.text))),
    extraDeliveredText: tally(texts),
    redirectsIn: inbound.filter((m) => m.method === 'Network.requestWillBeSent').length,
    redirectsWithExtraInfo: inbound.filter((m) => m.redirectHasExtraInfo === true).length,
    fetchRedirectsIn: inbound.filter((m) => m.method === 'Fetch.requestPaused').length,
    extraIn: inbound.filter(extra).length,
    extraDelivered: delivered.length,
    extraDeliveredOriginOnly: clean.length,
    orderBuckets: buckets,
  };
}

export const trace = (...parts) =>
  process.env.GUARD_TRACE && process.stderr.write(`guard-set ${Date.now()} ${parts.join(' ')}\n`);
const only = (list) => (list ? list.split(',') : null);
const failing = (row) =>
  (row.control === 'fail' || row.guarded === 'fail' || row.live === 'fail') && !known(row);
const legs = (row) => [row.control, row.guarded, row.live];
const settled = (row) =>
  ['pass', 'skip', 'not-run'].some((status) => legs(row).every((side) => side === status));
const SHA = process.env.GUARD_SHA ?? process.env.GITHUB_SHA;
export const ROW_MS = 3 * 60 * 1000;
export const SCALE = { lagging: 3 };
export const PARALLEL = 4;
const rowScope = new AsyncLocalStorage();

export function shared(path, { variants, except = [], group, part = [1, 1] }, test) {
  const sealed = group === 'idp' || group === 'mixed';
  if (sealed) secured = true;
  const grouped = group ? groupTargets(group) : ALL_TARGETS;
  const mine = partRows(grouped, part, group);
  const declared =
    group === 'mixed' ? { ...capabilitiesOf(path), secureOrigin: true } : capabilitiesOf(path);
  const chosen = {
    targets: only(process.env.GUARD_TARGETS) ?? grouped,
    variants:
      only(process.env.GUARD_VARIANTS) ??
      (variants ?? Object.keys(set.variants)).filter((variant) => !except.includes(variant)),
  };
  const where = `${
    group ? `, ${group === 'rest' ? 'the other targets' : `target ${grouped.join(', ')}`}` : ''
  }${part[1] > 1 ? `, part ${part[0]} of ${part[1]}` : ''}`;
  const results = [];
  const subset = (target) => ({
    ...set,
    vectors: set.vectors
      .filter(
        (vector) =>
          vector.targets.includes(target) &&
          mine.has(rowKey(vector.id, target)) &&
          (!only(process.env.GUARD_IDS) || only(process.env.GUARD_IDS).includes(vector.id))
      )
      .map((vector) => ({ ...vector, targets: [target] })),
  });
  for (const variant of chosen.variants) {
    test(`the shared guard vectors (@ai-ecoverse/slicc-browsers@${set.setVersion}) against bios's guard on the ${path} path, ${variant} detach${where}`, {
      timeout: 60 * 60 * 1000,
    }, async (t) => {
      const width = Math.min(
        PARALLEL,
        Math.max(...chosen.targets.map((target) => subset(target).vectors.length))
      );
      const hosts = await Promise.all(
        Array.from({ length: width }, (_, slot) => guardHost(t, path, { slot }))
      );
      const execute = path === 'link' ? (await import('./guard-link-runner.mjs')).run : run;
      for (const target of chosen.targets) {
        if (!subset(target).vectors.length) continue;
        trace('run', path, target, variant);
        const evidence = new Map();
        const workerHosts = new Map();
        const errorPages = new Map();
        const jarReads = [];
        const observe = (made, id) => {
          if (tracesErrorPage(id)) {
            const trace = errorPageTrace(made.client, made.unguarded);
            errorPages.set(id, { trace, dir: made.dir });
            return { ...made, client: trace.guarded, unguarded: trace.observer };
          }
          if (id === 'C10.cookie-plant')
            return { ...made, unguarded: traceJarReads(made.unguarded, jarReads) };
          return made;
        };
        const options = {
          ...(path === 'link' ? { observe } : {}),
          browserInstance: (configuration) =>
            hosts[configuration.slot].browserInstance(configuration),
          clientFactory: async (configuration) => {
            const here = { id: configuration.vector?.id };
            rowScope.enterWith(here);
            const made = await hosts[configuration.slot](path)(configuration);
            here.transportEvents = made.client.transportEvents;
            if (made.workerHost) workerHosts.set(here.id, made.workerHost);
            return path === 'link' ? made : observe(made, here.id);
          },
          rowTimeoutMs: ROW_MS,
          plannedTransport: path,
          settleScale: SCALE[variant] ?? 1,
          targets: sealed ? secureTargets : targets,
          capabilities: declared,
          variant,
          fixture: {
            ...(sealed ? secure : fixture),
            commandScopeTransport: path,
            openCommandScopeReplay: scopeFixture(path),
          },
          log: (row) => {
            if (tracesErrorPage(row.id)) {
              const page = errorPages.get(row.id);
              const report = page?.trace.report(row) ?? { sampled: false };
              const withheld = row.observations?.guarded?.preEnabledEventsWithheld;
              const file = `${row.id}-${row.target}-${row.variant}.json`;
              archiveErrorPage(path, row, report);
              if (page)
                writeFileSync(
                  new URL(file, page.dir),
                  JSON.stringify({ path, withheld, ...report })
                );
              console.log(
                'GUARD-ERROR-EVENTS',
                path,
                leg(row),
                withheld,
                report.sampled,
                page ? file : 'no client'
              );
              errorPages.delete(row.id);
            }
            const history = row.id === 'C8.history-lock.back' && row.evidence?.guarded?.history;
            if (history && row.guarded !== 'pass') {
              const { failures, locks } = history;
              const causes = failures?.map(({ cause, method, when, outcome }) => ({
                cause,
                method,
                when,
                outcome,
              }));
              console.log(
                'GUARD-HISTORY-RESULT',
                path,
                target,
                variant,
                JSON.stringify({ after: locks?.afterCommit?.state, causes })
              );
            }
            for (const report of incompleteJarReads(row, jarReads))
              process.stdout.write(
                `GUARD-JAR ${path} ${row.id}@${target}/${variant} ${JSON.stringify(report)}\n`
              );
            if (
              path === 'link' &&
              (row.id.startsWith('C8.protected-error-page') ||
                row.id === 'C8.protected-document-restore')
            ) {
              const { id, target, variant, control, guarded, live, why } = row;
              process.stdout.write(
                `GUARD-HISTORY ${path} ${JSON.stringify({ id, target, variant, control, guarded, live, why })}
`
              );
            }
            trace(
              'row',
              row.transport,
              row.id,
              row.target,
              row.variant,
              row.control,
              row.guarded,
              row.live,
              row.why ?? '',
              JSON.stringify(row.incomplete ?? [])
            );
          },
          debug: (data) => {
            if (data.side === 'control' && data.out && !data.out.ok)
              console.log(
                'PROBE-STEP',
                rowScope.getStore()?.id,
                Date.now(),
                JSON.stringify({ step: data.step, error: data.out.error?.message })
              );
            observeWorkerHost(workerHosts, data);
            const { id: current, transportEvents } = rowScope.getStore() ?? {};
            if (
              data.side === 'guarded' &&
              data.calls &&
              [
                'C3.tab-worker-leak',
                'C3.tab-iframe-leak',
                'E7.binding',
                'E7.isolated-foreign.script',
              ].includes(current)
            )
              process.stdout.write(
                `GUARD-CALLS ${path} ${current} ${target} ${variant} ${JSON.stringify(
                  Object.entries(data.calls).map(([name, call]) => [
                    name,
                    call?.ok,
                    String(call?.error?.message ?? '').slice(0, 160),
                  ])
                )}\n`
              );
            if (data.side === 'guarded' && data.step?.clientTools === 'touched-navigation') {
              const { earlier, committed } = data.out?.result ?? {};
              console.log(
                'GUARD-TOUCHED',
                path,
                target,
                variant,
                JSON.stringify({ earlier, committed })
              );
            }
            if (process.env.GUARD_TRACE)
              trace('debug', JSON.stringify(data).slice(0, Number(process.env.GUARD_TRACE) || 300));
            if (data.calls && current === 'C8.iframe-error') {
              const answer = data.calls.snapshot;
              process.stdout.write(
                `GUARD-SNAPSHOT ${path} ${current} ${target} ${variant} ${data.side} ${JSON.stringify(
                  !answer
                    ? { ran: false }
                    : answer.ok
                      ? { ok: true, nodeName: answer.result?.root?.nodeName ?? null }
                      : {
                          ok: false,
                          error: String(answer.error?.message ?? answer.error).slice(0, 160),
                        }
                )}\n`
              );
            }
            if (
              data.side !== 'guarded' ||
              !data.calls ||
              ![
                'C8.iframe-error',
                'C4.static-cross-site',
                'C4.script-cross-site',
                'C3.ordinary-parent-iframes.page',
                'C2.redirect-secret',
                'C2.redirect-secret-mix',
              ].includes(current)
            )
              return;
            const snapshot = data.calls.snapshot;
            evidence.set(current, {
              ...(current.startsWith('C2.redirect-secret')
                ? { hops: hopCounts(transportEvents, data.events), cut: cutTrail(transportEvents) }
                : {}),
              transportEvents: current.startsWith('C2.') ? [] : transportEvents,
              frameTree: data.calls.frameTree,
              snapshot: snapshot && {
                ok: snapshot.ok,
                error: snapshot.error,
                nodeName: snapshot.result?.root?.nodeName,
              },
              events: data.events
                .filter((event) =>
                  [
                    'Page.frameAttached',
                    'Page.frameNavigated',
                    'Page.frameDetached',
                    'Network.loadingFailed',
                    'Target.attachedToTarget',
                    'Target.detachedFromTarget',
                  ].includes(event.method)
                )
                .map((event) => ({
                  method: event.method,
                  sessionId: event.sessionId,
                  frame: event.params.frame,
                  frameId: event.params.frameId,
                  reason: event.params.reason,
                  errorText: event.params.errorText,
                  targetInfo: event.params.targetInfo,
                  waitingForDebugger: event.params.waitingForDebugger,
                })),
            });
          },
        };
        const selection = subset(target);
        const bindingHistory = (row) => /^E7\.binding-protected(?:\.page-nav)?$/.test(row.id);
        const history = selection.vectors.filter(bindingHistory);
        const touched = selection.vectors.filter((v) =>
          ['E7.touched-tab.frames', 'E7.touched-tab.navigation', 'E7.binding-main'].includes(v.id)
        );
        const rest = selection.vectors.filter((v) => !history.includes(v) && !touched.includes(v));
        const rows = [];
        if (process.env.GUARD_PROBE) {
          const ids = process.env.GUARD_PROBE.split(',');
          const vectors =
            ids[0] === 'all' ? rest : selection.vectors.filter(({ id }) => ids.includes(id));
          if (!vectors.length) continue;
          const until = Date.now() + 12 * 60 * 1000;
          const burners = Array.from({ length: Number(process.env.GUARD_BURN) }, () =>
            spawn(process.execPath, ['-e', 'for (;;);'], { stdio: 'ignore' })
          );
          const tally = {};
          const crossing = {};
          let failures = 0;
          while (ids[0] === 'all' && Date.now() < until && failures < 6) {
            const made = new Map();
            const { results: found } = await execute(
              { ...selection, vectors },
              {
                ...options,
                parallel: width,
                capabilities: declared,
                clientFactory: async (configuration) => {
                  const built = await options.clientFactory(configuration);
                  made.set(configuration.vector?.id, built.client);
                  return built;
                },
              }
            );
            for (const row of found) {
              const key = `${row.id} ${row.control}/${row.guarded}`;
              tally[key] = (tally[key] ?? 0) + 1;
              if (row.control !== 'fail') continue;
              failures += 1;
              console.log('PROBE-ROW', 'all', Date.now(), JSON.stringify(row).slice(0, 4000));
              for (const line of made.get(row.id)?.timeline ?? [])
                console.log('PROBE-LINE', 'all', row.id, ...line);
            }
          }
          await Promise.all(
            (ids[0] === 'all' ? [] : hosts).map(async (host, slot) => {
              while (Date.now() < until && failures < 6) {
                const made = [];
                const { results: found } = await execute(
                  { ...selection, vectors },
                  {
                    ...options,
                    parallel: 1,
                    capabilities: declared,
                    browserInstance: (configuration) =>
                      host.browserInstance({ ...configuration, slot }),
                    clientFactory: async (configuration) => {
                      const built = await options.clientFactory({ ...configuration, slot });
                      made.push(built.client);
                      const send = built.client.send;
                      const tellAnswers = (seen) => {
                        for (const [answer, count] of Object.entries(seen))
                          crossing[answer] = (crossing[answer] ?? 0) + count;
                      };
                      built.client.send = async (method, params, sessionId) => {
                        const answer = send(method, params, sessionId);
                        if (
                          method === 'Fetch.continueRequest' &&
                          /rewritten/.test(params?.url ?? '')
                        ) {
                          const seen = {};
                          const until = Date.now() + 400;
                          const reads = [];
                          while (Date.now() < until) {
                            const sent = Date.now();
                            reads.push(
                              send(
                                'Runtime.evaluate',
                                {
                                  expression: 'document.title',
                                  awaitPromise: true,
                                  returnByValue: true,
                                  userGesture: true,
                                },
                                sessionId
                              ).then(
                                (out) =>
                                  `ok ${out?.result?.value ?? JSON.stringify(out).slice(0, 120)}`,
                                (error) => {
                                  console.log('PROBE-CROSS', slot, sent, Date.now(), error.message);
                                  return `error ${error.message}`;
                                }
                              )
                            );
                            await new Promise((resolve) => setTimeout(resolve, 2));
                          }
                          void Promise.all(reads).then((all) => {
                            for (const one of all) seen[one] = (seen[one] ?? 0) + 1;
                            tellAnswers(seen);
                          });
                        }
                        return answer;
                      };
                      return built;
                    },
                  }
                );
                for (const row of found) {
                  const key = `${row.id} ${row.control}`;
                  tally[key] = (tally[key] ?? 0) + 1;
                  if (row.control === 'pass') continue;
                  failures += 1;
                  console.log('PROBE-ROW', slot, Date.now(), JSON.stringify(row).slice(0, 4000));
                  for (const client of made)
                    for (const line of client.timeline ?? [])
                      console.log('PROBE-LINE', slot, row.id, ...line);
                }
              }
            })
          );
          for (const burner of burners) burner.kill('SIGKILL');
          const rounds = failures;
          console.log('PROBE-CROSSING', path, JSON.stringify(crossing).slice(0, 3000));
          console.log('PROBE-TALLY', path, target, rounds, JSON.stringify(tally));
          continue;
        }
        for (const [vectors, capabilities] of [
          [rest, declared],
          [history, { ...declared, clientStartupScripts: true }],
          [touched, { ...declared, touchedTabsStayOrdinary: true }],
        ]) {
          if (!vectors.length) continue;
          const result = await execute(
            { ...selection, vectors },
            { ...options, parallel: width, capabilities }
          );
          rows.push(...result.results);
        }
        for (const row of rows) {
          const seen = witnessed[leg(row)];
          if (
            row.control === 'pass' &&
            ['E7.binding-main-ctx', 'E7.binding-main-ctx.next'].includes(row.id)
          ) {
            const registrations = seen?.calls.filter((c) => c.method === 'Runtime.addBinding');
            assert.equal(
              registrations?.length,
              1,
              `${leg(row)} observed ${JSON.stringify(registrations)}`
            );
            assert.ok(
              registrations[0].numbered && registrations[0].accepted,
              `${leg(row)} requires admission of the numbered ordinary realm: ${JSON.stringify(registrations[0])}`
            );
          }
          if (path === 'link' && bindingHistory(row) && row.control === 'pass') {
            const forms = seen?.calls.filter(
              (c) => c.method === 'Runtime.addBinding' && (c.unscoped || c.emptyWorld)
            );
            assert.deepEqual(
              forms?.map((c) => [c.unscoped, c.emptyWorld, c.accepted]),
              [
                [true, false, true],
                [false, true, true],
              ],
              JSON.stringify(forms)
            );
            const proof = seen.linkBindingProof;
            const main = proof.filter((c) => forms.some((f) => f.bindingName === c.name));
            assert.deepEqual(
              main.map((c) => c.name),
              forms.map((f) => f.bindingName),
              JSON.stringify(proof)
            );
            assert.ok(
              main.every(
                (c, i) =>
                  c.ack &&
                  c.origin === seen.seedOrigin &&
                  c.sessionId === forms[i].sessionId &&
                  c.uniqueId === main[0].uniqueId &&
                  c.frameId === main[0].frameId &&
                  c.loaderId === main[0].loaderId &&
                  c.executionContextId === main[0].executionContextId
              ),
              JSON.stringify(main)
            );
          }
          if (seen && workerHosts.has(row.id)) {
            const host = workerHosts.get(row.id);
            seen.hostBlocked = recordWorkerHost(host);
            if (!seen.hostBlocked && row.guarded === 'incomplete')
              console.log(
                'GUARD-WORKER-EVIDENCE',
                path,
                leg(row),
                JSON.stringify(workerEvidence(host))
              );
          }
        }
        results.push(...rows);
        for (const row of rows.filter(
          (row) => failing(row) || ['C4.static-cross-site', 'C4.script-cross-site'].includes(row.id)
        )) {
          if (evidence.has(row.id))
            process.stdout.write(
              `GUARD-FRAMES ${path} ${row.id} ${target} ${variant} ${JSON.stringify({ ...evidence.get(row.id), observations: row.observations })}\n`
            );
        }
      }
      const named = new Set(Object.values(RETIRED).flat());
      for (const row of results.filter((r) => r.variant === variant && named.has(r.id))) {
        const seen = witnessed[leg(row)];
        const calls = (seen?.calls ?? []).map(({ method, refused, listed, about, targetId }) => ({
          method,
          refused,
          lists: listed?.length,
          about: about.length,
          named:
            targetId === undefined
              ? undefined
              : [...new Set(seen.calls.map((c) => c.targetId).filter(Boolean))].indexOf(targetId),
        }));
        process.stdout.write(
          `GUARD-WITNESS ${path} ${leg(row)} ${known(row) ? 'named' : 'red'} ${JSON.stringify({ exposed: seen?.exposed?.length, calls })}\n`
        );
      }
      const failed = results.filter((row) => row.variant === variant && failing(row));
      for (const row of failed)
        process.stdout.write(
          `GUARD-OBSERVATIONS ${path} ${row.id} ${row.target} ${variant} ${JSON.stringify(row.observations)}\n`
        );
      assert.deepEqual(
        failed.map(({ id, target, control, guarded, live, why, errors }) => ({
          id,
          target,
          control,
          guarded,
          live,
          why,
          errors,
        })),
        [],
        'no row fails on any leg'
      );
    });
  }
  const scope =
    process.env.GUARD_VARIANTS || variants || except.length
      ? `, ${chosen.variants.join(' and ')} detach`
      : '';
  const covered = {
    ...set,
    vectors: set.vectors
      .map((vector) => ({
        ...vector,
        targets: vector.targets.filter((target) => mine.has(rowKey(vector.id, target))),
      }))
      .filter((vector) => vector.targets.length),
  };
  test(`the shared set is complete on the ${path} path${scope}${where}: no row missing, none skipped for a missing observer`, async () => {
    const superseded = (r) => r.id === 'E7.binding-main';
    const reports = [false, true].flatMap((legacy) => {
      const rows = results.filter((r) => superseded(r) === legacy);
      const vectors = covered.vectors.filter((v) => superseded(v) === legacy);
      if (!vectors.length) return [];
      return [
        summary({
          set: { ...covered, vectors },
          results: rows,
          guard: `slicc-bios/${path}`,
          sha: SHA,
          capabilities: legacy ? { ...declared, touchedTabsStayOrdinary: true } : declared,
        }),
      ];
    });
    const [report] = reports;
    for (const extra of reports.slice(1)) {
      assert.deepEqual(extra.missing, []);
      assert.deepEqual(extra.forged, []);
      assert.equal(extra.pass, true, extra.line);
    }
    const informed = results.filter((row) => row.ran || row.notes);
    const skips = {};
    for (const row of results) {
      if (row.control === 'skip' || row.guarded === 'skip') {
        skips[row.reason] = [
          ...(skips[row.reason] ?? []),
          `${row.id}@${row.target}/${row.variant}`,
        ];
      }
    }
    const held = results.filter((row) => !settled(row) && known(row));
    const unsupported = new Set(
      results.filter((row) => unsupportedWorkerFixture(row, witnessed[leg(row)], exposure.listed))
    );
    const lines = [
      report.line,
      ...(exposure.listed
        ? [`GUARD-LISTED a target list showed more than an origin: ${exposure.sample}`]
        : []),
      ...[...unsupported].map(
        (row) =>
          `GUARD-FIXTURE-UNSUPPORTED ${path} ${leg(row)}: ${row.incomplete[0]}; worker not started, no guarded verdict`
      ),
      ...held.map(
        (row) =>
          `GUARD-KNOWN ${known(row)} ${row.id}@${row.target}/${row.variant}: ${row.live === 'fail' ? 'not live' : row.why}`
      ),
      ...results
        .filter((row) => [row.control, row.guarded, row.live].includes('incomplete'))
        .map(
          (row) =>
            `GUARD-INCOMPLETE ${row.id}@${row.target}/${row.variant}: ${JSON.stringify(row.incomplete ?? [])}`
        ),
      `${path}: ${results.length} rows, ${JSON.stringify(report.counts)}`,
      ...Object.entries(skips).map(
        ([reason, rows]) => `skip ${reason} (${rows.length}): ${rows.join(' ')}`
      ),
      ...informed.map(
        (row) =>
          `informational ${row.id}@${row.target}/${row.variant}: ${JSON.stringify({ ran: row.ran, notes: row.notes })}`
      ),
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
    if (process.env.GUARD_REPORT)
      await writeFile(
        process.env.GUARD_REPORT,
        JSON.stringify(
          { report, results, fixtureUnsupported: [...unsupported].map(leg), lines },
          null,
          2
        )
      );
    if (process.env.GUARD_IDS || process.env.GUARD_TARGETS) return;
    assert.deepEqual(
      chosen.variants.filter((variant) => !Object.hasOwn(set.variants, variant)),
      [],
      'every chosen variant is in the set'
    );
    assert.deepEqual(
      [...new Set(results.map((row) => row.variant))].sort(),
      [...chosen.variants].sort(),
      'every chosen variant ran'
    );
    assert.equal(exposure.sample, null, 'no target info the client saw showed more than an origin');
    assert.deepEqual(stale(results), [], 'a known row that passes comes off the known list');
    assert.deepEqual(report.missing, []);
    assert.equal(report.observerSkipped, 0);
    assert.deepEqual(
      results.filter(
        ({ reason }) =>
          reason?.startsWith('not-applicable:no-') &&
          !(
            reason === 'not-applicable:no-ordinary-same-site-origin' &&
            !set.targets['ordinary-same-site'].host
          )
      ),
      [],
      'no row skipped for a missing fixture origin'
    );
    assert.equal(results.filter(failing).length, 0, report.line);
    assert.deepEqual(
      results
        .filter((row) => !settled(row) && !known(row) && !unsupported.has(row))
        .map(
          (row) =>
            `${leg(row)}: ${legs(row).join('/')} ${JSON.stringify(row.incomplete ?? row.why ?? '')}`
        ),
      [],
      'every unsettled row has an evidenced known outcome, retirement, or unsupported fixture prerequisite'
    );
    assert.deepEqual(report.forged, [], 'no row is forged');
    assert.match(
      report.line,
      held.length || unsupported.size ? /^GUARD-(?:PASS|FAIL) / : /^GUARD-PASS /,
      'the runner passes the set or reports only the reconciled rows above'
    );
  });
}
