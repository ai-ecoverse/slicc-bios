const invalid = 'fixture did not receive a new isolated browser context';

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
  const dispose = (owner, params) => {
    const id = params?.browserContextId;
    if (!owners.has(id) || owners.get(id) !== owner || ended.has(owner))
      throw new Error('fixture has no live owner for that context');
    owners.delete(id);
    return owner.send('Target.disposeBrowserContext', params);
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
      if (!controlViaReader || !reader || reader !== subject)
        throw new Error('link fixture setup unmet: no isolated per-leg teardown for owner exit');
      rawExit = true;
    },
    async seed(foreignJar) {
      const owner = foreignJar ? reader : subject;
      return (await create(owner, { disposeOnDetach: !rawExit })).browserContextId;
    },
    async cleanup() {
      const attempts = await Promise.allSettled(
        [...owners].map(async ([id, owner]) => {
          if (ended.has(owner))
            throw new Error('link fixture cleanup unmet: context owner has exited');
          await dispose(owner, { browserContextId: id });
        })
      );
      const failed = attempts.find((attempt) => attempt.status === 'rejected');
      if (failed)
        throw new Error('link fixture context cleanup did not complete', { cause: failed.reason });
      if (uncertainty) throw uncertainty;
    },
  };
}
