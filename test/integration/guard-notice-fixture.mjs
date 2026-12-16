import { createNotices } from '../../src/seed/notices.js';

export function noticeOwner(t) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const writes = [];
  const notices = createNotices({
    storage: { getItem: () => null, setItem: (...args) => writes.push(args) },
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { querySelector: (tag) => tag === 'slicc-app' && { model: { notices } } },
  });
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, 'document', saved);
    else delete globalThis.document;
  });
  const shown = [];
  notices.on('notices', (entries) => shown.push(entries.map(({ body }) => body)));
  return { notices, writes, shown };
}
