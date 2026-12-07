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
