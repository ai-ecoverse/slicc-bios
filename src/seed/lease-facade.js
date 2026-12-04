const fail = (code, message) => Object.assign(new Error(message), { code });
const busy = () => fail('EBUSY', 'another lease request is running');
const denied = () => fail('EACCES', 'not the requester of this lease');
const none = '{"job":"none"}\n';
const result = (stdout = '') => ({ status: 0, stdout, stderr: '' });
const fields = (open, ...keys) =>
  Object.keys(open).length === keys.length + 2 && keys.every((key) => Object.hasOwn(open, key));
const text = (s, max) =>
  typeof s === 'string' && s.length > 0 && s.length <= max && !/\p{Cc}/u.test(s);
const https = (s) => text(s, 2048) && s.startsWith('https://') && !/[\s\\]/u.test(s);

function request(open) {
  switch (open.op) {
    case 'start':
      if (fields(open, 'allow', 'for') && https(open.allow) && text(open.for, 16))
        return ['start', { allow: open.allow, for: open.for }];
      break;
    case 'pair':
      if (fields(open, 'broker') && text(open.broker, 64) && /^[0-9a-f]{64}$/.test(open.broker))
        return ['pair', { broker: open.broker }];
      break;
    case 'status':
    case 'stop':
      if (fields(open)) return [open.op, {}];
      break;
    case 'goto':
    case 'snapshot': {
      const go = open.op === 'goto';
      if (
        fields(open, 'handle', ...(go ? ['url'] : [])) &&
        text(open.handle, 128) &&
        /^[\w-]+$/.test(open.handle) &&
        (!go || https(open.url))
      )
        return ['run', { args: ['--lease', open.handle, open.op, ...(go ? [open.url] : [])] }];
      break;
    }
  }
  throw fail('EINVAL', 'invalid read-only lease operation or fields');
}

export function facadeLeases(create) {
  let owner = null;
  let service = null;
  let working = false;
  function unowned(verb) {
    if (verb === 'status') return result(none);
    if (service) throw denied();
    throw fail('ENOENT', 'no lease job is running; start one with slicc lease start');
  }
  function begin(uid) {
    if (service && JSON.parse(service.handlers['lease.status']()).job === 'running') throw busy();
    service = create();
    owner = uid;
  }
  return async (open, stamp, signal) => {
    const uid = stamp?.uid;
    if (stamp?.users !== 'enforce' || !Number.isSafeInteger(uid) || uid < 0) throw denied();
    const [verb, options] = request(open);
    if (uid !== owner && verb !== 'start') return unowned(verb);
    if (working) throw busy();
    if (signal.aborted) throw fail('ECONNRESET', 'the caller went away');
    if (verb === 'start') begin(uid);
    working = true;
    try {
      const body = await service.handlers[`lease.${verb}`]({ options, signal });
      if (verb === 'start' && signal.aborted) throw fail('ECONNRESET', 'the caller went away');
      if (verb === 'stop') {
        service = null;
        owner = null;
      }
      return verb === 'run' ? JSON.parse(body) : result(body);
    } catch (error) {
      if (verb === 'start') {
        service.close();
        service = null;
        owner = null;
      }
      throw error;
    } finally {
      working = false;
    }
  };
}
