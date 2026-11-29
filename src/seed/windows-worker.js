(() => {
  const POLLIN = 0x001;
  const POLLOUT = 0x004;
  const POLLERR = 0x008;
  const POLLHUP = 0x010;
  const EAGAIN = 11;
  const EINVAL = 22;
  const ENOTCONN = 107;
  const ECONNREFUSED = 111;
  const EINPROGRESS = 115;
  const EADDRINUSE = 98;
  const EDESTADDRREQ = 89;
  const ESHUTDOWN = 108;
  const MSG_PEEK = 0x2;
  const SYNTHETIC = [198, 18];
  const WINDOW = 1024 * 1024;

  function dotted(ipv4) {
    return [ipv4 & 255, (ipv4 >>> 8) & 255, (ipv4 >>> 16) & 255, (ipv4 >>> 24) & 255].join('.');
  }

  function packed(text) {
    const parts = String(text).split('.').map(Number);
    return (parts[0] | (parts[1] << 8) | (parts[2] << 16) | (parts[3] << 24)) >>> 0 || 0;
  }

  function names() {
    const byName = new Map();
    const byAddress = new Map();
    let next = 0;
    return {
      address(name) {
        const key = String(name).toLowerCase().replace(/\.$/, '');
        if (byName.has(key)) return byName.get(key);
        next = (next % 65000) + 1;
        const address = `${SYNTHETIC[0]}.${SYNTHETIC[1]}.${next >> 8}.${next & 255}`;
        byName.set(key, address);
        byAddress.set(address, key);
        return address;
      },
      name: (address) => byAddress.get(address),
    };
  }

  function question(query) {
    const labels = [];
    let at = 12;
    while (at < query.length && query[at] !== 0) {
      const size = query[at];
      labels.push(new TextDecoder().decode(query.subarray(at + 1, at + 1 + size)));
      at += size + 1;
    }
    const end = at + 5;
    const type = (query[at + 1] << 8) | query[at + 2];
    return { name: labels.join('.'), type, end };
  }

  function dnsAnswer(query, table) {
    if (query.length < 17) return null;
    const { name, type, end } = question(query);
    const answers = [];
    if (type === 1 && name) {
      const ip = (name === 'localhost' ? '127.0.0.1' : table.address(name)).split('.').map(Number);
      answers.push([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, ...ip]);
    }
    const head = [query[0], query[1], 0x81, 0x80, 0, 1, 0, answers.length, 0, 0, 0, 0];
    return Uint8Array.from([...head, ...query.subarray(12, end), ...answers.flat()]);
  }

  const blankSocket = (handle, domain, type, protocol) => ({
    handle,
    domain,
    type,
    protocol,
    kind: type === 2 ? 'udp' : 'tcp',
    state: type === 2 ? 'open' : 'new',
    rx: [],
    rxBytes: 0,
    events: 0,
    error: 0,
    inFlight: 0,
    remoteClosed: false,
    outClosed: false,
    inClosed: false,
    peerIpv4: 0,
    peerPort: 0,
    localIpv4: 0,
    localPort: 0,
    pendingAccepts: [],
  });

  function eventsOf(socket) {
    let events = 0;
    if (socket.error) events |= POLLERR;
    const readable = socket.kind === 'udp' ? socket.rx.length > 0 : socket.rxBytes > 0;
    if (readable || socket.remoteClosed || socket.pendingAccepts.length) events |= POLLIN;
    if (socket.state === 'open' && !socket.outClosed && socket.inFlight < WINDOW) events |= POLLOUT;
    if (socket.state === 'closed') events |= POLLHUP;
    return events;
  }

  function copyStream(socket, heap, buffer, len, peek) {
    let written = 0;
    let index = 0;
    while (written < len && index < socket.rx.length) {
      const chunk = socket.rx[index];
      const size = Math.min(chunk.length, len - written);
      heap.set(chunk.subarray(0, size), buffer + written);
      written += size;
      if (peek) index++;
      else if (size === chunk.length) socket.rx.shift();
      else socket.rx[0] = chunk.subarray(size);
    }
    if (!peek) socket.rxBytes -= written;
    return written;
  }

  class Transport {
    constructor({ post, names: table = names() }) {
      this.post = post;
      this.names = table;
      this.sockets = new Map();
      this.ports = new Map();
      this.nextPort = 40000;
    }

    get(handle) {
      return this.sockets.get(handle) ?? null;
    }

    getSocket(handle) {
      return this.get(handle);
    }

    events(socket) {
      socket.events = eventsOf(socket);
      this.net?.setEvents(socket.handle, socket.events, socket.rxBytes);
    }

    create(domain, type, protocol, extra = {}) {
      const handle = this.net.allocateSocket(domain, type, protocol);
      const socket = { ...blankSocket(handle, domain, type, protocol), ...extra };
      this.sockets.set(handle, socket);
      return socket;
    }

    socket(domain, type, protocol) {
      if (type !== 1 && type !== 2) return -97;
      const socket = this.create(domain, type, protocol);
      this.events(socket);
      return socket.handle;
    }

    hangUp(socket) {
      if (socket.loop) {
        const peer = this.get(socket.loop);
        if (!peer) return;
        peer.remoteClosed = true;
        this.events(peer);
      } else if (socket.remote) this.post({ op: 'end', handle: socket.handle });
    }

    close(handle) {
      const socket = this.get(handle);
      if (!socket) return 0;
      this.sockets.delete(handle);
      if (socket.localPort && this.ports.get(socket.localPort) === handle)
        this.ports.delete(socket.localPort);
      if (socket.loop) this.hangUp(socket);
      else if (socket.remote) this.post({ op: 'close', handle });
      return 0;
    }

    bind(handle, ipv4, port) {
      const socket = this.get(handle);
      if (!socket) return -EINVAL;
      const wanted = port || this.nextPort++;
      if (this.ports.has(wanted)) return -EADDRINUSE;
      this.ports.set(wanted, handle);
      socket.localIpv4 = ipv4 >>> 0;
      socket.localPort = wanted;
      if (socket.kind === 'tcp') socket.state = 'bound';
      this.events(socket);
      return 0;
    }

    listen(handle) {
      const socket = this.get(handle);
      if (socket?.kind !== 'tcp' || !socket.localPort) return -EINVAL;
      socket.state = 'listening';
      this.events(socket);
      return 0;
    }

    accept(handle) {
      const socket = this.get(handle);
      if (!socket?.pendingAccepts.length) return -EAGAIN;
      const accepted = socket.pendingAccepts.shift();
      this.events(socket);
      this.events(this.get(accepted));
      return accepted;
    }

    connect(handle, ipv4, port) {
      const socket = this.get(handle);
      if (!socket) return -ENOTCONN;
      socket.peerIpv4 = ipv4 >>> 0;
      socket.peerPort = port;
      if (socket.kind === 'udp' || socket.state === 'open') return 0;
      if (socket.state === 'connecting') return -EINPROGRESS;
      if (socket.state === 'error') return -(socket.error || ECONNREFUSED);
      if (!socket.localPort) {
        socket.localPort = this.nextPort++;
        socket.localIpv4 = packed('127.0.0.1');
      }
      if ((ipv4 & 255) === 127) return this.loopback(socket, port);
      const address = dotted(ipv4);
      socket.state = 'connecting';
      socket.remote = true;
      this.post({ op: 'open', handle, host: this.names.name(address) ?? address, port });
      return -EINPROGRESS;
    }

    loopback(socket, port) {
      const listener = this.get(this.ports.get(port));
      if (listener?.state !== 'listening') {
        socket.state = 'error';
        socket.error = ECONNREFUSED;
        this.events(socket);
        return -ECONNREFUSED;
      }
      const accepted = this.create(listener.domain, listener.type, listener.protocol, {
        state: 'open',
        loop: socket.handle,
        localIpv4: packed('127.0.0.1'),
        localPort: port,
        peerIpv4: packed('127.0.0.1'),
        peerPort: socket.localPort,
      });
      socket.loop = accepted.handle;
      socket.state = 'open';
      listener.pendingAccepts.push(accepted.handle);
      this.events(listener);
      this.events(socket);
      return 0;
    }

    deliver(socket, bytes) {
      socket.rx.push(bytes);
      socket.rxBytes += bytes.length;
      this.events(socket);
    }

    send(handle, buffer, len, flags, ipv4, port) {
      const socket = this.get(handle);
      if (!socket) return -ENOTCONN;
      const bytes = this.heap().slice(buffer, buffer + len);
      if (socket.kind === 'udp') return this.datagram(socket, bytes, ipv4, port);
      if (socket.error) return -socket.error;
      if (socket.outClosed) return -ESHUTDOWN;
      if (socket.state !== 'open') return -EAGAIN;
      if (socket.loop) {
        const peer = this.get(socket.loop);
        if (peer) this.deliver(peer, bytes);
        return len;
      }
      if (socket.inFlight >= WINDOW) {
        this.events(socket);
        return -EAGAIN;
      }
      socket.inFlight += len;
      this.post({ op: 'data', handle, bytes }, [bytes.buffer]);
      this.events(socket);
      return len;
    }

    datagram(socket, bytes, ipv4, port) {
      const to = ipv4
        ? { ipv4: ipv4 >>> 0, port }
        : { ipv4: socket.peerIpv4, port: socket.peerPort };
      if (!to.ipv4 || !to.port) return -EDESTADDRREQ;
      const answer = to.port === 53 ? dnsAnswer(bytes, this.names) : null;
      if (answer) {
        socket.rx.push({ data: answer, ipv4: to.ipv4, port: 53 });
        socket.rxBytes += answer.length;
        this.events(socket);
      }
      return bytes.length;
    }

    recvDatagram(socket, buffer, len, peek) {
      if (!socket.rx.length) return socket.error ? -socket.error : -EAGAIN;
      const datagram = socket.rx[0];
      const size = Math.min(datagram.data.length, len);
      this.heap().set(datagram.data.subarray(0, size), buffer);
      socket.lastRecvIpv4 = datagram.ipv4;
      socket.lastRecvPort = datagram.port;
      if (!peek) {
        socket.rx.shift();
        socket.rxBytes -= datagram.data.length;
      }
      this.events(socket);
      return size;
    }

    recv(handle, buffer, len, flags) {
      const socket = this.get(handle);
      if (!socket) return -ENOTCONN;
      const peek = (flags & MSG_PEEK) !== 0;
      if (socket.kind === 'udp') return this.recvDatagram(socket, buffer, len, peek);
      if (socket.inClosed) return 0;
      if (!socket.rxBytes) {
        if (socket.error) return -socket.error;
        return socket.remoteClosed || socket.state === 'closed' ? 0 : -EAGAIN;
      }
      const written = copyStream(socket, this.heap(), buffer, len, peek);
      if (!peek && socket.remote && written) this.post({ op: 'ack', handle, n: written });
      this.events(socket);
      return written;
    }

    shutdown(handle, how) {
      const socket = this.get(handle);
      if (!socket) return -ENOTCONN;
      if (how === 0 || how === 2) socket.inClosed = true;
      if (how === 1 || how === 2) {
        socket.outClosed = true;
        this.hangUp(socket);
      }
      this.events(socket);
      return 0;
    }

    remote({ op, handle, bytes, n, message }) {
      const socket = this.get(handle);
      if (!socket) return;
      if (op === 'data') return this.deliver(socket, new Uint8Array(bytes));
      if (op === 'connected') socket.state = 'open';
      else if (op === 'sent') socket.inFlight = Math.max(0, socket.inFlight - n);
      else if (op === 'end') socket.remoteClosed = true;
      else if (op === 'error') {
        socket.state = 'error';
        socket.error = ECONNREFUSED;
        socket.message = message;
      }
      this.events(socket);
    }

    getEvents(handle) {
      return this.get(handle)?.events ?? POLLHUP;
    }

    getError(handle) {
      return this.get(handle)?.error ?? ENOTCONN;
    }

    readableBytes(handle) {
      return this.get(handle)?.rxBytes ?? 0;
    }

    getPeerIpv4(handle) {
      return (this.get(handle)?.peerIpv4 ?? 0) >>> 0;
    }

    getPeerPort(handle) {
      return this.get(handle)?.peerPort ?? 0;
    }

    getLocalIpv4(handle) {
      return (this.get(handle)?.localIpv4 ?? 0) >>> 0;
    }

    getLocalPort(handle) {
      return this.get(handle)?.localPort ?? 0;
    }

    setsockopt() {
      return 0;
    }
  }

  const createTransport = (options) => new Transport(options);

  function stub(name) {
    const props = {};
    const none = new Set(['currentScript', 'then', 'pointerLockElement', 'fullscreenElement']);
    const fn = () => stub(`${name}()`);
    return new Proxy(fn, {
      get(target, key) {
        if (key === Symbol.toPrimitive) return () => 0;
        if (typeof key === 'symbol' || none.has(key)) return undefined;
        if (!(key in props)) props[key] = stub(`${name}.${String(key)}`);
        return props[key];
      },
      set(target, key, value) {
        props[key] = value;
        return true;
      },
      construct: () => stub(`new ${name}`),
    });
  }

  function immediate(scope) {
    const queue = [];
    const channel = new scope.MessageChannel();
    channel.port1.onmessage = () => queue.shift()?.();
    return (run) => {
      queue.push(run);
      channel.port2.postMessage(0);
    };
  }

  function browserShims(scope) {
    if (!scope.setImmediate && scope.MessageChannel) scope.setImmediate = immediate(scope);
    scope.screen ??= { width: 1024, height: 768 };
    scope.document ??= stub('document');
    scope.window ??= scope;
    scope.addEventListener ??= () => {};
    scope.removeEventListener ??= () => {};
    scope.AudioContext ??= class {
      sampleRate = 44100;
      state = 'running';
      destination = {};
      resume() {
        return Promise.resolve();
      }
      createScriptProcessor() {
        return { connect() {}, disconnect() {} };
      }
    };
  }

  const QUIET = /^\[MIPS\]|^\[WASM JIT|WS_getaddrinfo/;
  const ROOT = '/root';
  const ZIPS = '/zips';

  function cstrings(Module, list) {
    const parts = list.map((value) => new TextEncoder().encode(`${value}\0`));
    const ptr = Module._malloc(parts.reduce((n, part) => n + part.length, 0) + 1);
    let at = ptr;
    for (const part of parts) {
      Module.HEAPU8.set(part, at);
      at += part.length;
    }
    return ptr;
  }

  function hostPath(path) {
    return `${ROOT}${path.replace(/:/g, '(_colon_)')}`;
  }

  function createBoxedwine({ post, load, now = () => performance.now() }) {
    let Module = null;
    const runs = new Map();
    const transport = createTransport({
      post: (message, transfer) => post({ type: 'net', ...message }, transfer),
    });
    const log = (line) => {
      if (!QUIET.test(line)) post({ type: 'log', line });
    };

    function boot({ engine, zip, args = [], env = [] }) {
      const began = now();
      return new Promise((resolve, reject) => {
        const module = {
          noInitialRun: false,
          arguments: [
            '-root',
            ROOT,
            '-zip',
            `${ZIPS}/${zip.name}`,
            '-novideo',
            '-nosound',
            ...env.flatMap((pair) => ['-env', pair]),
            '/opt/wine/bin/wineserver',
            '-p',
            '-f',
            ...args,
          ],
          locateFile: (path) => `${engine}${path}`,
          print: log,
          printErr: log,
          boxedwineNetworking: { enabled: true, transport },
          boxedwineHost: {
            output(id, fd, bytes) {
              post({ type: fd === 1 ? 'stdout' : 'stderr', id, bytes }, [bytes.buffer]);
            },
            exit(id, code, signal) {
              const run = runs.get(id);
              runs.delete(id);
              const changed = run ? collect(run) : [];
              post(
                {
                  type: 'exit',
                  id,
                  code,
                  signal,
                  changed,
                  ms: Math.round(now() - (run?.at ?? now())),
                },
                changed.map((file) => file.data.buffer)
              );
            },
          },
          preRun: [
            () => {
              const FS = module.FS;
              FS.mkdir(ZIPS);
              FS.mount(module.WORKERFS, { files: [zip] }, ZIPS);
              FS.mkdirTree(ROOT);
            },
          ],
          onRuntimeInitialized() {
            setTimeout(() => resolve({ ms: Math.round(now() - began) }), 0);
          },
          onAbort: (what) => reject(new Error(`boxedwine aborted: ${what}`)),
        };
        Module = module;
        globalThis.Module = module;
        Promise.resolve(load(`${engine}boxedwine.js`)).catch(reject);
      });
    }

    function snapshot(dir) {
      const FS = Module.FS;
      const at = hostPath(dir);
      const seen = new Map();
      try {
        for (const name of FS.readdir(at)) {
          if (name === '.' || name === '..') continue;
          const stat = FS.stat(`${at}/${name}`);
          if (FS.isFile(stat.mode)) seen.set(name, `${stat.size}:${stat.mtime.getTime()}`);
        }
      } catch {}
      return seen;
    }

    function collect(run) {
      const FS = Module.FS;
      const after = snapshot(run.cwd);
      const out = [];
      for (const [name, stamp] of after) {
        if (run.before.get(name) === stamp) continue;
        const path = `${run.cwd === '/' ? '' : run.cwd}/${name}`;
        out.push({ path, data: FS.readFile(hostPath(path)) });
      }
      return out;
    }

    function files(list) {
      const failed = [];
      for (const file of list) {
        const data = new Uint8Array(file.data ?? new ArrayBuffer(0));
        const path = cstrings(Module, [file.path]);
        const ptr = Module._malloc(data.length + 1);
        Module.HEAPU8.set(data, ptr);
        const result = Module._boxedwine_host_write(path, ptr, data.length);
        Module._free(ptr);
        Module._free(path);
        if (result < 0) failed.push(`${file.path} (${result})`);
      }
      return failed;
    }

    function spawn({ id, argv, cwd, env }) {
      const c = cstrings(Module, [cwd]);
      const a = cstrings(Module, argv);
      const e = cstrings(Module, env);
      const before = snapshot(cwd);
      runs.set(id, { at: now(), cwd, before });
      const pid = Module._boxedwine_host_spawn(id, c, a, argv.length, e, env.length);
      Module._free(c);
      Module._free(a);
      Module._free(e);
      if (pid < 0) {
        runs.delete(id);
        post({ type: 'error', id, message: `spawn failed (${pid})` });
        return;
      }
      post({ type: 'started', id, pid });
    }

    function input(id, bytes) {
      const data = new Uint8Array(bytes);
      const ptr = Module._malloc(data.length + 1);
      Module.HEAPU8.set(data, ptr);
      Module._boxedwine_host_input(id, ptr, data.length);
      Module._free(ptr);
    }

    function handle(message) {
      if (message.type === 'boot')
        return boot(message).then(
          (done) => post({ type: 'ready', ...done }),
          (error) => post({ type: 'failed', message: error.message })
        );
      if (message.type === 'files')
        return post({ type: 'filed', token: message.token, failed: files(message.files) });
      if (message.type === 'spawn') return spawn(message);
      if (message.type === 'stdin') return input(message.id, message.bytes);
      if (message.type === 'eof') return Module._boxedwine_host_end_input(message.id);
      if (message.type === 'kill') return Module._boxedwine_host_kill(message.id, message.signal);
      if (message.type === 'net') return transport.remote(message);
    }

    return { handle, transport };
  }

  if (typeof WorkerGlobalScope !== 'undefined' && globalThis instanceof WorkerGlobalScope) {
    void browserShims(globalThis);
    const write = console.log.bind(console);
    console.log = (...args) => {
      if (!QUIET.test(String(args[0]))) write(...args);
    };
    const box = createBoxedwine({
      post: (message, transfer = []) => globalThis.postMessage(message, transfer),
      load: async (url) => {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
        const blob = URL.createObjectURL(
          new Blob([await response.text()], { type: 'text/javascript' })
        );
        try {
          globalThis.importScripts(blob);
        } finally {
          URL.revokeObjectURL(blob);
        }
      },
    });
    globalThis.onmessage = (event) => box.handle(event.data);
  } else
    globalThis.sliccWindowsWorker = {
      browserShims,
      createBoxedwine,
      createTransport,
      dnsAnswer,
      names,
    };
})();
