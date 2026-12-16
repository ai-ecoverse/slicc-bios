const invalid = 'fixture did not receive a new isolated browser context';

export const OWNER_EXIT = Symbol('exclusive link launch teardown');

class ClosingOwner extends Error {}

class UnconfirmedExit extends Error {}

function disposalDetail(reason) {
  if (reason instanceof ClosingOwner) return 'owner close requested; disposal not sent';
  if (reason instanceof UnconfirmedExit) return 'exclusive launch exit unconfirmed';
  const message = reason?.cdp?.message ?? reason?.message;
  if (
    message === 'vector transport closed before Target.disposeBrowserContext' ||
    message === 'observer Target.disposeBrowserContext (browser): socket is not open'
  )
    return 'owner channel reported closed before disposal';
  if (
    message === 'vector transport closed awaiting Target.disposeBrowserContext' ||
    message === 'observer Target.disposeBrowserContext (browser): socket closed before reply'
  )
    return 'owner channel reported closed awaiting disposal reply';
  if (
    message === 'Target.disposeBrowserContext got no answer through the guard' ||
    (typeof message === 'string' &&
      /^observer Target\.disposeBrowserContext \(browser\): no reply in [0-9]+ ms$/.test(message))
  )
    return 'no disposal reply reported';
  if (Number.isInteger(reason?.cdp?.code)) return 'owner-path protocol error';
  return 'owner disposal unconfirmed';
}

function emptyDisposalResult(value) {
  if (value === null || typeof value !== 'object') return false;
  try {
    const proto = Object.getPrototypeOf(value);
    return (proto === Object.prototype || proto === null) && Reflect.ownKeys(value).length === 0;
  } catch {
    return false;
  }
}

function inventory(answer) {
  const ids = answer?.browserContextIds;
  if (
    !Array.isArray(ids) ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => typeof id !== 'string' || !id) ||
    (answer.defaultBrowserContextId !== undefined &&
      (typeof answer.defaultBrowserContextId !== 'string' || !answer.defaultBrowserContextId))
  )
    throw new Error(invalid);
  return { ids: new Set(ids), defaultId: answer.defaultBrowserContextId };
}

export function linkContexts(subject, reader) {
  const owners = new Map();
  const ended = new Set();
  let uncertainty;
  let rawExit = false;
  let ownerExit = false;
  let retiring;
  const retire = subject?.[OWNER_EXIT];
  const list = async () => {
    let answer;
    try {
      answer = await reader.send('Target.getBrowserContexts', {});
    } catch (cause) {
      throw new Error('link fixture context inventory unavailable', { cause });
    }
    return inventory(answer);
  };
  const create = async (owner, params) => {
    const before = await list();
    if (ended.has(owner)) throw new Error('fixture context owner has exited');
    const answer = await owner.send('Target.createBrowserContext', params);
    const id = answer?.browserContextId;
    const after = await list();
    if (
      typeof id !== 'string' ||
      !id ||
      id === before.defaultId ||
      id === after.defaultId ||
      before.ids.has(id) ||
      !after.ids.has(id) ||
      owners.has(id) ||
      ended.has(owner) ||
      [...after.ids].some((other) => other !== id && !before.ids.has(other))
    )
      throw new Error(invalid);
    owners.set(id, owner);
    return { ...answer, browserContextId: id };
  };
  const dispose = async (owner, params) => {
    const id = params?.browserContextId;
    if (!owners.has(id) || owners.get(id) !== owner || ended.has(owner))
      throw new Error('fixture has no live owner for that context');
    owners.delete(id);
    const result = await owner.send('Target.disposeBrowserContext', params);
    if (!emptyDisposalResult(result))
      uncertainty ??= new Error(
        'link fixture context cleanup did not complete: expected empty owner disposal result'
      );
    return result;
  };
  const contextCommand = async (owner, method, params) => {
    try {
      return method === 'Target.createBrowserContext'
        ? await create(owner, params)
        : await dispose(owner, params);
    } catch (error) {
      uncertainty = new Error('link fixture context ownership unresolved', { cause: error });
      throw error;
    }
  };
  const wrap = (owner) => {
    if (!owner) return owner;
    const send = (method, params, session) => {
      if (uncertainty) return Promise.reject(uncertainty);
      if (method === 'Target.createBrowserContext' || method === 'Target.disposeBrowserContext') {
        if (session !== undefined) {
          if (typeof session === 'string' && session.length)
            return owner.send(method, params, session);
          uncertainty = new Error('link fixture context route is invalid; request not sent');
          return Promise.reject(uncertainty);
        }
        const request =
          params && typeof params === 'object' && !Array.isArray(params) ? { ...params } : params;
        return contextCommand(owner, method, request);
      }
      return owner.send(method, params, session);
    };
    return new Proxy(owner, {
      get(target, key) {
        if (key === 'send') return send;
        if (key === 'close' && typeof target.close === 'function')
          return () => {
            ended.add(target);
            return target.close();
          };
        return Reflect.get(target, key);
      },
    });
  };
  const observer = wrap(reader);
  return {
    actor: subject === reader ? observer : wrap(subject),
    reader: observer,
    requireExitFixture(controlViaReader) {
      if (!reader || typeof retire !== 'function' || controlViaReader !== (reader === subject))
        throw new Error('link fixture setup unmet: no isolated per-leg teardown for owner exit');
      if (controlViaReader) rawExit = true;
      else ownerExit = true;
    },
    async seed(foreignJar) {
      const owner = foreignJar ? reader : subject;
      return (await create(owner, { disposeOnDetach: !rawExit && !ownerExit })).browserContextId;
    },
    async cleanup() {
      const exited = (owner) => ownerExit && owner === subject && ended.has(owner);
      const attempts = await Promise.allSettled(
        [...owners]
          .filter(([, owner]) => !exited(owner))
          .map(async ([id, owner]) => {
            if (ended.has(owner))
              throw new ClosingOwner('link fixture context owner close was requested');
            await dispose(owner, { browserContextId: id });
          })
      );
      if (rawExit || ownerExit) {
        retiring ??= retire();
        const confirmed = await retiring;
        for (const [id, owner] of [...owners]) if (confirmed && exited(owner)) owners.delete(id);
        if (!confirmed)
          attempts.push({
            status: 'rejected',
            reason: new UnconfirmedExit('link fixture exclusive launch did not confirm exit'),
          });
      }
      const failed = attempts.find((attempt) => attempt.status === 'rejected');
      if (failed) {
        const failure = new Error(
          'link fixture context cleanup did not complete: ' + disposalDetail(failed.reason),
          { cause: failed.reason }
        );
        uncertainty ??= failure;
        throw failure;
      }
      if (uncertainty) throw uncertainty;
    },
  };
}
