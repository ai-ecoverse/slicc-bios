export function copyPort() {
  const state = { want: 0, seen: [], hit: null, send: null };
  window.copyProbe = state;
  const stage = (who, data) => {
    const { dir, root } = state;
    if (!dir) return 0;
    if (data.op === 'fs') {
      const [path] = data.args ?? [];
      if (who === 'cone:cone' && data.method === 'readdir' && path === root) return 3;
      if (who === 'cone:cone' && data.method === 'readFile' && path === `${root}/note.md`)
        return 11;
      if (
        who === 'root' &&
        data.method === 'writeFile' &&
        path.startsWith(`${dir}/new-`) &&
        path.endsWith('/base/note.md')
      )
        return 5;
      return 0;
    }
    const script = data.op === 'spawn' && data.argv.at(-1);
    if (who !== 'root' || typeof script !== 'string' || !script.includes(dir)) return 0;
    if (script.includes(`mkdir -- '${dir}' '${dir}/new-`)) return 2;
    if (script.includes(`rm -rf -- '${dir}'`)) return 1;
    if (script.includes(`mv -T -- '${dir}/new-`)) return 10;
    if (!script.includes(`${dir}/new-`)) return 0;
    if (script.includes('/rest'))
      return state.want === 12 && script.includes('chmod 700') && script.includes('cp -RP')
        ? 12
        : 7;
    if (script.includes('chmod -R go= --')) return 8;
    if (script.includes('mkdir --')) return 4;
    if (script.includes('chmod u+x --') || script.includes('chmod a-w --'))
      return state.seen.includes(8) ? 9 : 6;
    return 0;
  };
  function wrap(port, who) {
    const { port1: near, port2: far } = new MessageChannel();
    let completing;
    near.onmessage = ({ data, ports }) => {
      const at = stage(who, data);
      if (at && !state.seen.includes(at)) state.seen.push(at);
      if (!at || at !== state.want || state.hit) return port.postMessage(data, ports);
      state.hit = { at, who, op: data.op, method: data.method };
      state.want = 0;
      const send = () => port.postMessage(data, ports);
      state.send = send;
      state.interrupt = () => {
        near.postMessage({ id: data.id, code: 'EIO', error: `interrupted while copying at ${at}` });
        state.replay = () => {
          completing = data.id;
          state.reply = null;
          send();
        };
      };
    };
    port.onmessage = ({ data, ports }) => {
      if (completing !== undefined && data.id === completing) {
        if (data.fd === undefined && data.started === undefined) {
          state.reply = {
            code: data.code ?? null,
            result: data.result ?? null,
            error: data.error ?? null,
          };
          completing = undefined;
        }
        return;
      }
      near.postMessage(data, ports);
    };
    near.addEventListener('close', () => port.close());
    port.addEventListener('close', () => near.close());
    return far;
  }
  window.sliccCutoverKernel = (create) => async (options) => {
    const kernel = await create(options);
    const connect = kernel.connect.bind(kernel);
    kernel.connect = async (asked) => {
      const port = await connect(asked);
      if (!asked?.tag || asked.readonly) return port;
      if (typeof asked.tag !== 'string' || !asked.tag.startsWith('{')) return port;
      const who = JSON.parse(asked.tag).agentId;
      return who === 'root' || who === 'cone:cone' ? wrap(port, who) : port;
    };
    return kernel;
  };
  window.sliccCutoverKernel.protocol = 'slicc7-cutover-v0';
}
