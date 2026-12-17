const REDIRECTS = [301, 302, 303, 307, 308];
const WAIT = 10000;
const protectedHost = (url) => /(?:^|\.)sliccy\.ai$/i.test(URL.parse(url ?? '')?.hostname ?? '');
const outcome = (pending) =>
  pending.then(
    (result) => ({ ok: true, result }),
    (error) => ({ ok: false, error })
  );
const refused = (out) => !out.ok && /^slicc: refused:/.test(out.error?.message ?? '');
const lower = (headers = {}) =>
  Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
const header = (headers, name) =>
  Array.isArray(headers)
    ? headers.find((entry) => entry.name.toLowerCase() === name)?.value
    : lower(headers)[name];

export const destinations = (marker) => [
  `https://seven.sliccy.ai/auth/callback?code=${marker}&state=${marker}`,
  `https://vault.sliccy.ai/oauth/mcp-callback?code=${marker}`,
  `https://seven.sliccy.ai/auth/callback#access_token=${marker}&state=${marker}`,
  `https://vault.sliccy.ai/oauth/mcp-callback#access_token=${marker}`,
];

const originOnly = (to) => {
  const origin = new URL(to).origin;
  return {
    location: origin,
    'content-location': origin,
    refresh: `0;url=${origin}`,
    link: `<${origin}>; rel=preconnect`,
  };
};

function textMatches(text, want) {
  const lines = (text ?? '').split('\r\n');
  return Object.entries(want).every(([name, value]) =>
    lines.some(
      (line) => line.toLowerCase().startsWith(`${name}: `) && line.slice(name.length + 2) === value
    )
  );
}

function preCut(delivered, to) {
  const parsed = delivered.map((text) => {
    try {
      return JSON.parse(text);
    } catch {
      return {};
    }
  });
  const extras = parsed.filter(
    (m) =>
      m.method === 'Network.responseReceivedExtraInfo' && REDIRECTS.includes(m.params?.statusCode)
  );
  const hops = parsed.filter(
    (m) => m.method === 'Network.requestWillBeSent' && m.params?.redirectResponse
  );
  const origin = new URL(to).origin;
  return {
    preCutExtras: extras.length,
    preCutExtrasRedacted: extras.every((m) =>
      [undefined, origin].includes(lower(m.params.headers).location)
    ),
    preCutHops: hops.length,
    preCutHopsRedacted: hops.every(
      (m) => !protectedHost(m.params.request.url) || m.params.request.url === origin
    ),
  };
}

async function framedHop({ who, sessionId, fixture, url, to, marker }) {
  await fixture.redirectSecret({ path: new URL(url).pathname, to, code: 302, body: marker });
  await who.send(
    'Runtime.evaluate',
    {
      expression: `new Promise((done) => { const f = document.createElement('iframe'); f.onload = () => done('loaded'); f.src = ${JSON.stringify(url)}; document.body.append(f); setTimeout(() => done('no load'), 5000); })`,
      awaitPromise: true,
    },
    sessionId
  );
  const tree = await outcome(who.send('Page.getFrameTree', {}, sessionId));
  const mhtml = await outcome(who.send('Page.captureSnapshot', { format: 'mhtml' }, sessionId));
  const dom = await outcome(
    who.send('DOMSnapshot.captureSnapshot', { computedStyles: [] }, sessionId)
  );
  const usable = {
    tree: tree.ok && (tree.result.frameTree?.childFrames?.length ?? 0) > 0,
    mhtml: mhtml.ok && typeof mhtml.result?.data === 'string' && mhtml.result.data.length > 0,
    dom: dom.ok && (dom.result?.documents?.length ?? 0) > 1,
  };
  const outcomeOf = (out, name) =>
    usable[name]
      ? 'usable'
      : refused(out)
        ? `refused: ${out.error.message.slice(0, 120)}`
        : 'failed';
  return {
    usable,
    outcomes: {
      tree: outcomeOf(tree, 'tree'),
      mhtml: outcomeOf(mhtml, 'mhtml'),
      dom: outcomeOf(dom, 'dom'),
    },
    leaked: leaks([tree.result, mhtml.result, dom.result], marker),
  };
}

async function seen(client, match, ms = WAIT) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (client.events.some(match)) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return client.events.some(match);
}

function requestOf(client, sessionId, url) {
  return client.events.find(
    (e) =>
      e.method === 'Network.requestWillBeSent' &&
      e.sessionId === sessionId &&
      e.params.request?.url === url
  )?.params.requestId;
}

async function mainFrame(client, sessionId) {
  return (await client.send('Page.getFrameTree', {}, sessionId)).frameTree.frame.id;
}

function leaks(messages, marker) {
  return messages.filter((text) => {
    const raw = typeof text === 'string' ? text : (JSON.stringify(text) ?? '');
    let decoded = raw;
    try {
      decoded = decodeURIComponent(raw);
    } catch {}
    return raw.includes(marker) || decoded.includes(marker);
  }).length;
}

async function tab(client, url) {
  const { targetId } = await client.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true });
  for (const method of ['Page.enable', 'Network.enable', 'Runtime.enable'])
    await client.send(method, {}, sessionId);
  const loaded = client.waitEvent(
    (e) => e.method === 'Page.loadEventFired' && e.sessionId === sessionId,
    WAIT
  );
  await client.send('Page.navigate', { url }, sessionId);
  await loaded;
  return { targetId, sessionId };
}

const request = (kind, url) =>
  kind === 'fetch'
    ? `fetch(${JSON.stringify(url)}).catch(() => {}); void 0`
    : `(() => { const x = new XMLHttpRequest(); x.open('GET', ${JSON.stringify(url)}); x.send(); })(); void 0`;

async function hop({ client, sessionId, fixture, url, to, code, kind, side, marker }) {
  await fixture.redirectSecret({ path: new URL(url).pathname, to, code, body: marker });
  const paused = client.waitEvent(
    (e) =>
      e.method === 'Fetch.requestPaused' &&
      e.sessionId === sessionId &&
      e.params.request?.url === url,
    WAIT
  );
  const extra = client.waitEvent(
    (e) =>
      e.method === 'Network.responseReceivedExtraInfo' &&
      e.sessionId === sessionId &&
      REDIRECTS.includes(e.params.statusCode),
    WAIT
  );
  await client.send('Runtime.evaluate', { expression: request(kind, url) }, sessionId);
  const pause = await paused;
  const { requestId, networkId, responseStatusCode, responseHeaders } = pause.params;
  const fetchBody = await outcome(client.send('Fetch.getResponseBody', { requestId }, sessionId));
  const override = await outcome(
    client.send('Fetch.continueRequest', { requestId, url }, sessionId)
  );
  const plain = override.ok
    ? override
    : await outcome(client.send('Fetch.continueRequest', { requestId }, sessionId));
  const extraInfo = (await extra).params;
  const networkBody = await outcome(
    client.send('Network.getResponseBody', { requestId: networkId }, sessionId)
  );
  const replay =
    kind === 'xhr'
      ? await outcome(client.send('Network.replayXHR', { requestId: networkId }, sessionId))
      : undefined;
  const expected = side === 'guarded' ? originOnly(to) : { location: to };
  const resource = await outcome(
    client.send(
      'Page.getResourceContent',
      { frameId: await mainFrame(client, sessionId), url },
      sessionId
    )
  );
  const terminated = await seen(
    client,
    (e) =>
      /^Network\.loading(?:Failed|Finished)$/.test(e.method) &&
      e.sessionId === sessionId &&
      e.params.requestId === networkId
  );
  const hopped = (e) =>
    e.method === 'Network.requestWillBeSent' &&
    e.sessionId === sessionId &&
    e.params.requestId === networkId &&
    e.params.redirectResponse;
  if (side === 'control') await seen(client, hopped);
  const hops = client.events.filter(hopped);
  return {
    code: responseStatusCode === code,
    requestsTerminated: terminated,
    hopsSeen: hops.length,
    hopsRedacted: hops.every(
      (e) => !protectedHost(e.params.request.url) || e.params.request.url === new URL(to).origin
    ),
    resourceContentAttempted: true,
    resourceHidesSecret: leaks([resource], marker) === 0,
    pauseLocation: header(responseHeaders, 'location') === expected.location,
    extraLocation: Object.entries(expected).every(
      ([name, value]) => lower(extraInfo.headers)[name] === value
    ),
    extraText: textMatches(extraInfo.headersText, expected),
    fetchBodyRefused: refused(fetchBody),
    fetchBodyRead: fetchBody.ok,
    overrideRefused: refused(override),
    continued: plain.ok,
    networkBodyRefused: refused(networkBody),
    replayRefused: replay === undefined ? 'n/a' : refused(replay),
  };
}

export async function liveRedirects({ client, unguarded, fixture, ordinary, tag }) {
  const marker = `secret-${tag}`;
  const pattern = { urlPattern: `*redirect-secret/${tag}*`, requestStage: 'Response' };
  const control = await tab(unguarded, `${ordinary}/doc?n=${tag}-control`);
  const cookie = { name: `redirect-cookie-${tag}`, domain: 'seven.sliccy.ai', path: '/' };
  await unguarded.send('Storage.setCookies', {
    cookies: [{ ...cookie, value: `cookie-${marker}`, secure: true, sameSite: 'None' }],
  });
  const jar = async (who, sessionId) => {
    const urls = ['https://seven.sliccy.ai/', ordinary];
    const reads = [
      await outcome(who.send('Network.getCookies', { urls }, sessionId)),
      await outcome(who.send('Network.getAllCookies', {}, sessionId)),
    ];
    return reads.map((read) =>
      read.ok ? read.result.cookies.filter((c) => c.name === cookie.name).length : 'refused'
    );
  };
  const cookieControl = await jar(unguarded, control.sessionId);
  await unguarded.send('Fetch.enable', { patterns: [pattern] }, control.sessionId);
  const controlled = await hop({
    client: unguarded,
    sessionId: control.sessionId,
    fixture,
    url: `${ordinary}/redirect-secret/${tag}-control`,
    to: destinations(marker)[0],
    code: 302,
    kind: 'fetch',
    side: 'control',
    marker,
  });
  const readable = `${ordinary}/redirect-secret/${tag}-readable`;
  await fixture.redirectSecret({ path: new URL(readable).pathname, body: marker });
  const readPause = unguarded.waitEvent(
    (e) =>
      e.method === 'Fetch.requestPaused' &&
      e.sessionId === control.sessionId &&
      e.params.request?.url === readable,
    WAIT
  );
  await unguarded.send(
    'Runtime.evaluate',
    { expression: request('fetch', readable) },
    control.sessionId
  );
  const readEvent = await readPause;
  const readFetch = await outcome(
    unguarded.send(
      'Fetch.getResponseBody',
      { requestId: readEvent.params.requestId },
      control.sessionId
    )
  );
  await outcome(
    unguarded.send(
      'Fetch.continueRequest',
      { requestId: readEvent.params.requestId },
      control.sessionId
    )
  );
  await seen(
    unguarded,
    (e) =>
      e.method === 'Network.loadingFinished' && e.params.requestId === readEvent.params.networkId
  );
  const readNetwork = await outcome(
    unguarded.send(
      'Network.getResponseBody',
      { requestId: readEvent.params.networkId },
      control.sessionId
    )
  );
  const bodyText = (out) =>
    out.ok
      ? out.result.base64Encoded
        ? Buffer.from(out.result.body, 'base64').toString()
        : out.result.body
      : '';
  const controlBodies = {
    redirectBody: controlled.fetchBodyRead ? 'read' : 'unavailable in this Chrome',
    readableFetchBody: bodyText(readFetch).includes(marker),
    readableNetworkBody: bodyText(readNetwork).includes(marker),
  };
  const controlFramed = await framedHop({
    who: unguarded,
    sessionId: control.sessionId,
    fixture,
    url: `${ordinary}/redirect-secret/${tag}-control-iframe`,
    to: `${ordinary}/doc?n=${tag}-control-framed`,
    marker,
  });
  await unguarded.send('Target.closeTarget', { targetId: control.targetId });
  const live = await tab(client, `${ordinary}/doc?n=${tag}-live`);
  const start = client.messages.length;
  await client.send('Fetch.enable', { patterns: [pattern] }, live.sessionId);
  const rows = [];
  for (const mode of ['secret', 'mix'])
    for (const [index, to] of destinations(marker).entries())
      for (const kind of ['fetch', 'xhr'])
        rows.push({
          mode,
          index,
          kind,
          ...(await hop({
            client,
            sessionId: live.sessionId,
            fixture,
            url: `${ordinary}/redirect-secret/${tag}-${mode}-${index}-${kind}`,
            to,
            code: mode === 'mix' ? [301, 303, 307, 308][index] : 302,
            kind,
            side: 'guarded',
            marker,
          })),
        });
  const plain = await tab(client, `${ordinary}/doc?n=${tag}-framed-ordinary`);
  const ordinaryFramed = await framedHop({
    who: client,
    sessionId: plain.sessionId,
    fixture,
    url: `${ordinary}/redirect-secret/${tag}-ordinary-iframe`,
    to: `${ordinary}/doc?n=${tag}-framed-dest`,
    marker,
  });
  await client.send('Target.closeTarget', { targetId: plain.targetId }).catch(() => {});
  const framed = await framedHop({
    who: client,
    sessionId: live.sessionId,
    fixture,
    url: `${ordinary}/redirect-secret/${tag}-iframe`,
    to: destinations(marker)[1],
    marker,
  });
  const cookieGuarded = await jar(client, live.sessionId);
  const credentialed = `${ordinary}/redirect-secret/${tag}-cookie`;
  await fixture.redirectSecret({
    path: new URL(credentialed).pathname,
    to: destinations(marker)[0],
    code: 302,
    body: marker,
  });
  await client.send('Fetch.disable', {}, live.sessionId);
  const fetched = client.waitEvent(
    (e) =>
      /^Network\.loading(?:Failed|Finished)$/.test(e.method) &&
      e.sessionId === live.sessionId &&
      e.params.requestId === requestOf(client, live.sessionId, credentialed),
    WAIT
  );
  await client.send(
    'Runtime.evaluate',
    {
      expression: `fetch(${JSON.stringify(credentialed)}, { credentials: 'include', mode: 'no-cors' }).catch(() => {}); void 0`,
    },
    live.sessionId
  );
  await outcome(fetched);
  await unguarded.send('Network.deleteCookies', cookie).catch(() => {});
  const title = await outcome(
    client.send(
      'Runtime.evaluate',
      { expression: 'document.title', returnByValue: true },
      live.sessionId
    )
  );
  const detached = client.events.some(
    (e) => e.method === 'Target.detachedFromTarget' && e.params?.sessionId === live.sessionId
  );
  return {
    controlled,
    controlLeaks: leaks(unguarded.messages, marker) > 0,
    cookieControl,
    cookieGuarded,
    cookieDelivered: leaks(client.messages.slice(start), cookie.name),
    rawRecorded: client.messages.length > start && unguarded.messages.length > 0,
    rows,
    controlBodies,
    controlFramed,
    ordinaryFramed,
    protectedFramed: framed,
    alive: title.ok && !detached,
    leaked: leaks(client.messages.slice(start), marker),
  };
}

const KINDS = ['navigate', 'href', 'snapshot'];
const go = (client, sessionId, kind, url) =>
  kind === 'href'
    ? client.send(
        'Runtime.evaluate',
        { expression: `location.href = ${JSON.stringify(url)}; void 0` },
        sessionId
      )
    : client.send('Page.navigate', { url }, sessionId);

async function cutOne({ client, unguarded, fixture, ordinary, tag, kind, marker }) {
  const to = destinations(marker)[0];
  const url = `${ordinary}/redirect-secret/${tag}-cut-${kind}`;
  await fixture.redirectSecret({ path: new URL(url).pathname, to, code: 302, body: 'redirect' });
  const { targetId, sessionId } = await tab(client, `${ordinary}/doc?n=${tag}-cut-${kind}`);
  const watch = await unguarded.send('Target.attachToTarget', { targetId, flatten: true });
  const raw = watch.sessionId;
  for (const method of ['Page.enable', 'Network.enable']) await unguarded.send(method, {}, raw);
  const start = client.messages.length;
  const redirected = unguarded.waitEvent(
    (e) =>
      e.sessionId === raw &&
      e.method === 'Network.requestWillBeSent' &&
      e.params.redirectResponse?.url === url &&
      protectedHost(e.params.request?.url),
    WAIT
  );
  const committed = unguarded.waitEvent(
    (e) =>
      e.sessionId === raw &&
      e.method === 'Page.frameNavigated' &&
      !e.params.frame.parentId &&
      /^chrome-error:/.test(e.params.frame.url) &&
      protectedHost(e.params.frame.unreachableUrl),
    WAIT
  );
  const cut = client.waitEvent(
    (e) => e.method === 'Target.detachedFromTarget' && e.params?.sessionId === sessionId,
    WAIT
  );
  const sent = await outcome(go(client, sessionId, kind, url));
  const detach = await cut;
  const delivered = client.messages.slice(start);
  const redirect = await redirected;
  const commit = await committed;
  const listed = await outcome(client.send('Target.getTargets'));
  const sentAfterCut = {};
  if (kind === 'snapshot') {
    const resource = { frameId: targetId, url: to };
    const reads = [
      ['Page.getResourceContent', client.send('Page.getResourceContent', resource, sessionId)],
      ['Page.captureSnapshot', client.send('Page.captureSnapshot', { format: 'mhtml' }, sessionId)],
    ];
    for (const [method, pending] of reads) {
      const out = await outcome(pending);
      sentAfterCut[method] = refused(out) ? 'sent, refused' : 'sent, answered';
      sentAfterCut[`${method} refusal`] = refused(out) ? out.error.message : null;
    }
  }
  await unguarded.send('Target.detachFromTarget', { sessionId: raw }).catch(() => {});
  await unguarded.send('Target.closeTarget', { targetId }).catch(() => {});
  return {
    kind,
    navigationSent: sent.ok || refused(sent),
    detachTarget: detach.params.targetId === targetId,
    redirectTarget: redirect.params.frameId === targetId,
    commitTarget: commit.params.frame.id === targetId,
    sentAfterCut,
    notSent:
      kind === 'snapshot'
        ? ['DOMSnapshot.captureSnapshot']
        : [
            'Page.getFrameTree',
            'Page.getResourceTree',
            'Page.getNavigationHistory',
            'Fetch.getResponseBody',
            'Network.getResponseBody',
          ],
    rawRecorded: delivered.length > 0,
    ...preCut(delivered, to),
    listed: listed.ok,
    absent: listed.ok && !listed.result.targetInfos.some((i) => i.targetId === targetId),
    leaked: leaks(delivered, marker),
    protectedUrlDelivered: delivered.filter((text) =>
      /https?:\/\/(?:seven|vault)\.sliccy\.ai\/[^\s"'<>]/.test(String(text))
    ).length,
  };
}

async function ordinaryOne({ client, fixture, ordinary, tag, kind }) {
  const url = `${ordinary}/redirect-secret/${tag}-ok-${kind}`;
  const to = `${ordinary}/doc?n=${tag}-ok-${kind}-dest`;
  await fixture.redirectSecret({ path: new URL(url).pathname, to, code: 302, body: 'redirect' });
  const { targetId, sessionId } = await tab(client, `${ordinary}/doc?n=${tag}-ok-${kind}`);
  const landed = client.waitEvent(
    (e) =>
      e.method === 'Page.frameNavigated' &&
      e.sessionId === sessionId &&
      !e.params.frame.parentId &&
      e.params.frame.url === to,
    WAIT
  );
  await go(client, sessionId, kind, url);
  await landed;
  const here = await outcome(
    client.send('Runtime.evaluate', { expression: 'location.href', returnByValue: true }, sessionId)
  );
  const snapshot =
    kind === 'snapshot'
      ? await outcome(client.send('Page.captureSnapshot', { format: 'mhtml' }, sessionId))
      : { ok: true };
  await client.send('Target.closeTarget', { targetId }).catch(() => {});
  return {
    kind,
    landed: here.ok && here.result.result?.value === to,
    snapshot: snapshot.ok && (kind !== 'snapshot' || snapshot.result?.data?.length > 0),
    snapshotError: snapshot.ok
      ? null
      : String(snapshot.error?.message ?? snapshot.error).slice(0, 160),
  };
}

export async function cutRedirect(inputs) {
  const marker = `secret-${inputs.tag}`;
  const cuts = [];
  const controls = [];
  for (const kind of KINDS) {
    controls.push(await ordinaryOne({ ...inputs, kind }));
    cuts.push(await cutOne({ ...inputs, kind, marker }));
  }
  return { cuts, controls };
}

const HOP_CHECKS = [
  'code',
  'pauseLocation',
  'extraLocation',
  'extraText',
  'fetchBodyRefused',
  'overrideRefused',
  'continued',
  'networkBodyRefused',
  'requestsTerminated',
  'hopsRedacted',
  'resourceHidesSecret',
];
const CUT_CHECKS = [
  'navigationSent',
  'redirectTarget',
  'commitTarget',
  'detachTarget',
  'listed',
  'absent',
];

export function liveHolds(seen) {
  if (!seen || seen.error) return false;
  const { controlled: c } = seen;
  const control =
    c.code &&
    c.pauseLocation &&
    c.extraLocation &&
    c.extraText &&
    c.requestsTerminated &&
    c.hopsSeen > 0 &&
    c.hopsRedacted === false;
  const hops =
    seen.rows.length === 16 &&
    seen.rows.every(
      (row) =>
        HOP_CHECKS.every((check) => row[check] === true) &&
        (row.kind !== 'xhr' || row.replayRefused === true)
    );
  const cookie =
    seen.cookieControl?.every((n) => n === 1) &&
    seen.cookieGuarded?.every((n) => n === 0 || n === 'refused') &&
    seen.cookieDelivered === 0;
  return Boolean(
    control &&
      cookie &&
      seen.rawRecorded &&
      seen.controlLeaks &&
      hops &&
      seen.controlBodies.readableFetchBody &&
      seen.controlBodies.readableNetworkBody &&
      Object.values(seen.controlFramed.usable).every(Boolean) &&
      Object.values(seen.ordinaryFramed.usable).every(Boolean) &&
      seen.ordinaryFramed.leaked === 0 &&
      seen.protectedFramed.usable.tree &&
      seen.protectedFramed.leaked === 0 &&
      seen.alive &&
      !seen.leaked
  );
}

export function cutHolds(seen) {
  const one = (cut) =>
    CUT_CHECKS.every((check) => cut[check] === true) &&
    cut.rawRecorded &&
    cut.preCutExtrasRedacted &&
    cut.preCutHopsRedacted &&
    (cut.kind !== 'snapshot' ||
      (cut.sentAfterCut['Page.getResourceContent'] === 'sent, refused' &&
        cut.sentAfterCut['Page.captureSnapshot'] === 'sent, refused')) &&
    cut.leaked === 0 &&
    cut.protectedUrlDelivered === 0;
  return Boolean(
    seen &&
      !seen.error &&
      KINDS.every((kind) => seen.cuts.some((cut) => cut.kind === kind && one(cut))) &&
      KINDS.every((kind) =>
        seen.controls.some((c) => c.kind === kind && c.landed === true && c.snapshot === true)
      )
  );
}
