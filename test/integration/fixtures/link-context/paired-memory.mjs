import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { linkLaunch } from '../../guard-link-launch.mjs';

export async function memoryLink(channels, exclusive, close) {
  const browser = { type: 'browser', targetId: randomUUID() };
  const launch = await linkLaunch(
    {
      cdp: {
        async send(method) {
          assert.equal(method, 'Target.getTargetInfo');
          return { targetInfo: browser };
        },
      },
      exited: Promise.withResolvers().promise,
      ...(close ? { close } : {}),
    },
    exclusive
  );
  const { SLICC_CDP_RECEIPT_KEY } = launch.environment(9300);
  function open(role) {
    const channel = channels(role);
    let live = true;
    return {
      ...channel,
      connected: () => live,
      close() {
        live = false;
        return channel.close?.();
      },
      async send(method, params, ...rest) {
        assert.ok(live, 'memory link is open');
        if (
          role === 'reader' &&
          method === 'Target.getTargetInfo' &&
          params?.targetId === browser.targetId
        )
          return { targetInfo: browser };
        if (role === 'subject' && method === 'Slicc.fixtureReceipt') {
          const receipt = createHmac('sha256', Buffer.from(SLICC_CDP_RECEIPT_KEY, 'hex'))
            .update(['slicc-cdp-open-v1', 'memory', browser.targetId, params.nonce].join('\0'))
            .digest('base64url');
          return { receipt };
        }
        return channel.send(method, params, ...rest);
      },
    };
  }
  const client = open('subject'),
    unguarded = open('reader');
  await launch.pair(unguarded, async (nonce) => ({
    browser: 'memory',
    client,
    connected: client.connected,
    ...(await client.send('Slicc.fixtureReceipt', { nonce })),
  }));
  return { client, unguarded };
}
