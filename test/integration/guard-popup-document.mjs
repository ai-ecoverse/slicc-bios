import assert from 'node:assert/strict';
import { eventually } from './bios.mjs';

export function popupDocument(cdp, ordinary, client) {
  const documents = new Map();
  const targets = new Map();
  const close = cdp.on(({ method, params }) => {
    if (method === 'Page.frameNavigated' && !params.frame.parentId)
      documents.set(params.frame.id, params.frame.url);
  });
  let attaching = false;
  let child;
  let failure;
  const send = client.send.bind(client);
  return {
    close,
    verify() {
      if (failure) throw failure;
    },
    async send(method, params = {}, sessionId) {
      const start = client.events.length;
      const first = method === 'Page.navigate' && URL.parse(params.url);
      if (attaching && first?.origin === ordinary && first.searchParams.get('again') === '1') {
        try {
          assert.ok(sessionId, 'second popup navigation: no child session');
          assert.equal(sessionId, child?.sessionId, 'second popup navigation: wrong child session');
          first.searchParams.delete('again');
          await eventually(() => {
            const seen = documents.get(child.targetInfo.targetId);
            assert.ok(
              seen === first.href,
              `first popup document commit: saw ${seen === undefined ? 'no main frame' : 'a different document'}`
            );
          });
          const reply = await send(method, params, sessionId);
          assert.ok(
            !reply.errorText && reply.loaderId,
            `second popup navigation: ${reply.errorText || 'no loader'}`
          );
          return reply;
        } catch (error) {
          failure ??= error;
          throw error;
        }
      }
      const reply = await send(method, params, sessionId);
      if (method === 'Target.setAutoAttach' && !sessionId) {
        attaching = params.autoAttach;
        child = undefined;
      }
      if (method === 'Target.attachToTarget') targets.set(reply.sessionId, params.targetId);
      if (attaching && method === 'Runtime.evaluate' && reply.result?.value === 'opened') {
        try {
          const opener = targets.get(sessionId);
          assert.ok(opener, 'popup attachment: no target for the opener session');
          child = await eventually(() => {
            const pages = client.events
              .slice(start)
              .filter(
                (e) => e.method === 'Target.attachedToTarget' && e.params.targetInfo.type === 'page'
              );
            const match = pages.find(
              (e) => e.params.targetInfo.openerId === opener && e.params.sessionId
            );
            assert.ok(
              match,
              `popup attachment from this opener: saw ${pages.length} other page attachments`
            );
            return match.params;
          });
        } catch (error) {
          failure ??= error;
          throw error;
        }
      }
      return reply;
    },
  };
}
