import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

export const WASI_NTFY = { name: '@ai-ecoverse/wasi-ntfy', version: '2.38.4-1' };

const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const RESERVED = new Set(['v1', 'file', 'api', 'hook']);
const UNAUTHORIZED = {
  code: 40101,
  http: 401,
  error: 'unauthorized',
  link: 'https://ntfy.sh/docs/publish/#authentication',
};

const id = () => [...randomBytes(12)].map((byte) => ALPHABET[byte % ALPHABET.length]).join('');
const now = () => Math.floor(Date.now() / 1000);
const LOWER = 'abcdefghijklmnopqrstuvwxyz0123456789';
const random = (length, alphabet = LOWER) =>
  [...randomBytes(length)].map((byte) => alphabet[byte % alphabet.length]).join('');
const HOOK = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const TOPIC = /^[-_A-Za-z0-9]{1,64}$/;
const MEMBER = /^[a-z]{1,16}(:[A-Za-z0-9._-]{1,128})?$/;
const TOKEN = /^tk_[a-z0-9]{29}$/;
const SCOPES = ['subscribe', 'publish', 'hooks'];
const refuse = (status, error, headers = {}) => ({
  status,
  body: { code: status * 100 + 1, http: status, error },
  headers,
});
const topical = (topic) => typeof topic === 'string' && TOPIC.test(topic) && !RESERVED.has(topic);
const sized = (value) =>
  value == null || (typeof value === 'string' && value.length >= 8 && value.length <= 256);

export function fakeGateway({ confirm = () => true } = {}) {
  const homes = new Map();
  const faults = [];
  const claims = [];

  function controller(json) {
    const token = json?.controllerToken;
    const [trayId, secret, ...extra] = String(token).split('.');
    return trayId && secret && !extra.length && confirm(token) ? trayId : null;
  }

  function claim(json) {
    const trayId = controller(json);
    if (!trayId) return refuse(403, 'the tray hub did not confirm this controller token');
    const homeId = random(8);
    const ownerSecret = random(43, ALPHABET);
    homes.set(homeId, {
      homeId,
      ownerSecret,
      trayId,
      tokens: new Map(),
      hooks: new Map(),
      deleted: false,
    });
    claims.push(json.controllerToken);
    return { status: 201, body: { homeId, ownerSecret, trayId } };
  }

  function revoke(home, ids) {
    const gone = ids.filter((each) => home.tokens.delete(each));
    const members = new Set([...home.tokens.values()].map((token) => token.member));
    let hooks = 0;
    for (const [name, hook] of home.hooks)
      if (!members.has(hook.member)) hooks += Number(home.hooks.delete(name));
    return { status: 200, body: { revoked: gone.length, hooks } };
  }

  function mint(home, json) {
    const { label = '', member, scopes = ['subscribe'] } = json ?? {};
    const scoped =
      Array.isArray(scopes) && scopes.length && scopes.every((s) => SCOPES.includes(s));
    if (typeof member !== 'string' || !MEMBER.test(member) || !scoped)
      return refuse(400, 'invalid token request');
    const token = { id: random(12, ALPHABET), token: `tk_${home.homeId}${random(21)}` };
    Object.assign(token, { label, member, scopes, created: now() });
    home.tokens.set(token.id, token);
    return { status: 201, body: { ...token, topics: null, expires: null } };
  }

  function owned(home, method, [section, more], query, json) {
    if (!section && method === 'GET')
      return {
        status: 200,
        body: { homeId: home.homeId, trayId: home.trayId, tokens: home.tokens.size },
      };
    if (!section && method === 'DELETE') {
      home.deleted = true;
      home.tokens.clear();
      home.hooks.clear();
      return { status: 204 };
    }
    if (section === 'rebind' && method === 'POST') {
      const trayId = controller(json);
      if (!trayId) return refuse(403, 'the tray hub did not confirm this controller token');
      home.trayId = trayId;
      return { status: 200, body: { homeId: home.homeId, trayId } };
    }
    if (section !== 'tokens') return refuse(404, 'not found');
    if (more && method === 'DELETE') return revoke(home, [more]);
    if (method === 'POST') return mint(home, json);
    if (method === 'DELETE')
      return revoke(
        home,
        [...home.tokens.values()]
          .filter((token) => token.member === query.member)
          .map((token) => token.id)
      );
    return {
      status: 200,
      body: { tokens: [...home.tokens.values()].map(({ token, ...rest }) => rest) },
    };
  }

  function holder(bearer) {
    if (!TOKEN.test(bearer ?? '')) return { refused: refuse(401, 'unauthorized') };
    const home = homes.get(bearer.slice(3, 11));
    if (!home) return { refused: refuse(404, 'not found') };
    if (home.deleted) return { refused: refuse(410, 'this home was deleted') };
    const token = [...home.tokens.values()].find((each) => each.token === bearer);
    if (!token) return { refused: refuse(401, 'unauthorized') };
    if (!token.scopes.includes('hooks')) return { refused: refuse(403, 'forbidden') };
    return { home, token };
  }

  function hooks(method, name, bearer, json, base) {
    const { home, token, refused } = holder(bearer);
    if (refused) return refused;
    const shown = (hook) => ({
      name: hook.name,
      topic: hook.topic,
      url: `${base}/hook/${hook.id}`,
      signed: Boolean(hook.secret),
      member: hook.member,
      created: hook.created,
    });
    if (method === 'GET' && !name)
      return { status: 200, body: { hooks: [...home.hooks.values()].map(shown) } };
    if (method === 'DELETE' && name) {
      if (!home.hooks.delete(name)) return refuse(404, 'no such hook');
      return { status: 204 };
    }
    const hook = { name: json?.name, topic: json?.topic ?? json?.name, secret: json?.secret };
    if (typeof hook.name !== 'string' || !HOOK.test(hook.name) || !topical(hook.topic))
      return refuse(400, 'a hook needs a name and a topic');
    if (!sized(hook.secret)) return refuse(400, 'a hook secret is 8 to 256 characters');
    if (home.hooks.has(hook.name)) return refuse(409, 'hook exists');
    Object.assign(hook, {
      id: `${home.homeId}${random(24)}`,
      member: token.member,
      created: now(),
    });
    home.hooks.set(hook.name, hook);
    return { status: 201, body: shown(hook) };
  }

  function answer({ method, path, query, bearer, json, base }) {
    const at = faults.findIndex((fault) => fault.method === method && fault.path.test(path));
    if (at >= 0) {
      const [fault] = faults.splice(at, 1);
      return typeof fault.answer === 'function' ? fault.answer({ bearer, json }) : fault.answer;
    }
    const [, section, homeId, ...rest] = path.split('/').filter(Boolean);
    if (section === 'hooks') return hooks(method, homeId, bearer, json, base);
    if (section !== 'home') return refuse(404, 'not found');
    if (!homeId) return method === 'POST' ? claim(json) : refuse(404, 'not found');
    const home = homes.get(homeId);
    if (!home) return refuse(404, 'not found');
    if (home.deleted) return refuse(410, 'this home was deleted');
    if (bearer !== home.ownerSecret) return refuse(401, 'unauthorized');
    return owned(home, method, rest, query, json);
  }

  return {
    homes,
    claims,
    answer,
    fault: (method, path, answer) => faults.push({ method, path, answer }),
    refuse,
    drop: (homeId) => homes.delete(homeId),
    live: (bearer) => !holder(bearer).refused,
  };
}

function pick(request, query, names) {
  for (const name of names) {
    const header = request.headers[name.toLowerCase()];
    if (header !== undefined) return header;
    if (query.has(name.toLowerCase())) return query.get(name.toLowerCase());
  }
  return undefined;
}

function utf8(bytes) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

function sinceFilter(since, list) {
  if (since === undefined || since === 'none') return [];
  if (since === 'all') return list;
  if (since === 'latest') return list.slice(-1);
  if (/^\d+$/.test(since)) return list.filter((message) => message.time >= Number(since));
  const span = since.match(/^(\d+)([smhd])$/);
  if (span) {
    const seconds = Number(span[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[span[2]];
    return list.filter((message) => message.time >= now() - seconds);
  }
  const at = list.findIndex((message) => message.id === since);
  return at < 0 ? list : list.slice(at + 1);
}

export async function fakeNtfy({
  host = '127.0.0.1',
  keepalive = 45000,
  limit = 4096,
  tokens = {},
  gateway = null,
} = {}) {
  const messages = [];
  const files = new Map();
  const live = new Set();
  const requests = [];
  const opened = new Map();

  const bearerOf = (request) =>
    /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '')?.[1] ?? null;

  const allowed = (topic, request, query) => {
    if (gateway) return gateway.live(bearerOf(request));
    const token = tokens[topic];
    if (!token) return true;
    const header = request.headers.authorization ?? '';
    if (header === `Bearer ${token}`) return true;
    if (header.startsWith('Basic ')) {
      const [, password] = Buffer.from(header.slice(6), 'base64').toString().split(':');
      if (password === token) return true;
    }
    const auth = query.get('auth');
    return !!auth && Buffer.from(auth, 'base64url').toString() === `Bearer ${token}`;
  };

  const send = (response, status, body, type = 'application/json') => {
    response.writeHead(status, { ...response.cors, 'content-type': type });
    response.end(
      typeof body === 'string' || Buffer.isBuffer(body) ? body : `${JSON.stringify(body)}\n`
    );
  };

  function store(topic, fields, base, bytes = null) {
    const message = {
      id: id(),
      time: now(),
      expires: now() + 43200,
      event: 'message',
      topic,
      ...fields,
    };
    if (bytes) {
      const text = utf8(bytes);
      const ext = text ? '.txt' : '.bin';
      const name = fields.filename ?? `attachment${ext}`;
      delete message.filename;
      files.set(`${message.id}${ext}`, bytes);
      message.message = fields.message ?? `You received a file: ${name}`;
      message.attachment = {
        name,
        type: text ? 'text/plain; charset=utf-8' : 'application/octet-stream',
        size: bytes.length,
        expires: message.expires,
        url: `${base}/file/${message.id}${ext}`,
      };
    }
    messages.push(message);
    for (const stream of live)
      if (stream.topics.includes(topic)) stream.response.write(`${JSON.stringify(message)}\n`);
    return message;
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://ntfy');
    const query = url.searchParams;
    const base = `http://${request.headers.host}`;
    response.cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, PUT, POST, DELETE, OPTIONS',
      'access-control-allow-headers': request.headers['access-control-request-headers'] ?? '*',
      'access-control-expose-headers': '*',
    };
    if (request.method === 'OPTIONS') {
      response.writeHead(204, response.cors);
      response.end();
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const parts = url.pathname.split('/').filter(Boolean);
    let json = null;
    try {
      json = JSON.parse(body.toString());
    } catch {}
    requests.push({
      method: request.method,
      path: url.pathname,
      query: Object.fromEntries(query),
      authorization: request.headers.authorization ?? null,
      size: body.length,
      json,
    });

    if (gateway && parts[0] === 'api') {
      const out = gateway.answer({
        method: request.method,
        path: url.pathname,
        query: Object.fromEntries(query),
        bearer: bearerOf(request),
        json,
        base,
      });
      response.writeHead(out.status, {
        ...response.cors,
        'content-type': 'application/json',
        ...out.headers,
      });
      response.end(out.body === undefined ? '' : JSON.stringify(out.body));
      return;
    }

    if (url.pathname === '/v1/health') return send(response, 200, { healthy: true });
    if (parts[0] === 'file' && parts.length === 2) {
      const bytes = files.get(parts[1]);
      return bytes
        ? send(response, 200, bytes, 'application/octet-stream')
        : send(response, 404, { code: 40401, http: 404, error: 'page not found' });
    }

    if (request.method === 'POST' && parts.length === 0) {
      let fields;
      try {
        fields = JSON.parse(body.toString());
      } catch {
        return send(response, 400, {
          code: 40024,
          http: 400,
          error: 'invalid request: body is not JSON',
        });
      }
      const { topic, ...rest } = fields;
      if (!allowed(topic, request, query)) return send(response, 401, UNAUTHORIZED);
      return send(response, 200, store(topic, rest, base));
    }

    const topics = (parts[0] ?? '').split(',').filter(Boolean);
    if (!topics.length || topics.some((topic) => RESERVED.has(topic)))
      return send(response, 404, { code: 40401, http: 404, error: 'page not found' });
    if (topics.some((topic) => !allowed(topic, request, query)))
      return send(response, 401, UNAUTHORIZED);

    if ((request.method === 'PUT' || request.method === 'POST') && parts.length === 1) {
      const fields = {};
      const title = pick(request, query, ['X-Title', 'Title', 'ti', 't']);
      const tags = pick(request, query, ['X-Tags', 'Tags', 'tag', 'ta']);
      const priority = pick(request, query, ['X-Priority', 'Priority', 'prio', 'p']);
      const filename = pick(request, query, ['X-Filename', 'Filename', 'file', 'f']);
      const header = pick(request, query, ['X-Message', 'Message', 'm']);
      if (title !== undefined) fields.title = title;
      if (tags !== undefined) fields.tags = tags.split(',').map((tag) => tag.trim());
      if (priority !== undefined) fields.priority = Number(priority);
      if (filename !== undefined) fields.filename = filename;
      const big = body.length > limit || !utf8(body) || filename !== undefined;
      if (header !== undefined) fields.message = header;
      else if (!big) fields.message = body.toString() || 'triggered';
      return send(response, 200, store(topics[0], fields, base, big ? body : null));
    }

    if (request.method === 'GET' && parts[1] === 'auth')
      return send(response, 200, { success: true });

    if (request.method === 'GET' && parts[1] === 'json') {
      const poll = ['1', 'true', 'yes'].includes(query.get('poll') ?? '');
      const since = query.get('since') ?? (poll ? 'all' : undefined);
      const backlog = sinceFilter(
        since,
        messages.filter((message) => topics.includes(message.topic))
      );
      response.writeHead(200, {
        ...response.cors,
        'content-type': 'application/x-ndjson; charset=utf-8',
        'cache-control': 'no-store',
      });
      if (poll) {
        response.end(backlog.map((message) => `${JSON.stringify(message)}\n`).join(''));
        return;
      }
      for (const topic of topics) opened.set(topic, (opened.get(topic) ?? 0) + 1);
      const open = { id: id(), time: now(), event: 'open', topic: topics.join(',') };
      response.write(`${JSON.stringify(open)}\n`);
      for (const message of backlog) response.write(`${JSON.stringify(message)}\n`);
      const stream = { topics, response };
      live.add(stream);
      const bearer = bearerOf(request);
      const timer = setInterval(() => {
        if (gateway && !gateway.live(bearer)) return response.end();
        const beat = { id: id(), time: now(), event: 'keepalive', topic: topics.join(',') };
        response.write(`${JSON.stringify(beat)}\n`);
      }, keepalive);
      response.on('close', () => {
        clearInterval(timer);
        live.delete(stream);
      });
      return;
    }

    return send(response, 404, { code: 40401, http: 404, error: 'page not found' });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    port,
    messages,
    requests,
    publish: (topic, fields, bytes = null) => store(topic, fields, `http://${host}:${port}`, bytes),
    streams: (topic) => [...live].filter((stream) => stream.topics.includes(topic)).length,
    opened: (topic) => opened.get(topic) ?? 0,
    close: () =>
      new Promise((resolve) => {
        for (const stream of live) stream.response.destroy();
        server.close(resolve);
      }),
  };
}
