import { guestPath, guestUser, kernelMeta, launchPlan, linuxBox } from './linux.js';
import { SEVEN_PROXY_PORT } from './unkernel-net.js';

export const WIN64_DIR = '/opt/windows/win64';
export const WINE64 = 'wine-10.0-amd64-wow64';
export const WINE64_HOME = '/var/lib/wine64';
export const WINE64_BIN = `${WINE64_HOME}/${WINE64}/bin`;
export const WINE64_ENV = {
  WINEDEBUG: '-all',
  WINEDLLOVERRIDES: 'mscoree,mshtml=;winemenubuilder.exe=d',
  BOX64_LOG: '0',
  BOX64_NOBANNER: '1',
  SLICC_WINDOWS: '1',
};

export const prefixOf = (user) => `${WINE64_HOME}/prefix-${user}`;

export function installScript(dir = WIN64_DIR) {
  return [
    'set -e',
    `command -v box64 >/dev/null || dpkg -i ${dir}/*.deb >/dev/null`,
    `if [ ! -x ${WINE64_BIN}/wine ]; then mkdir -p ${WINE64_HOME}.part && xz -dc ${dir}/${WINE64}.tar.xz | tar -x -C ${WINE64_HOME}.part --exclude='*/lib/wine/i386-*' --exclude='*/include' && rm -rf ${WINE64_HOME} && mv ${WINE64_HOME}.part ${WINE64_HOME}; fi`,
    `chmod 1777 ${WINE64_HOME}`,
    'mkdir -p /run/wine64 && mount -t tmpfs -o mode=1777 tmpfs /run/wine64',
    'mount --bind /run/wine64 /tmp',
  ].join('\n');
}

export function wineEnv(user) {
  return { ...WINE64_ENV, WINEPREFIX: prefixOf(user) };
}

export function win64Plan(hello, target, stamp) {
  const user = guestUser(stamp);
  const map = (path) => guestPath(path, target.shared);
  return launchPlan(
    {
      file: 'box64',
      args: [`${WINE64_BIN}/wine`, map(hello.file), ...hello.args.map(String)],
      cwd: hello.cwd,
      env: { ...Object.fromEntries(Object.entries(hello.env ?? {})), ...wineEnv(user) },
      tty: false,
    },
    { ...target, shell: null },
    stamp
  );
}

async function collect(stream) {
  const chunks = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return new TextDecoder().decode(
    chunks.reduce((all, chunk) => {
      const out = new Uint8Array(all.length + chunk.length);
      out.set(all);
      out.set(chunk, all.length);
      return out;
    }, new Uint8Array(0))
  );
}

export function win64Box({ root, kernel, attach, log = () => {}, now = () => performance.now() }) {
  let fs = null;
  const client = () => {
    fs ??= kernel()
      .connect()
      .then(attach)
      .then((attached) => attached.fs);
    return fs;
  };
  const linux = linuxBox({
    root,
    meta: kernelMeta(client),
    chmod: (path, mode) => kernel().chmod(path, mode),
    distro: 'debian',
    dial: () => kernel().dial({ port: SEVEN_PROXY_PORT }),
    log,
  });
  const info = { state: 'off', bootMs: null, linuxMs: null, installMs: null, prefixMs: {} };
  const prefixes = new Map();
  let started = null;

  async function boot() {
    const began = now();
    info.state = 'booting';
    const target = await linux.start();
    info.linuxMs = Math.round(now() - began);
    const installed = await target.vm.exec('sh', ['-c', installScript()], { user: 'root' });
    if (installed.exitCode !== 0)
      throw new Error(
        `win64 install failed: ${installed.stderr.trim() || installed.stdout.trim()}`
      );
    info.installMs = Math.round(now() - began) - info.linuxMs;
    info.state = 'ready';
    info.bootMs = Math.round(now() - began);
    return target;
  }

  function start() {
    started ??= boot().catch((error) => {
      started = null;
      info.state = 'failed';
      info.error = error.message;
      log(`win64: ${error.message}`);
      throw error;
    });
    return started;
  }

  async function prefix(target, user) {
    const began = now();
    const env = wineEnv(user);
    const server = await target.vm.spawn('box64', [`${WINE64_BIN}/wineserver`, '-p', '-f'], {
      user,
      env,
      pty: false,
    });
    void collect(server.stdout).catch(() => {});
    void collect(server.stderr).catch(() => {});
    const booted = await target.vm.exec('box64', [`${WINE64_BIN}/wineboot`, '-i'], { user, env });
    if (booted.exitCode !== 0) throw new Error(`wineboot: ${booted.stderr.trim().slice(-400)}`);
    info.prefixMs[user] = Math.round(now() - began);
    return server;
  }

  async function ready(stamp) {
    const target = await start();
    const user = guestUser(stamp);
    if (!prefixes.has(user)) prefixes.set(user, prefix(target, user));
    await prefixes.get(user);
    return target;
  }

  return { info, start, ready, plan: win64Plan };
}
