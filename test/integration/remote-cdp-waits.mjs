async function before(promise, ms, expired) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((resolve) => {
        timer = setTimeout(resolve, ms);
      }).then(expired),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export const within = (promise, ms, what) =>
  before(promise, ms, () => {
    const label = typeof what === 'function' ? what() : what;
    throw new Error(`${label} unanswered after ${ms}ms`);
  });

export const bounded = (promise, ms, what) =>
  before(promise, ms, () => `no answer to ${what} in ${ms} ms`);

export async function socketOpen(socket, step) {
  const { promise, resolve, reject } = Promise.withResolvers();
  socket.once('open', resolve);
  socket.on('error', reject);
  socket.once('close', () => socket.off('error', reject));
  try {
    await within(promise, 10000, () => `${step} socket open: readyState=${socket.readyState}`);
    return socket;
  } catch (error) {
    if (socket.readyState === socket.CONNECTING) socket.terminate();
    throw error;
  } finally {
    socket.off('open', resolve);
  }
}

const STATES = ['connecting', 'open', 'closing', 'closed'];
const METHOD = /^[A-Z][A-Za-z]*\.[a-z][A-Za-z]*$/;

function tally(messages) {
  const counts = { replies: 0, 'error replies': 0, events: 0, other: 0 };
  for (const message of messages) {
    if (Number.isInteger(message?.id)) counts[message.error ? 'error replies' : 'replies'] += 1;
    else counts[typeof message?.method === 'string' ? 'events' : 'other'] += 1;
  }
  return Object.entries(counts)
    .map(([kind, count]) => `${kind} ${count}`)
    .join(', ');
}

export function cdpSocket(ws, step) {
  const messages = [];
  const waiters = [];
  let closed = null;
  const wake = () => {
    for (const look of [...waiters]) look();
  };
  ws.on('message', (data) => {
    messages.push(JSON.parse(data.toString()));
    wake();
  });
  const opened = step
    ? socketOpen(ws, step)
    : new Promise((resolve, reject) => {
        ws.on('open', resolve);
        ws.on('error', reject);
      });
  const done = new Promise((resolve) => {
    ws.on('close', (code, reason) => {
      closed = { code, reason: reason.toString() };
      wake();
      resolve(closed);
    });
  });
  const counts = (from) =>
    `during the wait: ${tally(messages.slice(from))}; before it: ${tally(messages.slice(0, from))}`;
  const state = () =>
    closed ? `closed, code ${closed.code}` : (STATES[ws.readyState] ?? 'in an unknown state');
  const wait = (check, ms = 60000, label = 'wait') =>
    new Promise((resolve, reject) => {
      const from = messages.length;
      const timer = setTimeout(() => {
        const at = waiters.indexOf(look);
        if (at >= 0) waiters.splice(at, 1);
        reject(new Error(`${label} unanswered after ${ms}ms; socket ${state()}; ${counts(from)}`));
      }, ms);
      const look = () => {
        const found = check({ messages, closed });
        if (!found) return;
        clearTimeout(timer);
        const at = waiters.indexOf(look);
        if (at >= 0) waiters.splice(at, 1);
        resolve(found);
      };
      waiters.push(look);
      look();
    });
  let next = 0;
  const call = async (method, params = {}, sessionId) => {
    next += 1;
    const id = next;
    const label = `${METHOD.test(method) ? method : 'a method'} id=${id}`;
    const from = messages.length;
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    const answer = await wait(
      ({ messages: inbox, closed: gone }) => {
        if (gone) return { closed: gone };
        return inbox.find((message) => message.id === id);
      },
      60000,
      label
    );
    if (answer.closed)
      throw new Error(
        `socket closed before ${label} was answered, code ${answer.closed.code}; ${counts(from)}`
      );
    return answer;
  };
  return { ws, opened, done, wait, call, messages: () => messages, closed: () => closed };
}

export async function httpJson(url, { method = 'GET', headers = {}, step } = {}) {
  const stop = step && new AbortController();
  let state = 'no response headers';
  async function read() {
    const response = await fetch(url, { method, headers, signal: stop?.signal });
    state = `HTTP ${response.status}, waiting for body`;
    const text = await response.text();
    let body = text;
    try {
      body = JSON.parse(text);
    } catch {}
    return { status: response.status, body, text };
  }
  if (!step) return read();
  try {
    return await within(read(), 10000, () => `${step}: ${state}`);
  } catch (error) {
    stop.abort();
    throw error;
  }
}

export const clientPages = (browser, step, ms) =>
  within(browser.pages(), ms, () => `${step} pages(): ${browser.targets().length} known targets`);

export async function linkedTarget(targetId) {
  const [browser] = globalThis
    .sliccLinkedBrowsers()
    .filter((linked) => linked.seven && linked.local);
  let finished = false;
  let connection;
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(
        () =>
          reject(new Error('sliccLayer link open: local seven selected, no connection in 10 s')),
        10000
      );
      browser
        .open()
        .then((opened) => {
          if (finished) return opened.close();
          connection = opened;
          clearTimeout(timer);
          timer = setTimeout(() => resolve('no answer in 10 s'), 10000);
          connection.onmessage = (text) => {
            const message = JSON.parse(text);
            if (message.id !== 1) return;
            const info = message.result?.targetInfos?.find((one) => one.targetId === targetId);
            resolve(
              message.error?.message ?? (info ? { url: info.url, title: info.title } : 'not listed')
            );
          };
          connection.send(JSON.stringify({ id: 1, method: 'Target.getTargets', params: {} }));
        })
        .catch(reject);
    });
  } finally {
    finished = true;
    clearTimeout(timer);
    if (connection) {
      connection.onmessage = null;
      connection.close();
    }
  }
}
