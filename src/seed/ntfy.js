export const NTFY = 'https://ntfy.sliccy.ai';
export const NTFY_KEY = 'slicc-os.ntfy';
export const NTFY_OPS = ['ntfy', 'ntfy-hooks', 'ntfy-hook', 'ntfy-unhook'];
export const SCOPES = ['subscribe', 'publish', 'hooks'];
export const UNREADY = "this SLICC's tray isn't connected";
export const NTFY_UNSAVED =
  'SLICC couldn’t save its ntfy gateway home because this browser’s storage is full or blocked';
export const UNREVOKED =
  'SLICC made a new ntfy token, but the gateway didn’t revoke the old one; rotate again to revoke it';
export const NO_USER = 'the ntfy gateway needs the name and uid of the kernel user that asks';
export const SEAL_LATER =
  "SLICC's vault is locked or unavailable, so it can't seal the ntfy token; unlock the vault and run slicc ntfy setup again";
export const HOOK_NAME =
  'a hook name is 1 to 64 of a-z, 0-9, ".", "_" and "-", starting with a letter or digit';
export const HOOK_TOPIC =
  'a hook topic (its name, unless you give one) is 1 to 64 of A-Z, a-z, 0-9, "_" and "-", and not api, file, hook or v1';
export const HOOK_SECRET = 'a hook secret is 8 to 256 characters';
export const ROTATE = 'rotate is true or false';
export const HIDDEN = '<secret>';
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const TOPIC = /^[-_A-Za-z0-9]{1,64}$/;
const RESERVED = new Set(['api', 'file', 'hook', 'v1']);
const USER = /^[A-Za-z0-9._-]{1,128}$/;
const GONE = new Set([401, 404, 410]);
const DEAD = new Set([401, 410]);
const WAIT_MS = 15_000;

const fail = (code, message) => Object.assign(new Error(message), { code });

export const secretOf = (uid) => `NTFY_TOKEN_U${uid}`;

const topical = (topic) => typeof topic === 'string' && TOPIC.test(topic) && !RESERVED.has(topic);

export function ntfyRequest(open, stamp) {
  const { op, name, topic, secret, rotate } = open;
  const user = stamp?.user;
  const uid = stamp?.uid;
  if (typeof user !== 'string' || !USER.test(user) || !Number.isSafeInteger(uid) || uid < 0)
    throw fail('EACCES', NO_USER);
  if (op === 'ntfy') {
    if (rotate !== undefined && typeof rotate !== 'boolean') throw fail('EINVAL', ROTATE);
    return { op, user, uid, rotate: rotate === true };
  }
  if (op === 'ntfy-hooks') return { op, user, uid };
  if (typeof name !== 'string' || !NAME.test(name)) throw fail('EINVAL', HOOK_NAME);
  if (op === 'ntfy-unhook') return { op, user, uid, name };
  if (!topical(topic ?? name)) throw fail('EINVAL', HOOK_TOPIC);
  const sized = typeof secret === 'string' && secret.length >= 8 && secret.length <= 256;
  if (secret !== undefined && !sized) throw fail('EINVAL', HOOK_SECRET);
  return { op, user, uid, name, topic, secret };
}

function load(storage) {
  try {
    const kept = JSON.parse(storage.getItem(NTFY_KEY));
    return typeof kept?.homeId === 'string' && typeof kept.ownerSecret === 'string'
      ? { ...kept, users: { ...kept.users } }
      : null;
  } catch {
    return null;
  }
}

function saved(storage, record) {
  try {
    storage.setItem(NTFY_KEY, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

function scrubbed(error, secrets) {
  let text = typeof error?.message === 'string' ? error.message : String(error);
  for (const secret of secrets) if (secret) text = text.split(secret).join(HIDDEN);
  return fail(typeof error?.code === 'string' ? error.code : 'EIO', text);
}

function refused(answer) {
  const said =
    typeof answer.value.error === 'string' ? answer.value.error : `HTTP ${answer.status}`;
  if (answer.status !== 429)
    return fail(
      answer.status === 400 ? 'EINVAL' : 'EIO',
      `the ntfy gateway answered ${answer.status}: ${said}`
    );
  const unit = /^\d+$/.test(answer.retry ?? '') ? ' s' : '';
  const wait = answer.retry ? `; try again after ${answer.retry}${unit}` : '';
  return fail('EAGAIN', `the ntfy gateway is rate-limiting: ${said}${wait}`);
}

function caller(fetcher, timeout) {
  return async function call(path, { method = 'GET', bearer, body } = {}) {
    let response;
    try {
      response = await fetcher(`${NTFY}${path}`, {
        method,
        headers: {
          ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        credentials: 'omit',
        cache: 'no-store',
        signal: AbortSignal.timeout(timeout),
      });
    } catch (error) {
      throw fail('EIO', `SLICC couldn’t reach the ntfy gateway: ${error?.message ?? error}`);
    }
    const value = await response.json().catch(() => null);
    return {
      status: response.status,
      ok: response.ok,
      value: value ?? {},
      retry: response.headers.get('retry-after'),
    };
  };
}

function answering(call, member, renew) {
  const listed = (token) => call('/api/hooks', { bearer: token });

  return {
    async ntfy(ctx, request) {
      const kept = ctx.record.users[request.user];
      if (request.rotate || (kept && kept.secret !== secretOf(request.uid)))
        await renew(ctx, request);
      else {
        const checked = await member(ctx, request, listed);
        if (!checked.ok) throw refused(checked);
      }
      const { secret, placeholder } = ctx.record.users[request.user];
      return { host: NTFY, member: `kernel:${request.user}`, secret, placeholder };
    },
    async 'ntfy-hooks'(ctx, request) {
      const answer = await member(ctx, request, listed);
      if (!answer.ok) throw refused(answer);
      const hooks = Array.isArray(answer.value.hooks) ? answer.value.hooks : [];
      return {
        hooks: hooks.map(({ name, topic, url, signed, created }) => ({
          name,
          topic,
          url,
          signed,
          created,
        })),
      };
    },
    async 'ntfy-hook'(ctx, request) {
      const { name, topic, secret } = request;
      const body = { name, topic, secret };
      const made = await member(ctx, request, (token) =>
        call('/api/hooks', { method: 'POST', bearer: token, body })
      );
      if (made.status === 409) throw fail('EEXIST', `a hook named ${name} already exists`);
      if (!made.ok) throw refused(made);
      const { url, signed } = made.value;
      return { name: made.value.name, topic: made.value.topic, url, signed };
    },
    async 'ntfy-unhook'(ctx, request) {
      const { name } = request;
      const path = `/api/hooks/${encodeURIComponent(name)}`;
      const gone = await member(
        ctx,
        request,
        (token) => call(path, { method: 'DELETE', bearer: token }),
        DEAD
      );
      if (gone.status === 404) throw fail('ENOENT', `no hook is named ${name}`);
      if (!gone.ok) throw refused(gone);
      return {};
    },
  };
}

export function ntfyHome({
  fetch: fetcher,
  storage,
  session,
  vault = () => null,
  timeout = WAIT_MS,
}) {
  let queue = Promise.resolve();
  const call = caller(fetcher, timeout);

  async function keep(ctx, record, undo) {
    if (saved(storage, record)) {
      ctx.record = record;
      return record;
    }
    if (undo) await undo().catch(() => undefined);
    throw fail('EIO', NTFY_UNSAVED);
  }

  async function claim(ctx) {
    const claimed = await call('/api/home', {
      method: 'POST',
      body: { controllerToken: ctx.controller },
    });
    const { homeId, ownerSecret } = claimed.value;
    if (!claimed.ok || typeof homeId !== 'string' || typeof ownerSecret !== 'string')
      throw refused(claimed);
    ctx.secrets.add(ownerSecret);
    const record = { homeId, ownerSecret, trayId: ctx.trayId, users: {} };
    return keep(ctx, record, () =>
      call(`/api/home/${homeId}`, { method: 'DELETE', bearer: ownerSecret })
    );
  }

  async function start(secrets) {
    const led = session();
    if (!led?.trayId || !led.controllerUrl) throw fail('ENOTCONN', UNREADY);
    const controller = new URL(led.controllerUrl).pathname.split('/').at(-1);
    const ctx = { controller, trayId: led.trayId, secrets, record: load(storage) };
    secrets.add(controller);
    if (!ctx.record) return claim(ctx).then(() => ctx);
    secrets.add(ctx.record.ownerSecret);
    for (const entry of Object.values(ctx.record.users)) secrets.add(entry?.token);
    if (ctx.record.trayId === led.trayId) return ctx;
    const rebound = await call(`/api/home/${ctx.record.homeId}/rebind`, {
      method: 'POST',
      bearer: ctx.record.ownerSecret,
      body: { controllerToken: controller },
    });
    if (GONE.has(rebound.status)) return claim(ctx).then(() => ctx);
    if (!rebound.ok) throw refused(rebound);
    await keep(ctx, { ...ctx.record, trayId: led.trayId });
    return ctx;
  }

  async function owner(ctx, path, method, body) {
    const ask = () =>
      call(`/api/home/${ctx.record.homeId}${path}`, {
        method,
        bearer: ctx.record.ownerSecret,
        body,
      });
    const answer = await ask();
    if (!GONE.has(answer.status)) return answer;
    await claim(ctx);
    return ask();
  }

  async function mint(ctx, { user, uid }, stale = []) {
    const sealer = vault();
    if (!Number.isSafeInteger(sealer?.forwardEpoch())) throw fail('EAGAIN', SEAL_LATER);
    const made = await owner(ctx, '/tokens', 'POST', {
      label: `seven ${user}`,
      member: `kernel:${user}`,
      scopes: SCOPES,
    });
    const { id, token } = made.value;
    if (made.status !== 201 || typeof id !== 'string' || typeof token !== 'string')
      throw refused(made);
    ctx.secrets.add(token);
    const secret = secretOf(uid);
    const seal = (value) =>
      sealer.seal({ kind: 'secret', name: secret, value, source: 'settings', uids: [uid] });
    const sealed = await seal(token).catch(() => null);
    if (typeof sealed?.placeholder !== 'string') {
      await revoke(ctx, id).catch(() => undefined);
      throw fail('EAGAIN', SEAL_LATER);
    }
    const prior = ctx.record.users[user];
    const entry = {
      id,
      token,
      secret,
      placeholder: sealed.placeholder,
      ...(stale.length ? { stale } : {}),
    };
    await keep(ctx, { ...ctx.record, users: { ...ctx.record.users, [user]: entry } }, async () => {
      await revoke(ctx, id);
      if (prior?.secret === secret) await seal(prior.token);
    });
    return entry;
  }

  const revoke = (ctx, id) =>
    call(`/api/home/${ctx.record.homeId}/tokens/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      bearer: ctx.record.ownerSecret,
    });

  async function renew(ctx, request) {
    const { user } = request;
    const old = ctx.record.users[user];
    const stale = old ? [...(old.stale ?? []), old.id] : [];
    const { id, token, secret, placeholder } = await mint(ctx, request, stale);
    const left = [];
    for (const each of stale) {
      const answer = await revoke(ctx, each);
      if (!answer.ok && !GONE.has(answer.status)) left.push(each);
    }
    if (!stale.length) return;
    const entry = { id, token, secret, placeholder, ...(left.length ? { stale: left } : {}) };
    await keep(ctx, { ...ctx.record, users: { ...ctx.record.users, [user]: entry } });
    if (left.length) throw fail('EIO', UNREVOKED);
  }

  async function member(ctx, request, ask, gone = GONE) {
    const entry = ctx.record.users[request.user] ?? (await mint(ctx, request));
    const answer = await ask(entry.token);
    if (!gone.has(answer.status)) return answer;
    return ask((await mint(ctx, request, entry.stale ?? [])).token);
  }

  const answers = answering(call, member, renew);

  return {
    answer(request) {
      const secrets = new Set([request.secret]);
      const turn = queue.then(async () => {
        try {
          return await answers[request.op](await start(secrets), request);
        } catch (error) {
          throw scrubbed(error, secrets);
        }
      });
      queue = turn.catch(() => undefined);
      return turn;
    },
  };
}
