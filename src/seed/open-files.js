import { failure } from './link.js';
import { asker, tagsOf } from './requests.js';
import { SHOWN, shownAs } from './shown-types.js';
import { followerDevice, terminalTag } from './tags.js';

export const MOST = 500 * 1024 * 1024;
export const RELEASE_MS = 60_000;
export const NOT_NAME = "SLICC can't use this file name";
export const NOT_TYPE = "that isn't a file type";
export const NOT_SHOWN = "SLICC can't show this kind of file; download it instead";
export const NOT_THERE = "the linked device doesn't open files for SLICC";
export const LOST = 'the linked device went away';
export const tooBig = (most) =>
  `SLICC opens and downloads files up to ${Math.floor(most / 1024 / 1024)} MB`;

const PART = 8 * 1024 * 1024;
const HEAD = 4096;
const NAME_MAX = 255;
const UNSEEN = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const UNNAMED = /[\p{Cc}\p{Zl}\p{Zp}/]|^\s*$|^\.\.?$/u;
const TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;

const unsupported = (message) => new DOMException(message, 'NotSupportedError');

export function fileName(name) {
  const seen = typeof name === 'string' && name.isWellFormed() ? name.replace(UNSEEN, '') : '';
  if (seen.length > NAME_MAX || UNNAMED.test(seen)) throw unsupported(NOT_NAME);
  return seen;
}

export function fileType(type) {
  if (type === undefined) return null;
  const essence = typeof type === 'string' ? type.split(';')[0].trim().toLowerCase() : '';
  if (!TYPE.test(essence)) throw unsupported(NOT_TYPE);
  return essence;
}

export async function gathered(body, { signal, most = MOST }) {
  const parts = [];
  let chunks = [];
  let held = 0;
  let size = 0;
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    signal.throwIfAborted();
    if (done) return new Blob([...parts, ...chunks]);
    size += value.byteLength;
    if (size > most) {
      void reader.cancel().catch(() => {});
      throw new RangeError(tooBig(most));
    }
    chunks.push(value);
    held += value.byteLength;
    if (held < PART) continue;
    parts.push(new Blob(chunks));
    chunks = [];
    held = 0;
  }
}

async function isText(blob) {
  try {
    const head = await blob.slice(0, HEAD).arrayBuffer();
    return !new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true }).includes('\0');
  } catch {
    return false;
  }
}

export function shownFiles({
  container = globalThis.navigator?.serviceWorker,
  origin = globalThis.location?.origin,
  most = MOST,
} = {}) {
  const files = new Map();
  let size = 0;
  container?.addEventListener('message', ({ data, ports: [reply] }) => {
    if (typeof data?.shown === 'string') reply?.postMessage(files.get(data.shown) ?? null);
  });
  container?.startMessages();
  return (name, type, blob) => {
    const path = `${SHOWN}${crypto.randomUUID()}/${encodeURIComponent(name)}`;
    files.set(path, { type, blob });
    size += blob.size;
    for (const [oldest, file] of files) {
      if (size <= most) break;
      files.delete(oldest);
      size -= file.blob.size;
    }
    return new URL(path, origin).href;
  };
}

export function saved(name, blob) {
  const url = URL.createObjectURL(blob.slice(0, blob.size, 'application/octet-stream'));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), RELEASE_MS);
}

const asking = (what, title, body, action) => ({
  title,
  body,
  action,
  cancel: 'Cancel',
  variant: 'confirmation',
  dismissed: `the request to ${what} was dismissed`,
  late: `nobody answered the request to ${what} within 60 s`,
});

export function fileOpens({
  show = shownFiles(),
  open = (url) => globalThis.open(url, '_blank', 'noopener,noreferrer'),
  save = saved,
  most = MOST,
} = {}) {
  return {
    'open.file': async ({ options, stamp, signal, body }, { gesture }) => {
      const name = fileName(options?.name);
      const type = fileType(options?.type);
      const known = type && shownAs(type);
      if (type && !known) throw unsupported(NOT_SHOWN);
      const blob = await gathered(body, { signal, most });
      if (!known && !(await isText(blob))) throw unsupported(NOT_SHOWN);
      const question = `${asker(stamp)} asks SLICC to open “${name}” in a new tab`;
      await gesture(stamp, asking('open the file', 'Open this file?', question, 'Open'), signal);
      const url = show(name, known ?? 'text/plain', blob);
      open(url);
      return `${url}\n`;
    },
    'open.download': async ({ options, stamp, signal, body }, { gesture }) => {
      const name = fileName(options?.name);
      fileType(options?.type);
      const blob = await gathered(body, { signal, most });
      const question = `${asker(stamp)} asks SLICC to save “${name}” on this device`;
      await gesture(stamp, asking('save the file', 'Save this file?', question, 'Save'), signal);
      save(name, blob);
    },
  };
}

const ERRNOS = { NotAllowedError: 'EACCES', NotSupportedError: 'ENOTSUP' };
const NAMES = Object.fromEntries(Object.entries(ERRNOS).map(([name, code]) => [code, name]));

const typedThere = (stamp) => {
  const tags = tagsOf(stamp);
  return tags.length > 0 && tags.every((tag) => followerDevice(tag) !== null);
};

function explained(error) {
  if (Object.hasOwn(NAMES, error.code)) return new DOMException(error.message, NAMES[error.code]);
  return new Error(error.code === 'ECONNRESET' ? LOST : error.message);
}

async function relayed(stream, body, signal) {
  const reader = body.getReader();
  for (let next = await reader.read(); !next.done; next = await reader.read())
    await stream.write(next.value);
  signal.throwIfAborted();
  stream.closeWrite();
  const decoder = new TextDecoder();
  let reply = '';
  for (let chunk = await stream.read(); chunk; chunk = await stream.read())
    reply += decoder.decode(chunk, { stream: true });
  return reply;
}

export function linkedOpens(open) {
  const relay = async ({ kind, options, stamp, signal, body }) => {
    const name = fileName(options?.name);
    const type = fileType(options?.type) ?? undefined;
    const meta = { kind: 'open', what: kind, name, type, typed: typedThere(stamp) };
    const stream = await open(meta).catch((error) => {
      throw error.code === 'ECONNRESET' ? new Error(LOST) : unsupported(NOT_THERE);
    });
    const stop = () => stream.reset('ECANCELED');
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    try {
      return await relayed(stream, body, signal);
    } catch (error) {
      stop();
      throw signal.aborted ? signal.reason : explained(error);
    } finally {
      signal.removeEventListener('abort', stop);
    }
  };
  return { 'open.file': relay, 'open.download': relay };
}

export function acceptOpens({ gesture, opens = fileOpens() }) {
  return ({ kind, what, name, type, typed }) => {
    if (kind !== 'open' || !Object.hasOwn(opens, what)) throw failure('EOPNOTSUPP');
    const stamp = typed === true ? { tags: [terminalTag('linked')] } : {};
    return {
      async handle(stream) {
        const gone = new AbortController();
        void stream.settled.then((error) => gone.abort(error ?? undefined));
        const body = new ReadableStream(
          {
            async pull(controller) {
              const chunk = await stream.read();
              if (chunk) controller.enqueue(chunk);
              else controller.close();
            },
          },
          { highWaterMark: 0 }
        );
        const request = { options: { name, type }, stamp, signal: gone.signal, body };
        try {
          stream.accepted();
          const reply = await opens[what](request, { gesture });
          if (reply) await stream.write(new TextEncoder().encode(reply));
          stream.closeWrite();
        } catch (error) {
          stream.reset(`${ERRNOS[error.name] ?? 'EIO'}: ${error.message}`);
        }
      },
    };
  };
}
