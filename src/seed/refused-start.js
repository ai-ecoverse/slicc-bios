import { OLDER } from './durable.js';

const FAILED = 'ESTART';

let refusedLast = null;
let refusedFor = null;

export function sameStart(left, right) {
  return Boolean(
    left &&
      right &&
      left.version === right.version &&
      left.lock === right.lock &&
      left.schema === right.schema
  );
}

export async function startKey({ version, recorded, schema }) {
  return {
    version: typeof version === 'function' ? await version() : version,
    lock: await recorded(),
    schema: await schema(),
  };
}

export function failedStart(error) {
  return error?.code === FAILED && typeof error.message === 'string' && /\S/.test(error.message);
}

export function refusedBy(error) {
  if (error.older) return error;
  if (!failedStart(error)) return null;
  return Object.assign(error, { plain: error.message, actions: ['reload'] });
}

export function clearRefusal() {
  refusedLast = null;
  refusedFor = null;
}

export function noteRefusal(refused, key = null) {
  refusedLast = refused;
  refusedFor = refused?.plain === OLDER || failedStart(refused) ? key : null;
}

export function wasRefused() {
  return refusedLast !== null;
}

export function lastFailedStart() {
  return failedStart(refusedLast) ? refusedLast : null;
}

export function skipRefusedStart(changed, key, auto = false) {
  if (!auto || changed || !refusedFor) return false;
  return sameStart(refusedFor, key);
}

export function offerChatOptions(auto = false) {
  return { auto: Boolean(auto) };
}
