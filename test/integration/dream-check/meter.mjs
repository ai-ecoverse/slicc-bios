export const MODEL = 'us.anthropic.claude-sonnet-5-5';
export const LIMITS = {
  long: { calls: 120, bytes: 20_000_000 },
  short: { calls: 50, bytes: 8_000_000 },
};
export const BROKEN = 5;
const BEDROCK = 'https://bedrock';

const total = (sizes) => sizes.reduce((sum, size) => sum + size, 0);

async function sizeOf(cdp, { request, networkId }, sessionId) {
  const { postDataEntries: entries = [], postData, hasPostData } = request;
  if (entries.length && entries.every(({ bytes }) => bytes))
    return total(entries.map(({ bytes }) => Buffer.byteLength(bytes, 'base64')));
  if (typeof postData === 'string') return Buffer.byteLength(postData);
  if (!hasPostData) return 0;
  const found = await cdp
    .send('Network.getRequestPostData', { requestId: networkId }, sessionId)
    .catch(() => null);
  return found && Buffer.byteLength(found.postData, found.base64Encoded ? 'base64' : 'utf8');
}

const modelOf = (url) => decodeURIComponent(new URL(url).pathname.split('/')[2] ?? '');

export async function meter(cdp, { limits, model = MODEL, hosts = [], forward }) {
  const seen = { calls: 0, bytes: 0, statuses: {} };
  let broken = 0;
  const sessions = new Map();
  const stopped = Promise.withResolvers();
  stopped.promise.catch(() => {});
  let why = null;
  const pass = ({ requestId }) => cdp.send('Fetch.continueRequest', { requestId });
  const stop = (reason) => {
    why ??= reason;
    stopped.reject(new Error(why));
  };

  const refusal = (asked, size) => {
    if (why) return why;
    if (asked !== model) return `a request asked for the model ${asked}, not ${model}`;
    if (size === null) return 'the size of a request is unknown';
    if (seen.calls + 1 > limits.calls) return `the limit of ${limits.calls} model calls`;
    if (seen.bytes + size > limits.bytes) return `the limit of ${limits.bytes} bytes of requests`;
    return null;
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
      const size = await sizeOf(cdp, params, sessions.get(networkId));
      const reason = refusal(modelOf(request.url), size);
      if (reason) {
        stop(reason);
        return cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      }
      seen.calls += 1;
      seen.bytes += size;
    }
    return forward ? forward(event) : pass(params);
  };

  cdp.on((event) => {
    const { method, params, sessionId } = event;
    if (method === 'Network.requestWillBeSent' && sessionId)
      sessions.set(params.requestId, sessionId);
    if (method === 'Fetch.requestPaused') void paused(event).catch(() => {});
  });
  const patterns = [BEDROCK, ...hosts].map((host) => ({ urlPattern: `${host}*` }));
  await cdp.send('Fetch.enable', {
    patterns: [...patterns, { urlPattern: `${BEDROCK}*`, requestStage: 'Response' }],
  });
  return { seen, stopped: stopped.promise };
}
