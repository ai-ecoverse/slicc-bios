export const SEVEN_PROXY_PORT = 3128;
export const SYNTHETIC_BASE = (198 << 24) | (18 << 16);
export const SYNTHETIC_SIZE = 1 << 17;
export const PROXY_PORTS = new Set([80, 443, 8080, 8443]);
export const SERVER_FIRST = new Set([21, 22, 23, 25, 110, 143, 587, 3306]);
export const CA_FILE = '/etc/ssl/certs/slicc-kernel-ca.pem';
export const GUEST_CA_DIR = '/usr/local/share/ca-certificates';
export const GUEST_BUNDLE = '/etc/ssl/certs/ca-certificates.crt';

const encoder = new TextEncoder();
const latin1 = new TextDecoder('latin1');
const HEAD_MAX = 16384;
const CERTIFICATE = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;

const dotted = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

export function syntheticNames({ base = SYNTHETIC_BASE, size = SYNTHETIC_SIZE } = {}) {
  const byName = new Map();
  const byAddress = new Map();
  let next = 0;
  return {
    address(name) {
      const key = String(name).toLowerCase().replace(/\.$/, '');
      const known = byName.get(key);
      if (known) return known;
      next = (next % (size - 2)) + 1;
      const address = dotted((base + next) >>> 0);
      const old = byAddress.get(address);
      if (old !== undefined) byName.delete(old);
      byName.set(key, address);
      byAddress.set(address, key);
      return address;
    },
    name: (address) => byAddress.get(address),
  };
}

function headEnd(bytes) {
  for (let i = 3; i < bytes.length; i++) {
    if (bytes[i] === 10 && bytes[i - 1] === 13 && bytes[i - 2] === 10 && bytes[i - 3] === 13)
      return i + 1;
  }
  return -1;
}

function join(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

export async function readTunnel(reader) {
  let got = new Uint8Array(0);
  for (;;) {
    const end = headEnd(got);
    if (end >= 0) {
      const line = latin1.decode(got.subarray(0, end)).split('\r\n')[0];
      const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(line)?.[1] ?? 0);
      if (status !== 200) throw Object.assign(new Error(`proxy: ${line}`), { status });
      return got.subarray(end);
    }
    if (got.length > HEAD_MAX) throw new Error('proxy: answer head too large');
    const { done, value } = await reader.read();
    if (done) throw new Error('proxy: closed before answering CONNECT');
    got = join(got, value);
  }
}

export function streamConnection(open, ev, { tunnel } = {}) {
  let stream = null;
  let writer = null;
  let reader = null;
  let dead = false;
  let paused = false;
  let wake = null;
  let connected = false;
  let guestEnded = false;
  let remoteEnded = false;
  let writes = Promise.resolve();
  const early = [];
  const state = { buffered: 0 };

  const release = () => {
    dead = true;
    wake?.();
    reader?.cancel().catch(() => {});
    try {
      stream?.close();
    } catch {}
  };
  const fail = (error) => {
    if (dead) return;
    release();
    ev.onClose(error instanceof Error ? error : new Error(String(error)));
  };
  const finished = () => {
    if (dead || !guestEnded || !remoteEnded) return;
    release();
    ev.onClose(null);
  };
  const send = (data) => {
    const size = data.byteLength;
    state.buffered += size;
    writes = writes
      .then(() => (dead ? undefined : writer.write(data)))
      .then(() => {
        state.buffered -= size;
        if (!dead && state.buffered === 0) ev.onDrain();
      }, fail);
  };
  const shut = () => {
    writes = writes.then(() => (dead ? undefined : writer.close())).then(finished, fail);
  };

  async function pump(rest) {
    if (rest.length) ev.onData(rest);
    for (;;) {
      while (paused && !dead) await new Promise((resolve) => (wake = resolve));
      if (dead) return;
      const { done, value } = await reader.read();
      if (dead) return;
      if (done) break;
      if (value.byteLength) ev.onData(value);
    }
    remoteEnded = true;
    ev.onEnd();
    finished();
  }

  (async () => {
    const opened = await open();
    if (dead) {
      opened.close();
      return;
    }
    stream = opened;
    writer = stream.writable.getWriter();
    reader = stream.readable.getReader();
    let rest = new Uint8Array(0);
    if (tunnel) {
      await writer.write(encoder.encode(`CONNECT ${tunnel} HTTP/1.1\r\nHost: ${tunnel}\r\n\r\n`));
      rest = await readTunnel(reader);
    }
    if (dead) return;
    connected = true;
    ev.onConnect();
    for (const item of early.splice(0)) item === null ? shut() : send(item);
    await pump(rest);
  })().catch(fail);

  return {
    write(data) {
      if (dead) return;
      const copy = data.slice();
      if (connected) send(copy);
      else early.push(copy);
    },
    end() {
      if (dead || guestEnded) return;
      guestEnded = true;
      if (connected) shut();
      else early.push(null);
    },
    destroy: release,
    pause() {
      paused = true;
    },
    resume() {
      paused = false;
      wake?.();
      wake = null;
    },
    get buffered() {
      return state.buffered;
    },
  };
}

export function uplinkStreams(conn) {
  return {
    readable: new ReadableStream({
      async pull(controller) {
        const bytes = await conn.read();
        if (bytes === null) controller.close();
        else controller.enqueue(bytes);
      },
      cancel: () => conn.close(),
    }),
    writable: new WritableStream({
      async write(chunk) {
        let at = 0;
        while (at < chunk.byteLength) {
          const took = await conn.write(chunk.subarray(at));
          at += took > 0 ? took : chunk.byteLength - at;
        }
      },
      close: () => conn.closeWrite(),
      abort: () => conn.close(),
    }),
    close: () => conn.close(),
  };
}

export function refused(ev, reason) {
  let dead = false;
  queueMicrotask(() => {
    if (!dead) ev.onClose(new Error(reason));
  });
  return {
    write() {},
    end() {},
    destroy() {
      dead = true;
    },
    pause() {},
    resume() {},
    buffered: 0,
  };
}

export function sevenBackend({
  dial,
  uplink,
  proxyPorts = PROXY_PORTS,
  serverFirst = SERVER_FIRST,
  names = syntheticNames(),
}) {
  const open = new Set();
  const track = (connection) => {
    open.add(connection);
    return connection;
  };
  return {
    names,
    lookup: async (name) => [names.address(name)],
    connect({ host, port }, ev) {
      const name = names.name(host) ?? host;
      const events = {
        ...ev,
        onClose(error) {
          open.delete(connection);
          ev.onClose(error);
        },
      };
      if (!uplink && serverFirst.has(port))
        return refused(ev, `${name}:${port}: seven's proxy carries HTTP and TLS only; no uplink`);
      const connection =
        uplink && !proxyPorts.has(port)
          ? streamConnection(
              async () => uplinkStreams(await uplink.dial({ network: 'tcp', host: name, port })),
              events
            )
          : streamConnection(dial, events, { tunnel: `${name}:${port}` });
      return track(connection);
    },
    close() {
      for (const connection of open) connection.destroy();
      open.clear();
    },
  };
}

export async function bridge(conn, dial) {
  let far;
  try {
    far = await dial();
  } catch {
    conn.reset();
    return;
  }
  await Promise.allSettled([
    conn.readable.pipeTo(far.writable),
    far.readable.pipeTo(conn.writable),
  ]);
  far.close();
  conn.close();
}

export function serveProxy(vm, { dial, port = SEVEN_PROXY_PORT }) {
  return vm.vsock.listen(port, (conn) => void bridge(conn, dial));
}

export function certificates(pem) {
  return String(pem ?? '').match(CERTIFICATE) ?? [];
}

export async function readCa(root, path = CA_FILE) {
  let dir = root;
  const names = path.split('/').filter(Boolean);
  for (const name of names.slice(0, -1)) dir = await dir.getDirectoryHandle(name);
  return (await (await dir.getFileHandle(names.at(-1))).getFile()).text();
}

const quote = (value) => `'${String(value).replaceAll("'", `'\\''`)}'`;

export const ADVISORY_HEADERS = [
  'referer',
  'cache-control',
  'pragma',
  'if-modified-since',
  'if-none-match',
];
export const ADVISORY_PREFIXES = ['npm-', 'pacote-', 'sec-fetch-'];

export function advisory(name) {
  const lower = String(name).toLowerCase();
  return ADVISORY_HEADERS.includes(lower) || ADVISORY_PREFIXES.some((p) => lower.startsWith(p));
}

const LOOPBACK = /^(localhost|.+\.localhost|\d+\.\d+\.\d+\.\d+|\[[0-9a-f:.]+\])$/i;

export function upgraded(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' || parsed.port || LOOPBACK.test(parsed.hostname)) return url;
  parsed.protocol = 'https:';
  return parsed.href;
}

export function upgradeHttp(transport) {
  return {
    ...transport,
    fetch: (request) => transport.fetch({ ...request, url: upgraded(request.url) }),
  };
}

export function guestTransport(transport, { upgrade = true } = {}) {
  return {
    ...transport,
    fetch: (request) =>
      transport.fetch({
        ...request,
        url: upgrade ? upgraded(request.url) : request.url,
        headers: [...(request.headers ?? [])].filter(([name]) => !advisory(name)),
      }),
  };
}

export function proxyEnv(port = SEVEN_PROXY_PORT) {
  const url = `http://127.0.0.1:${port}`;
  return {
    NODE_USE_ENV_PROXY: '1',
    http_proxy: url,
    https_proxy: url,
    HTTP_PROXY: url,
    HTTPS_PROXY: url,
    no_proxy: 'localhost,127.0.0.1,::1',
    NO_PROXY: 'localhost,127.0.0.1,::1',
  };
}

export const CA_ENV = {
  SSL_CERT_FILE: GUEST_BUNDLE,
  NODE_EXTRA_CA_CERTS: GUEST_BUNDLE,
  REQUESTS_CA_BUNDLE: GUEST_BUNDLE,
  PIP_CERT: GUEST_BUNDLE,
  GIT_SSL_CAINFO: GUEST_BUNDLE,
};

const exportLines = (env) =>
  Object.entries(env)
    .map(([name, value]) => `export ${name}=${quote(value)}`)
    .join('\n');

export function guestScript({ pem, proxy = false, port = SEVEN_PROXY_PORT }) {
  const certs = certificates(pem);
  const env = { ...CA_ENV, ...(proxy ? proxyEnv(port) : {}) };
  const lines = [
    `mkdir -p ${GUEST_CA_DIR} /etc/profile.d`,
    `rm -f ${GUEST_CA_DIR}/slicc-seven-*.crt`,
    ...certs.map(
      (cert, i) => `printf '%s\\n' ${quote(cert)} > ${GUEST_CA_DIR}/slicc-seven-${i}.crt`
    ),
    'if command -v update-ca-certificates >/dev/null 2>&1; then update-ca-certificates >/dev/null 2>&1; fi',
    `for f in ${GUEST_CA_DIR}/slicc-seven-*.crt; do [ -e "$f" ] || continue; grep -qF "$(sed -n 2p "$f")" ${GUEST_BUNDLE} 2>/dev/null || cat "$f" >> ${GUEST_BUNDLE}; done`,
    `cat > /etc/profile.d/slicc-seven-net.sh <<'SLICC'\n${exportLines(env)}\nSLICC`,
  ];
  if (proxy) {
    const names = Object.keys(proxyEnv(port)).join(' ');
    lines.push(
      `if [ -d /etc/sudoers.d ]; then echo 'Defaults env_keep += "${names}"' > /etc/sudoers.d/slicc-seven-net; chmod 0440 /etc/sudoers.d/slicc-seven-net; fi`,
      `for f in /etc/doas.conf /etc/doas.d/*.conf; do [ -f "$f" ] && ! grep -q 'setenv {[^}]*https_proxy' "$f" && sed -i -e '/^permit/{/setenv {/!s/^permit /permit setenv { } /}' -e '/^permit/s/setenv { /setenv { ${names} /' "$f"; done`,
      `if [ -d /etc/apt/apt.conf.d ]; then printf 'Acquire::http::Proxy "%s";\\nAcquire::https::Proxy "%s";\\n' http://127.0.0.1:${port} http://127.0.0.1:${port} > /etc/apt/apt.conf.d/80slicc-seven-net; fi`,
      `LISTEN=':${port.toString(16).toUpperCase().padStart(4, '0')} 00000000:0000 0A'`,
      `if ! grep -q "$LISTEN" /proc/net/tcp; then`,
      `  NC=$(command -v nc || echo /run/kw-lower/bin/busybox nc)`,
      `  setsid $NC -lk -s 127.0.0.1 -p ${port} -e kwbox vsock connect ${port} </dev/null >/dev/null 2>&1 &`,
      'fi',
      'for i in $(seq 100); do grep -q "$LISTEN" /proc/net/tcp && break; sleep 0.1; done',
      'grep -q "$LISTEN" /proc/net/tcp'
    );
  }
  return `${lines.join('\n')}\n`;
}
