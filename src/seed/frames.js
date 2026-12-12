import {
  acceptAnnotation,
  LIMITS,
  MARK,
  NAME_PREFIX,
  plain,
  TAG,
} from '@ai-ecoverse/slicc-webcomponents/framebuster';
import { guardOf } from './held.js';
import { localLinks } from './link.js';

export const CAP = 'framebuster';
export const MARKER = MARK;
export const UNISOLATED = Object.freeze({ credentialless: '' });
export const LICK = 'annotations';
export const HOST_CLOSED = 'host-closed';
export const EXTENSION_FRAMES = '7.18.0';
export const CLI_FRAMES = '1.90.0';
export const EXTENSION_ISOLATES = '7.19.1';
export const CLI_ISOLATES = '1.90.7';

export const NO_HOST = `This tab can’t show web pages in a sprinkle: that needs slicc-extension ${EXTENSION_FRAMES} or later, or slicc ${CLI_FRAMES} or later running this tab.`;
export const OLD_EXTENSION = `This tab’s slicc-extension can’t show web pages in a sprinkle: update it to ${EXTENSION_FRAMES} or later.`;
export const OLD_CLI = `The slicc CLI running this tab can’t show web pages in a sprinkle: update it to ${CLI_FRAMES} or later.`;
export const BAD_REQUEST =
  'frameOpen takes a sprinkle id and { frame, url, name } with a slicc-framebuster frame name.';
export const BAD_PAGE =
  'A page frame needs an absolute http or https URL without a user name or password.';
export const PROTECTED_PAGE = 'A page frame can’t show SLICC’s own sites.';
export const MOVED = 'A page frame keeps the URL it opened with.';
export const GONE = 'The page frame closed while it opened.';
export const HOST_GONE =
  'This page frame’s host stopped lifting its framing headers. Open the page again.';
export const BAD_SRC = 'slicc-extension gave the page frame an address of another page.';

export class FrameUnsupported extends Error {
  constructor(message) {
    super(message);
    this.name = 'FrameUnsupportedError';
    this.code = 'ENOTSUP';
  }
}

const offers = (link) => Array.isArray(link.peer?.caps) && link.peer.caps.includes(CAP);

export function atLeast(version, minimum) {
  const parts = (value) =>
    /^(\d+)\.(\d+)\.(\d+)(?:-.*)?$/
      .exec(typeof value === 'string' ? value : '')
      ?.slice(1)
      .map(Number);
  const have = parts(version);
  const want = parts(minimum);
  if (!have || !want) return false;
  const at = have.findIndex((part, index) => part !== want[index]);
  return at < 0 || have[at] > want[at];
}

const isolates = (link) => link.peer.version === 'dev' || atLeast(link.peer.version, CLI_ISOLATES);

const localOf = (manager) =>
  [...(manager?.links?.values() ?? [])].filter(
    (link) => link.mode === 'local' && link.kind !== 'seven' && link.peer
  );

export function framebusterHost({
  extension = () => globalThis.sliccExtension,
  links = localLinks,
} = {}) {
  return () => {
    const api = extension();
    if (typeof api?.framebuster?.open === 'function')
      return {
        kind: 'extension',
        isolated: atLeast(api.version, EXTENSION_ISOLATES),
        open: (url) => api.framebuster.open(url, { scope: 'tab' }),
      };
    const manager = links();
    const local = localOf(manager);
    const offering = local.filter(offers);
    if (offering.length)
      return {
        kind: 'cli',
        isolated: offering.some(isolates),
        watch: (gone) =>
          manager.on(() => {
            if (!localOf(manager).some(offers)) gone();
          }),
      };
    throw new FrameUnsupported(api ? OLD_EXTENSION : local.length ? OLD_CLI : NO_HOST);
  };
}

const bare = (url) => url.href.slice(0, url.href.length - url.hash.length);

function pageUrl(value, refuses) {
  const url = URL.parse(value);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error(BAD_PAGE);
  if (refuses(url.href)) throw new Error(PROTECTED_PAGE);
  return url.href;
}

export function annotationsOf(value) {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, LIMITS.annotations)
    .map((item) => plain(item))
    .filter((item) => acceptAnnotation(item));
}

export function documentsOf(value) {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, LIMITS.annotations)
    .filter((item) => typeof item?.url === 'string' && typeof item.origin === 'string')
    .map(({ url, origin }) => ({ url, origin }));
}

export function frameElement(frame, root = globalThis.document) {
  if (!root) return null;
  for (const node of root.querySelectorAll('*')) {
    if (node.localName === TAG && node.getAttribute('data-frame') === frame) return node;
    const inner = node.shadowRoot ? frameElement(frame, node.shadowRoot) : null;
    if (inner) return inner;
  }
  return null;
}

export function createFrames({
  host,
  refuses = () => false,
  Event = globalThis.CustomEvent,
  locate = frameElement,
} = {}) {
  const entries = new Map();

  function tell(entry, type, detail) {
    const element = locate(entry.frame);
    if (!element) return;
    const request = {
      id: entry.name.slice(NAME_PREFIX.length),
      frameName: entry.name,
      url: entry.url,
      origin: new URL(entry.url).origin,
    };
    element.dispatchEvent(new Event(type, { bubbles: true, detail: { ...request, ...detail } }));
  }

  function batch(entry, event) {
    if (entries.get(entry.key) !== entry || event?.kind !== 'batch') return;
    const annotations = annotationsOf(event.annotations);
    if (!annotations.length) return;
    tell(entry, 'slicc-framebuster-annotations', { annotations });
    entry.port?.send?.(entry.sprinkle, {
      action: LICK,
      data: {
        frame: entry.frame,
        url: entry.url,
        documents: documentsOf(event.documents),
        annotations,
      },
    });
  }

  function ended(entry) {
    if (entries.get(entry.key) !== entry || entry.gone) return;
    entry.gone = true;
    tell(entry, 'slicc-framebuster-refused', { reason: HOST_CLOSED });
  }

  const shut = (handle) =>
    void Promise.resolve()
      .then(() => handle.close())
      .catch(() => undefined);

  async function connect(entry, via) {
    const handle = await via.open(entry.url);
    const src = URL.parse(handle?.src);
    if (!src || bare(src) !== bare(new URL(entry.url))) {
      if (handle) shut(handle);
      throw new Error(BAD_SRC);
    }
    entry.handle = handle;
    entry.src = src.href;
    entry.stop = handle.annotations?.on?.((event) => batch(entry, event)) ?? null;
    const end = () => ended(entry);
    handle.closed?.then?.(end, end);
  }

  function release(entry) {
    entries.delete(entry.key);
    entry.stop?.();
    if (entry.handle) shut(entry.handle);
  }

  async function open(sprinkle, request, port) {
    const { frame, url, name } = request ?? {};
    const given = [sprinkle, frame, url, name].every((value) => typeof value === 'string');
    if (!given || !name.startsWith(NAME_PREFIX)) throw new TypeError(BAD_REQUEST);
    const page = pageUrl(url, refuses);
    const key = `${sprinkle}\n${frame}`;
    let entry = entries.get(key);
    if (entry && entry.url !== page) throw new Error(MOVED);
    if (!entry) {
      const via = host();
      entry = {
        key,
        sprinkle,
        frame,
        url: page,
        src: page,
        port,
        kind: via.kind,
        isolated: via.isolated === true,
        handle: null,
        stop: null,
        count: 0,
        gone: false,
        name,
      };
      if (via.kind === 'cli') {
        entry.stop = via.watch(() => ended(entry));
        entry.ready = Promise.resolve();
      } else entry.ready = connect(entry, via);
      entries.set(key, entry);
    }
    try {
      await entry.ready;
    } catch (error) {
      if (entries.get(key) === entry) entries.delete(key);
      throw error;
    }
    if (entries.get(key) !== entry) throw new Error(GONE);
    if (entry.gone) {
      if (!entry.count) release(entry);
      throw new Error(HOST_GONE);
    }
    entry.count += 1;
    entry.name = name;
    return entry.isolated ? { src: entry.src } : { src: entry.src, attributes: { ...UNISOLATED } };
  }

  function close(sprinkle, frame) {
    const entry = entries.get(`${sprinkle}\n${frame}`);
    if (!entry?.count) return;
    entry.count -= 1;
    if (entry.count === 0) release(entry);
  }

  function port(target) {
    if (!target || typeof target !== 'object') return target;
    const frameOpen = (id, request) => open(id, request, target);
    const frameClose = (id, frame) => close(id, frame);
    return new Proxy(
      {},
      {
        get(_shadow, key) {
          if (key === 'frameOpen') return frameOpen;
          if (key === 'frameClose') return frameClose;
          const value = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
        has: (_shadow, key) =>
          key === 'frameOpen' || key === 'frameClose' || Reflect.has(target, key),
      }
    );
  }

  return { open, close, port, size: () => entries.size };
}

let page = null;

export function pageFrames() {
  page ??= createFrames({
    host: framebusterHost(),
    refuses: guardOf(globalThis.location?.origin).url,
  });
  return page;
}
