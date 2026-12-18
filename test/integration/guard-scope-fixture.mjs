import { fakeBrowser, ORDINARY, OTHER } from './guard-fake.mjs';

export const scopeFixture =
  (kind) =>
  async ({ routes, destinations, forward, publish }) => {
    const browser = fakeBrowser({ after() {} }, { route: { kind } });
    const close = () => browser.client.close();
    const sessions = new Map([[routes.browser, undefined]]);
    const bindings = new Map();
    try {
      browser.page(routes.page, ORDINARY);
      browser.page(routes.child, OTHER, { type: 'iframe', parentId: routes.page });
      browser.page(destinations.page, ORDINARY);
      browser.page(destinations.browser, '', { type: 'browser' });
      await browser.request('Target.getTargets');
      sessions.set(routes.page, await browser.attach(routes.page));
      sessions.set(routes.child, await browser.attach(routes.child));
      await browser.attach(destinations.page);
      return {
        close,
        binding: (session) => bindings.get(session),
        async dispatch(packet) {
          if (!sessions.has(packet.route)) throw new Error('fixture route was not issued');
          const channel = sessions.get(packet.route);
          const params = packet.destination ? { targetId: packet.destination, flatten: true } : {};
          let backend;
          browser.replies.set(packet.method, (sent, session) => {
            if (session !== channel || sent.targetId !== params.targetId)
              return { error: { code: -32001, message: 'unexpected fixture routing' } };
            backend = forward({ ...packet, destination: sent.targetId });
            return backend.session
              ? { sessionId: backend.session, receipt: backend.receipt }
              : { receipt: backend.receipt };
          });
          const reply = await browser.request(packet.method, params, channel);
          if (reply.error)
            throw Object.assign(new Error(reply.error.message), { cdp: reply.error });
          if (
            !backend ||
            reply.result?.receipt !== backend.receipt ||
            reply.result.sessionId !== backend.session
          )
            throw new Error('fixture backend receipt not returned by the guard');
          if (backend.session) {
            const session = reply.result.sessionId;
            sessions.set(session, session);
            bindings.set(session, {
              clientSession: session,
              generation: backend.generation,
              backendSession: backend.session,
              backendGeneration: backend.generation,
              level: packet.destination === destinations.page ? 'page' : 'browser',
            });
            publish({ id: packet.id, kind: 'reply', session, generation: backend.generation });
          }
          return backend;
        },
      };
    } catch (error) {
      close();
      throw error;
    }
  };
