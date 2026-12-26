export function kernelHooks() {
  const root = JSON.stringify({ kind: 'agent', agentId: 'root' });
  const state = { busy: false, mounts: [], programs: new Map() };
  window.kernelState = state;

  const counted = (port) => {
    const { port1: near, port2: far } = new MessageChannel();
    const asked = new Set();
    near.addEventListener('message', ({ data, ports }) => {
      if (data?.op === 'ps') asked.add(data.id);
      if (data?.op === 'kill') state.programs.delete(Math.abs(data.pid));
      port.postMessage(data, [...ports]);
    });
    port.addEventListener('message', ({ data, ports }) => {
      if (!asked.delete(data?.id) || !Array.isArray(data.result))
        return near.postMessage(data, [...ports]);
      const [like] = data.result;
      const more = [...state.programs].map(([pid, uid]) => ({ ...like, pid, uid, state: 'S' }));
      near.postMessage({ ...data, result: [...data.result, ...more] });
    });
    for (const [one, other] of [
      [near, port],
      [port, near],
    ]) {
      one.addEventListener('close', () => other.close());
      one.start();
    }
    return far;
  };

  window.sliccCutoverKernel = (create) => async (options) => {
    const kernel = await create(options);
    const [connect, mounts, supports] = ['connect', 'mounts', 'supports'].map((name) =>
      kernel[name].bind(kernel)
    );
    kernel.connect = async (asked) => {
      const port = await connect(asked);
      return asked?.tag === root && !asked.readonly ? counted(port) : port;
    };
    kernel.mounts = async () => {
      const until = performance.now() + (state.busy ? 5000 : 0);
      while (performance.now() < until);
      return [...(await mounts()), ...state.mounts];
    };
    kernel.supports = (name) =>
      name === 'connect-network-false' && window.onlineGuests ? false : supports(name);
    window.realKernel = kernel;
    return kernel;
  };
  window.sliccCutoverKernel.protocol = 'slicc7-cutover-v0';
}
