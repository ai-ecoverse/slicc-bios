import assert from 'node:assert/strict';
import { eventually } from './bios.mjs';

export function popupDocument(cdp, ordinary) {
  const documents = new Map();
  const close = cdp.on(({ method, params }) => {
    if (method === 'Page.frameNavigated' && !params.frame.parentId)
      documents.set(params.frame.id, params.frame.url);
  });
  return {
    close,
    async beforeNavigate(url, targetId) {
      const first = URL.parse(url);
      if (first?.origin !== ordinary || first.searchParams.get('again') !== '1') return;
      first.searchParams.delete('again');
      await eventually(() => {
        const seen = documents.get(targetId);
        assert.ok(
          seen === first.href,
          `first popup document commit: saw ${seen === undefined ? 'no main frame' : 'a different document'}`
        );
      });
    },
  };
}
