import { agentsIn, labelsOf } from './tags.js';
import { agentFor, connectionLabel, UNIDENTIFIED, userOf } from './users.js';

const REQUESTS = Object.entries({
  open: 'url',
  clipboard: 'write',
  capture: 'screen camera devices',
  audio: 'play say voices record transcribe',
  serve: 'publish list stop snapshot logs truncate',
  lease: 'start pair run status stop',
  serial: 'list request open read signals close write control esptool',
  usb: 'list request open close claim release select reset clear-halt transfer.in transfer.out control',
  hid: 'list request open close watch send send-feature receive-feature',
  ble: 'list request connect disconnect services read notify write',
  midi: 'list request open close receive send',
}).flatMap(([about, kinds]) => kinds.split(' ').map((kind) => `${about}.${kind}`));

const LABELLED = 'labelled';

const EVERYTHING = {
  sudo: true,
  vault: true,
  http: true,
  dial: true,
  udp: true,
  websocket: true,
  browser: true,
  clipboard: true,
  requests: REQUESTS,
  capture: true,
  devices: true,
  runtimes: true,
  facades: true,
  mounts: true,
};

export const RIGHTS = {
  root: EVERYTHING,
  cone: EVERYTHING,
  scoop: EVERYTHING,
  other: { ...EVERYTHING, capture: LABELLED },
  unidentified: { http: true, dial: true, udp: true, websocket: true, mounts: true },
  reserved: {},
};

export const DENIALS = {
  unidentified: UNIDENTIFIED,
  forbidden: "SLICC doesn't let this user do that",
};

const reserved = (user, stamp) =>
  /^(dream|guest)-/.test(user) || agentsIn(stamp).some((id) => /^(dream|guest):/.test(id));

function kindOf(stamp) {
  const user = stamp?.user;
  if (reserved(user, stamp)) return 'reserved';
  const agent = agentFor(user);
  const known = typeof user === 'string' && user !== '' && labelsOf(stamp) !== null;
  if (!known || (agent !== null && !connectionLabel(stamp, user))) return 'unidentified';
  if (agent !== null) return agent.split(':')[0];
  return user === 'root' ? 'root' : 'other';
}

export function denial(stamp, right, request) {
  const kind = kindOf(stamp);
  const cell = RIGHTS[kind][right];
  if (cell === true || (Array.isArray(cell) && cell.includes(request))) return null;
  if (cell !== LABELLED) return kind === 'unidentified' ? kind : 'forbidden';
  return connectionLabel(stamp, stamp.user) ? null : 'unidentified';
}

export function whyNot(stamp, right, request) {
  return DENIALS[denial(stamp, right, request)] ?? null;
}

export function demand(stamp, right) {
  const why = whyNot(stamp, right);
  if (why) throw new DOMException(why, 'NotAllowedError');
}

export async function demandUid(stamp, right, { request, said = DENIALS } = {}) {
  const user = await userOf(stamp?.uid);
  const why = said[denial({ ...stamp, user }, right, request)];
  if (why) throw new DOMException(why, 'NotAllowedError');
}
