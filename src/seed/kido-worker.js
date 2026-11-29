const BATCH = 250000;
const IDLE = 1;
const COMPRESSION = { raw: 0, lz4: 1, deflate: 2 };
const CONNECT = 1;
const DATA = 2;
const CONTINUE = 3;
const CLOSE = 4;
const CREDITS = 32;
const SLICE = 8192;
const VOLUNTARY = 2;
const BLOCKED = 0x48;
const HEAD_LIMIT = 65536;
const DROPPED = new Set([
  'connection',
  'content-encoding',
  'content-length',
  'keep-alive',
  'transfer-encoding',
]);

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const loop = new MessageChannel();
const sleeper = globalThis.crossOriginIsolated ? new Int32Array(new SharedArrayBuffer(4)) : null;

let wasm = null;
let statsAt = 0;
let chunkBase = null;
let template = 'chunks/{idx}.bin';
let running = false;
let queued = false;
let idleTimer = null;
let statsTimer = null;
let hosts = null;
let relay = false;
let insns = 0;
let busy = 0;
const streams = new Map();

loop.port1.onmessage = () => {
  queued = false;
  pump();
};

function memory() {
  return new Uint8Array(wasm.memory.buffer);
}

function lastError() {
  const at = wasm.vm_last_error_ptr() >>> 0;
  const size = wasm.vm_last_error_len() >>> 0;
  return at && size ? decoder.decode(memory().slice(at, at + size)) : 'unknown wasm error';
}

function held(list, use) {
  const placed = list.map((bytes) => {
    const at = wasm.wasm_alloc(Math.max(1, bytes.byteLength)) >>> 0;
    if (!at) throw new Error(`kido: wasm_alloc failed for ${bytes.byteLength} bytes`);
    memory().set(bytes, at);
    return [at, bytes.byteLength];
  });
  try {
    return use(...placed);
  } finally {
    for (const [at, size] of placed) wasm.wasm_dealloc(at, Math.max(1, size));
  }
}

function copied(at, size) {
  return memory().slice(at >>> 0, (at >>> 0) + size);
}

function chunk(index, at, room) {
  try {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', new URL(template.replace('{idx}', String(index >>> 0)), chunkBase).href, false);
    xhr.responseType = 'arraybuffer';
    xhr.send();
    if (xhr.status !== 200 || !xhr.response) return -1;
    const data = new Uint8Array(xhr.response);
    if (data.byteLength > room >>> 0) return -2;
    memory().set(data, at >>> 0);
    return data.byteLength;
  } catch {
    return -1;
  }
}

function stats() {
  wasm.vm_stats(statsAt);
  const view = new BigUint64Array(wasm.memory.buffer, statsAt, 8);
  return {
    pc: Number(view[0]),
    insns: Number(view[1]),
    exitReason: Number(view[2]),
    halted: view[3] !== 0n,
    fetchedChunks: Number(view[4]),
    fetchedBytes: Number(view[5]),
    dirtyBlocks: Number(view[6]),
    ramMib: Math.round(Number(view[7]) / 1048576),
  };
}

function drainConsole() {
  const size = wasm.vm_drain_console() >>> 0;
  if (!size) return;
  const data = copied(wasm.vm_console_ptr(), size);
  self.postMessage({ type: 'console', data }, [data.buffer]);
}

function frame(type, id, payload = new Uint8Array()) {
  const bytes = new Uint8Array(5 + payload.byteLength);
  bytes[0] = type;
  new DataView(bytes.buffer).setUint32(1, id >>> 0, true);
  bytes.set(payload, 5);
  return bytes;
}

function credit(id, count = CREDITS) {
  const payload = new Uint8Array(4);
  new DataView(payload.buffer).setUint32(0, count, true);
  return frame(CONTINUE, id, payload);
}

function push(bytes) {
  held([bytes], ([at, size]) => wasm.vm_net_push_wisp(at, size));
  wasm.vm_net_poll(performance.now());
}

function concat(parts) {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  return bytes;
}

function headEnd(bytes) {
  for (let at = 3; at < bytes.byteLength; at++)
    if (bytes[at - 3] === 13 && bytes[at - 2] === 10 && bytes[at - 1] === 13 && bytes[at] === 10)
      return at - 3;
  return -1;
}

function reply(status, reason, body, headers = []) {
  const lines = [`HTTP/1.1 ${status} ${reason}`, ...headers];
  lines.push(`content-length: ${body.byteLength}`, 'connection: close', '', '');
  return concat([encoder.encode(lines.join('\r\n')), body]);
}

async function answer(stream, method, target, headers, body) {
  let bytes;
  try {
    const path = /^https?:/.test(target)
      ? new URL(target).pathname + new URL(target).search
      : target;
    const url = new URL(path, `https://${stream.host}`);
    if (url.host !== stream.host) throw new Error(`${target} leaves ${stream.host}`);
    const response = await fetch(url, {
      method,
      headers: headers.filter(([name]) => !['host', 'connection', 'content-length'].includes(name)),
      ...(['GET', 'HEAD'].includes(method) ? {} : { body }),
    });
    const payload =
      method === 'HEAD' ? new Uint8Array() : new Uint8Array(await response.arrayBuffer());
    const kept = [...response.headers].filter(([name]) => !DROPPED.has(name));
    bytes = reply(
      response.status,
      response.statusText || (response.ok ? 'OK' : 'Error'),
      payload,
      kept.map(([name, value]) => `${name}: ${value}`)
    );
  } catch (error) {
    bytes = reply(502, 'Bad Gateway', encoder.encode(`kido: ${error?.message ?? error}\n`));
  }
  stream.out.push(bytes);
  stream.done = true;
  wake();
}

function received(stream, payload) {
  if (stream.started) return;
  stream.request.push(payload.slice());
  push(credit(stream.id));
  const bytes = concat(stream.request);
  const end = headEnd(bytes);
  if (end < 0) {
    if (bytes.byteLength > HEAD_LIMIT) {
      stream.started = true;
      stream.out.push(reply(431, 'Request Header Fields Too Large', new Uint8Array()));
      stream.done = true;
    }
    return;
  }
  const [line, ...rest] = decoder.decode(bytes.subarray(0, end)).split('\r\n');
  const [method, target] = line.split(' ');
  const headers = rest
    .map((text) => text.match(/^([^:]+):\s*(.*)$/))
    .filter(Boolean)
    .map(([, name, value]) => [name.toLowerCase(), value]);
  const length = Number(headers.find(([name]) => name === 'content-length')?.[1] ?? 0);
  if (bytes.byteLength - end - 4 < length) return;
  stream.started = true;
  void answer(stream, method, target, headers, bytes.slice(end + 4, end + 4 + length));
}

function flush() {
  for (const stream of streams.values()) {
    while (stream.out.length) {
      const next = stream.out[0];
      const room = wasm.vm_net_stream_rx_room(stream.id) | 0;
      if (room < 0) {
        stream.out.length = 0;
        stream.done = false;
        streams.delete(stream.id);
        if (stream.relay) self.postMessage({ type: 'net-close', id: stream.id });
        break;
      }
      const size = Math.min(SLICE, next.byteLength);
      if (room < size) break;
      push(frame(DATA, stream.id, next.subarray(0, size)));
      if (size === next.byteLength) stream.out.shift();
      else stream.out[0] = next.subarray(size);
    }
    if (stream.done && !stream.out.length) {
      push(frame(CLOSE, stream.id, Uint8Array.of(VOLUNTARY)));
      streams.delete(stream.id);
    }
  }
}

function opened(id, view, payload) {
  const port = view.getUint16(6, true);
  const host = decoder.decode(payload.subarray(3)).replace(/\.$/, '').toLowerCase();
  self.postMessage({ type: 'connect', host, port });
  if (relay) {
    streams.set(id, { id, host, relay: true, out: [], done: false });
    push(credit(id));
    self.postMessage({ type: 'net-open', id, host, port });
    return;
  }
  if (port !== 80 || !hosts.includes(host)) {
    push(frame(CLOSE, id, Uint8Array.of(BLOCKED)));
    return;
  }
  streams.set(id, { id, host, request: [], out: [], started: false, done: false });
  push(credit(id));
}

function sent(id, payload) {
  const stream = streams.get(id);
  if (!stream?.relay) {
    if (stream) received(stream, payload);
    return;
  }
  const data = payload.slice();
  self.postMessage({ type: 'net-data', id, data }, [data.buffer]);
  push(credit(id));
}

function drainNet() {
  for (let round = 0; round < 64; round++) {
    const size = wasm.vm_net_drain_wisp() >>> 0;
    if (!size) return;
    const bytes = copied(wasm.vm_net_wisp_ptr(), size);
    if (bytes.byteLength < 5) continue;
    const view = new DataView(bytes.buffer);
    const id = view.getUint32(1, true);
    const payload = bytes.subarray(5);
    if (bytes[0] === CONNECT) opened(id, view, payload);
    else if (bytes[0] === DATA) sent(id, payload);
    else if (bytes[0] === CLOSE) {
      if (streams.get(id)?.relay) self.postMessage({ type: 'net-close', id });
      streams.delete(id);
    }
  }
}

function pending() {
  for (const stream of streams.values()) if (stream.out.length || stream.done) return true;
  return false;
}

function schedule(idle) {
  if (!running || queued || idleTimer !== null) return;
  if (idle && sleeper) {
    Atomics.wait(sleeper, 0, 0, 8);
  } else if (idle) {
    idleTimer = setTimeout(() => {
      idleTimer = null;
      pump();
    }, 8);
    return;
  }
  queued = true;
  loop.port2.postMessage(0);
}

function wake() {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  schedule(false);
}

function pump() {
  if (!running) return;
  const started = performance.now();
  if (hosts || relay) wasm.vm_net_poll(started);
  const executed = wasm.vm_step_batch(BATCH) >>> 0;
  const spent = performance.now() - started;
  if (executed > 0 && spent > 0.05) {
    insns += executed;
    busy += spent;
  }
  if (hosts || relay) {
    wasm.vm_net_poll(performance.now());
    drainNet();
    flush();
  }
  drainConsole();
  const now = stats();
  if (now.halted) {
    running = false;
    clearInterval(statsTimer);
    self.postMessage({ type: 'halted', ...now });
    return;
  }
  schedule(now.exitReason === IDLE && !pending());
}

async function bytesOf(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`kido: ${response.status} for ${url}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function jsonOf(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`kido: ${response.status} for ${url}`);
  return response.json();
}

async function instantiate(url) {
  const imports = { env: { host_fetch_disk_chunk: chunk } };
  const response = await fetch(url);
  if (!response.ok) throw new Error(`kido: ${response.status} for ${url}`);
  try {
    return (await WebAssembly.instantiateStreaming(response.clone(), imports)).instance;
  } catch {
    return (await WebAssembly.instantiate(await response.arrayBuffer(), imports)).instance;
  }
}

function configureDisk(disk) {
  if (!/^[\w./-]*\{idx\}[\w./-]*$/.test(disk.chunkPathTemplate ?? template))
    throw new Error(`kido: chunk template ${disk.chunkPathTemplate}`);
  template = disk.chunkPathTemplate ?? template;
  const compression = COMPRESSION[disk.compression];
  if (compression === undefined) throw new Error(`kido: compression ${disk.compression}`);
  const bitmap = new Uint8Array(Math.ceil(disk.totalChunks / 8));
  for (const index of disk.presentChunks) bitmap[index >>> 3] |= 1 << (index & 7);
  const rc = held([bitmap], ([at, size]) =>
    wasm.vm_configure_disk(BigInt(disk.totalBytes), disk.chunkSize, compression, at, size)
  );
  if (rc !== 0) throw new Error(`kido: vm_configure_disk: ${lastError()}`);
}

async function restore(base, manifest, given) {
  const snapshot = given
    ? new Uint8Array(given)
    : await bytesOf(new URL(manifest.snapshot.path, base));
  const fetched = performance.now();
  const rc = held([snapshot], ([at, size]) => wasm.vm_restore_snapshot(at, size));
  if (rc !== 0) throw new Error(`kido: vm_restore_snapshot: ${lastError()}`);
  return { bytes: snapshot.byteLength, restoreMs: performance.now() - fetched };
}

async function coldBoot(base, manifest) {
  const cold = manifest.coldBoot;
  const [kernel, initrd] = await Promise.all([
    bytesOf(new URL(cold.kernelPath, base)),
    bytesOf(new URL(cold.initrdPath, base)),
  ]);
  const fetched = performance.now();
  const args = encoder.encode(cold.bootArgs);
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const rc = held([kernel, initrd, args, seed], (k, i, b, r) =>
    wasm.vm_cold_boot(
      cold.ramMib,
      Math.floor(Date.now() / 1000),
      k[0],
      k[1],
      i[0],
      i[1],
      cold.initrdGzip ? 1 : 0,
      b[0],
      b[1],
      r[0],
      r[1]
    )
  );
  if (rc !== 0) throw new Error(`kido: vm_cold_boot: ${lastError()}`);
  return { bytes: kernel.byteLength + initrd.byteLength, restoreMs: performance.now() - fetched };
}

async function boot({ wasmUrl, assets, mode, net, snapshot }) {
  const started = performance.now();
  const base = new URL(assets, self.location.href);
  chunkBase = base;
  const [manifest, disk, instance] = await Promise.all([
    jsonOf(new URL('manifest.json', base)),
    jsonOf(new URL('disk.manifest.json', base)),
    instantiate(new URL(wasmUrl, self.location.href)),
  ]);
  wasm = instance.exports;
  statsAt = wasm.wasm_alloc(64) >>> 0;
  configureDisk(disk);
  const loaded =
    mode === 'cold' ? await coldBoot(base, manifest) : await restore(base, manifest, snapshot);
  hosts = net?.hosts ?? null;
  relay = net?.relay === true;
  if (hosts || relay) {
    wasm.vm_net_set_connected(1);
    push(credit(0));
  }
  running = true;
  insns = 0;
  busy = 0;
  statsTimer = setInterval(() => {
    const mips = busy > 10 ? insns / (busy * 1000) : null;
    if (busy > 10) {
      insns = 0;
      busy = 0;
    }
    self.postMessage({ type: 'stats', mips, ...stats() });
  }, 500);
  self.postMessage({
    type: 'ready',
    mode,
    guest: manifest.guest,
    prompt: manifest.snapshot?.prompt ?? '# ',
    ...loaded,
    totalMs: performance.now() - started,
    ramMib: stats().ramMib,
  });
  schedule(false);
}

function hostNet(data) {
  const stream = streams.get(data.id);
  if (!stream?.relay) return;
  if (data.type === 'net-data') stream.out.push(new Uint8Array(data.data));
  if (data.type === 'net-end') stream.done = true;
  if (data.type === 'net-refuse') {
    streams.delete(data.id);
    push(frame(CLOSE, data.id, Uint8Array.of(data.reason ?? BLOCKED)));
  }
  wake();
}

function snapshot(data) {
  const rc = wasm.vm_save_snapshot(COMPRESSION[data.compression ?? 'lz4']) | 0;
  if (rc !== 0) {
    self.postMessage({ type: 'snapshot', id: data.id, error: lastError() });
    return;
  }
  const bytes = copied(wasm.vm_snapshot_ptr(), wasm.vm_snapshot_len() >>> 0);
  wasm.vm_snapshot_clear();
  self.postMessage({ type: 'snapshot', id: data.id, bytes, stats: stats() }, [bytes.buffer]);
}

function input(data) {
  const bytes = data.data instanceof Uint8Array ? data.data : encoder.encode(String(data.data));
  if (!bytes.byteLength) return;
  held([bytes], ([at, size]) => wasm.vm_push_console_input(at, size));
  wake();
}

self.onmessage = async ({ data }) => {
  if (data?.type === 'input' && running) return input(data);
  if (data?.type?.startsWith('net-') && running) return hostNet(data);
  if (data?.type === 'snapshot' && running) return snapshot(data);
  if (data?.type !== 'boot') return;
  try {
    await boot(data);
  } catch (error) {
    running = false;
    self.postMessage({ type: 'error', message: String(error?.stack ?? error) });
  }
};
