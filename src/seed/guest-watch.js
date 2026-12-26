import { anyOpen, closeFolders, homeOf, WATCHED } from './guest-folders.js';
import { agentTag } from './tags.js';

const CONTROL = { spawn: false, sudo: false };
const STOP_MS = 10_000;
const GONE_MS = 1000;
const QUIET_MS = 300;
const PAUSE_MS = 2000;
const ROUND_MS = 25;
const latest = new WeakMap();

const refusal = (message) => Object.assign(new Error(message), { code: 'ENOTSUP' });
const round = () => new Promise((resolve) => setTimeout(resolve, ROUND_MS));

export function guestWatch({ kernel, attach, files, elsewhere, check, warn }) {
  const guests = new Map();
  let control = null;
  let changed = false;
  let working = null;
  const isOpen = async (user) => anyOpen(kernel, await files(), { user, elsewhere });

  async function signal(name, uids, skipped) {
    const rows = (await control.ps()).filter(
      ({ uid, state }) => uids.includes(uid) && !skipped.includes(state)
    );
    await Promise.all(rows.map(({ pid }) => control.kill(pid, name).catch(() => undefined)));
    return rows.map(({ pid }) => pid);
  }

  async function stopPrograms(uid) {
    const stopped = new Set();
    const start = Date.now();
    for (let seen = start; Date.now() - seen < GONE_MS; await round()) {
      const left = await signal('SIGKILL', [uid], 'Z');
      if (left.length) seen = Date.now();
      if (seen - start > STOP_MS) throw new Error(`${left.length} of them still run`);
      for (const pid of left) stopped.add(pid);
    }
    return stopped.size;
  }

  function end(user, why) {
    const guest = guests.get(user);
    const connected = guest.connections.size;
    guest.ends += 1;
    guest.left = false;
    for (const close of [...guest.connections]) close(why);
    const ending = Promise.resolve(guest.ending)
      .catch(() => undefined)
      .then(() => stopPrograms(guest.uid))
      .then(
        (stopped) => {
          if (stopped || connected) warn(`guests: SLICC ended the programs of ${user}. ${why}`);
          if (guest.ending === ending) guest.ending = null;
        },
        ({ message }) => {
          guest.left = true;
          throw refusal(
            `SLICC couldn't end the programs of ${user} (${message}). Reload SLICC to end them.`
          );
        }
      );
    guest.ending = ending;
    ending.catch(() => undefined);
  }

  function endAll(why) {
    for (const user of guests.keys()) end(user, why);
  }

  async function paused(task) {
    const uids = [...guests.values()].map(({ uid }) => uid);
    const pids = new Set();
    const start = Date.now();
    try {
      for (let quiet = start; Date.now() - quiet < QUIET_MS; await round()) {
        for (const pid of await signal('SIGSTOP', uids, 'TZ')) pids.add(pid);
        if (changed && Date.now() - start < PAUSE_MS) quiet = Date.now();
        changed = false;
      }
      await task();
    } finally {
      for (const pid of pids) void control.kill(pid, 'SIGCONT').catch(() => undefined);
    }
  }

  const users = (task) => Promise.all([...guests.keys()].map(task));

  async function checkAll() {
    while (changed) {
      changed = false;
      const open = await users((user) => isOpen(user).catch(() => true));
      if (!open.includes(true)) continue;
      const closing = (user) => check(user).catch(({ message }) => end(user, message));
      await paused(() => users(closing)).catch(({ message }) => endAll(message));
    }
    working = null;
  }

  function change({ paths }) {
    const homes = [...guests.keys()].map(homeOf);
    if (latest.get(kernel) !== guests || paths?.every((path) => homes.includes(path))) return;
    changed = true;
    working ??= checkAll();
  }

  return {
    options: () => ({}),
    near: () => null,
    close: (fs, user) => closeFolders(kernel, fs, { user, elsewhere }),
    async look(user) {
      await working;
      return (await check(user)).guest;
    },
    async follow(client) {
      try {
        control = await attach(await kernel.connect({ tag: agentTag('root'), ...CONTROL }));
        await client.fs.watch(WATCHED, {}, change);
      } catch ({ message }) {
        await client.close().catch(() => undefined);
        throw refusal(`SLICC can't watch for new folders (${message}). Reload SLICC.`);
      }
      latest.set(kernel, guests);
      void control.closed.then(() => client.close().catch(() => undefined));
      void client.closed.then(() => {
        if (latest.get(kernel) === guests) endAll('It stopped seeing new folders.');
      });
      return client;
    },
    async guard(user, connect) {
      latest.set(kernel, guests);
      const known = (await kernel.users.list()).find(({ name }) => name === user);
      const guest = guests.get(user) ?? { connections: new Set(), ends: 0 };
      guests.set(user, Object.assign(guest, { uid: known?.uid }));
      if (guest.left) end(user, 'They were still running.');
      while (guest.ending) await guest.ending;
      await working;
      const { ends } = guest;
      const connection = await connect((close) => {
        guest.connections.add(close);
        return () => guest.connections.delete(close);
      });
      if (guest.ends === ends) return connection;
      connection.close();
      throw refusal('A folder changed while this guest connected. Try again.');
    },
  };
}
