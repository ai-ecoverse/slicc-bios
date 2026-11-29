const encoder = new TextEncoder();

const ESCAPES = /\u001b\[[0-9;?]*[A-Za-z]|\u0000/g;

export function plain(text) {
  return text.replace(ESCAPES, '');
}

const CONTROL = { SIGINT: '\x03', SIGQUIT: '\x1c', SIGTSTP: '\x1a' };

export function consoleHub(worker) {
  const listeners = new Set();
  worker.addEventListener('message', ({ data }) => {
    if (data?.type !== 'console') return;
    for (const listener of listeners) listener(data.data);
  });
  return {
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    write(data) {
      const bytes = typeof data === 'string' ? encoder.encode(data) : new Uint8Array(data);
      if (bytes.byteLength) worker.postMessage({ type: 'input', data: bytes }, [bytes.buffer]);
    },
  };
}

export function terminalKernel(hub) {
  let next = 1;
  return {
    async openTerminal(_argv, { onData } = {}) {
      let end;
      const exited = new Promise((resolve) => {
        end = resolve;
      });
      const stop = hub.listen((bytes) => onData?.(bytes));
      hub.write('\r');
      return {
        pid: next++,
        exited,
        write: (data) => hub.write(data),
        resize: () => {},
        signal: (name) => hub.write(CONTROL[name] ?? CONTROL.SIGINT),
        close: () => {
          stop();
          end(0);
        },
      };
    },
  };
}

export function marked(text, id) {
  const begin = text.indexOf(`KIDO${id}BEGIN`);
  if (begin < 0) return null;
  const start = text.indexOf('\n', begin);
  if (start < 0) return null;
  const end = new RegExp(`KIDO${id}END(\\d+)`).exec(text.slice(start));
  if (!end) return null;
  const body = text.slice(start + 1, start + end.index);
  return { stdout: body.replaceAll('\r\n', '\n'), exitCode: Number(end[1]) };
}

export function prompted(hub, prompt, ms) {
  return new Promise((resolve, reject) => {
    const decoder = new TextDecoder();
    let seen = '';
    const started = performance.now();
    const timer = setTimeout(() => {
      stop();
      reject(
        new Error(`kido: no ${JSON.stringify(prompt)} prompt in ${ms} ms; saw ${seen.slice(-400)}`)
      );
    }, ms);
    const stop = hub.listen((bytes) => {
      seen = (seen + decoder.decode(bytes, { stream: true })).slice(-4096);
      if (!plain(seen).endsWith(prompt)) return;
      clearTimeout(timer);
      stop();
      resolve({ ms: performance.now() - started, log: seen });
    });
  });
}

export function shell(hub, { timeout = 120000 } = {}) {
  let chain = Promise.resolve();
  let seq = 0;
  const once = (command, ms) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const decoder = new TextDecoder();
      let seen = '';
      const started = performance.now();
      const timer = setTimeout(() => {
        stop();
        reject(
          new Error(`kido: ${command} gave no end marker in ${ms} ms; saw ${seen.slice(-400)}`)
        );
      }, ms);
      const stop = hub.listen((bytes) => {
        seen += decoder.decode(bytes, { stream: true });
        const found = marked(seen, id);
        if (!found) return;
        clearTimeout(timer);
        stop();
        resolve({ ...found, ms: performance.now() - started });
      });
      hub.write(`echo KIDO${id}''BEGIN; ${command}; echo KIDO${id}''END$?\r`);
    });
  return (command, { timeout: ms = timeout } = {}) => {
    const run = chain.then(
      () => once(command, ms),
      () => once(command, ms)
    );
    chain = run.catch(() => {});
    return run;
  };
}
