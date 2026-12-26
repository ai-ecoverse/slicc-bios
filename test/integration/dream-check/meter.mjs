export const MODEL = 'us.anthropic.claude-sonnet-5-5';
export const LIMITS = {
  long: { calls: 120, bytes: 20_000_000 },
  short: { calls: 50, bytes: 8_000_000 },
};
export const BROKEN = 5;
export const ANSWER = 10_000;
const BEDROCK = 'https://bedrock';

async function bodyOf(cdp, { request, networkId }, sessionId) {
  const { postDataEntries: entries = [], postData, hasPostData } = request;
  if (entries.length && entries.every(({ bytes }) => bytes))
    return Buffer.concat(entries.map(({ bytes }) => Buffer.from(bytes, 'base64')));
  if (typeof postData === 'string') return Buffer.from(postData);
  if (!hasPostData) return Buffer.alloc(0);
  const found = await cdp
    .send('Network.getRequestPostData', { requestId: networkId }, sessionId)
    .catch(() => null);
  return found && Buffer.from(found.postData, found.base64Encoded ? 'base64' : 'utf8');
}

function parsed(body) {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

function shortened(asked) {
  const { maxTokens = ANSWER } = asked.inferenceConfig ?? {};
  asked.inferenceConfig = { ...asked.inferenceConfig, maxTokens: Math.min(maxTokens, ANSWER) };
  return Buffer.from(JSON.stringify(asked)).toString('base64');
}

const CUT = /"stopReason"\s*:\s*"max_tokens"/;
const TOKENS = {
  input: /"inputTokens"\s*:\s*(\d+)/,
  cacheRead: /"cacheReadInputTokens"\s*:\s*(\d+)/,
  cacheWrite: /"cacheWriteInputTokens"\s*:\s*(\d+)/,
  output: /"outputTokens"\s*:\s*(\d+)/,
};
const READING = 10_000;

export const unseen = () => ({
  calls: 0,
  bytes: 0,
  statuses: {},
  cut: 0,
  unread: 0,
  counted: 0,
  tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
});

function count(seen, answer) {
  const [usage] = /"usage"\s*:\s*\{.*$/s.exec(answer) ?? [];
  if (!usage) return;
  seen.counted += 1;
  for (const [kind, pattern] of Object.entries(TOKENS))
    seen.tokens[kind] += Number(pattern.exec(usage)?.[1] ?? 0);
}

const modelOf = (url) => decodeURIComponent(new URL(url).pathname.split('/')[2] ?? '');

export async function meter(cdp, { limits, model = MODEL, hosts = [], forward }) {
  const seen = unseen();
  let broken = 0;
  const sessions = new Map();
  const asked = new Set();
  const reading = new Set();
  let known = 0;
  const stopped = Promise.withResolvers();
  stopped.promise.catch(() => {});
  let why = null;
  const pass = ({ requestId }, more = {}) =>
    cdp.send('Fetch.continueRequest', { requestId, ...more });
  const stop = (reason) => {
    why ??= reason;
    stopped.reject(new Error(why));
  };

  const refusal = (asked, size, readable) => {
    if (why) return why;
    if (asked !== model) return `a request asked for the model ${asked}, not ${model}`;
    if (size === null) return 'the size of a request is unknown';
    if (!readable) return "a request isn't JSON";
    if (seen.calls + 1 > limits.calls) return `the limit of ${limits.calls} model calls`;
    if (seen.bytes + size > limits.bytes) return `the limit of ${limits.bytes} bytes of requests`;
    return null;
  };

  const readEnd = async (requestId, sessionId) => {
    const { body, base64Encoded } = await cdp
      .send('Network.getResponseBody', { requestId }, sessionId)
      .catch(() => ({ body: '' }));
    if (!body) return;
    known += 1;
    const answer = base64Encoded ? Buffer.from(body, 'base64').toString('latin1') : body;
    if (CUT.test(answer)) seen.cut += 1;
    count(seen, answer);
  };

  const read = async () => {
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(resolve, READING);
    });
    await Promise.race([Promise.all(reading), late]);
    clearTimeout(timer);
    seen.unread = seen.calls - known;
  };

  const answered = (event) => {
    const { request, responseStatusCode: status, responseErrorReason } = event.params;
    const answer = status ?? responseErrorReason;
    if (request.method !== 'POST' || answer === 'Aborted') return pass(event.params);
    seen.statuses[answer] = (seen.statuses[answer] ?? 0) + 1;
    if (status >= 400 && status < 500 && status !== 429) stop(`Bedrock answered ${status}`);
    else if (!(status < 400)) broken += 1;
    if (broken >= BROKEN) stop(`${broken} busy or broken answers, the last one ${answer}`);
    return pass(event.params);
  };

  const paused = async (event) => {
    const { params } = event;
    const { request, requestId, networkId, responseStatusCode, responseErrorReason } = params;
    const ours = request.url.startsWith(BEDROCK);
    if (ours && (responseStatusCode || responseErrorReason)) return answered(event);
    if (ours && request.method === 'POST') {
      const body = await bodyOf(cdp, params, sessions.get(networkId));
      const call = body && parsed(body);
      const reason = refusal(modelOf(request.url), body?.length ?? null, call !== null);
      if (reason) {
        stop(reason);
        return cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      }
      asked.add(networkId);
      seen.calls += 1;
      seen.bytes += body.length;
      if (!forward) return pass(params, { postData: shortened(call) });
    }
    return forward ? forward(event) : pass(params);
  };

  cdp.on((event) => {
    const { method, params, sessionId } = event;
    if (method === 'Network.requestWillBeSent' && sessionId)
      sessions.set(params.requestId, sessionId);
    if (method === 'Network.loadingFinished' && asked.delete(params.requestId))
      reading.add(readEnd(params.requestId, sessionId));
    if (method === 'Fetch.requestPaused') void paused(event).catch(() => {});
  });
  const patterns = [BEDROCK, ...hosts].map((host) => ({ urlPattern: `${host}*` }));
  await cdp.send('Fetch.enable', {
    patterns: [...patterns, { urlPattern: `${BEDROCK}*`, requestStage: 'Response' }],
  });
  return { seen, read, stopped: stopped.promise };
}
