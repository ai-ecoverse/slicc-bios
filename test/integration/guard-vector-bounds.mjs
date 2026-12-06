export const rowBudget = (variant) => (variant === 'lagging' ? 120_000 : 60_000);
export const OBSERVER_MS = 10_000;

export function observerReplies(socket, timedOut) {
  let next = 0;
  const pending = new Map();
  socket.addEventListener('close', () => {
    for (const { timer, reject, label } of pending.values()) {
      clearTimeout(timer);
      reject(new Error(label + ': socket closed before reply'));
    }
    pending.clear();
  });
  return {
    receive(message) {
      if (message.id === undefined) return false;
      const call = pending.get(message.id);
      if (call) {
        pending.delete(message.id);
        clearTimeout(call.timer);
        call.resolve(message);
      }
      return true;
    },
    async send(method, params = {}, sessionId) {
      const label = `observer ${method} (${sessionId ?? 'browser'})`;
      if (socket.readyState !== WebSocket.OPEN) throw new Error(label + ': socket is not open');
      const id = ++next;
      const { promise, resolve, reject } = Promise.withResolvers();
      const timer = setTimeout(() => {
        pending.delete(id);
        const why = label + ': no reply in ' + OBSERVER_MS + ' ms';
        timedOut(why);
        reject(new Error(why));
      }, OBSERVER_MS);
      pending.set(id, { resolve, reject, timer, label });
      try {
        socket.send(JSON.stringify({ id, method, params, sessionId }));
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        throw error;
      }
      return promise;
    },
  };
}

export function connectSocket(socket, label, ms = OBSERVER_MS) {
  return new Promise((resolve, reject) => {
    const clear = () => {
      clearTimeout(timer);
      socket.onopen = null;
      socket.onerror = null;
      socket.onclose = null;
    };
    const fail = (why) => {
      clear();
      reject(new Error(`${label}: socket ${why} (state ${socket.readyState}, budget ${ms} ms)`));
    };
    const timer = setTimeout(() => {
      fail('did not open');
      socket.close();
    }, ms);
    socket.onopen = () => {
      clear();
      resolve();
    };
    socket.onerror = () => fail('errored before opening');
    socket.onclose = () => fail('closed before opening');
  });
}
