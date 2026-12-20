import { protectedDefault } from './guard-engine.js';
import { GUARD_WORLD } from './guard-scene.js';

const OBJECT_ID = /^-?\d+\.(\d+)\.\d+$/;

export function remember(set, value, max = 4096) {
  if (value !== undefined && set.add(value).size > max) set.delete(set.values().next().value);
}

export function objectContexts(value, found = []) {
  if (!value || typeof value !== 'object') return found;
  for (const [key, item] of Object.entries(value)) {
    if ((key === 'objectId' || key.endsWith('ObjectId')) && typeof item === 'string')
      found.push(Number(item.match(OBJECT_ID)?.[1] ?? Number.NaN));
    else if (item && typeof item === 'object') objectContexts(item, found);
  }
  return found;
}

export const worlds = () => ({
  w: { contexts: new Set(), isolated: new Set(), foreign: new Set(), names: new Set() },
});

export function learn({ w }, is, method, params, cut) {
  if (method === 'Runtime.executionContextsCleared')
    for (const set of Object.values(w)) set.clear();
  if (method !== 'Runtime.executionContextCreated') {
    const context = params.executionContextId ?? params.exceptionDetails?.executionContextId;
    return w.foreign.has(context) || w.foreign.has(params.executionContextUniqueId);
  }
  const { id, uniqueId, origin, name, auxData } = params.context ?? {};
  if (protectedDefault(is, auxData, origin)) {
    for (const key of [id, uniqueId]) remember(w.foreign, key);
    cut(auxData?.frameId);
    return true;
  }
  const foreign = auxData?.type === 'isolated' && (is.foreignWorld(origin) || name === GUARD_WORLD);
  for (const key of [id, uniqueId]) remember(foreign ? w.foreign : w.contexts, key);
  if (foreign) remember(w.names, name);
  else if (auxData?.isDefault === false) remember(w.isolated, id);
  return foreign;
}
