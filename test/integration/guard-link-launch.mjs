import { createHmac, randomBytes } from 'node:crypto';

const pairs = new WeakMap();

export function requireLinkPair({ client, unguarded }, exclusive) {
  const pair = pairs.get(client);
  if (
    !pair ||
    pair.reader !== unguarded ||
    !pair.launched() ||
    (exclusive && (!pair.exclusive || pair.claimed))
  )
    throw new Error('link fixture: no confirmed subject and reader for this launch');
  if (exclusive) pair.claimed = true;
  return pair.live;
}

export function exclusiveRetire({ client, unguarded }) {
  const pair = pairs.get(client);
  return pair?.exclusive && pair.claimed && pair.reader === unguarded ? pair.retire : undefined;
}

export async function openFixtureLink(runtime, nonce, wait) {
  const matches = globalThis.sliccLinkedBrowsers().filter((entry) => entry.runtime === runtime);
  if (matches.length !== 1)
    throw new Error(`link fixture: ${matches.length} entries for ${runtime}`);
  const [entry] = matches;
  let expired = false;
  let timer;
  const pending = entry.open();
  let connection;
  try {
    connection = await Promise.race([
      Promise.resolve(pending).then((raw) => {
        if (expired) raw.close();
        return raw;
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          expired = true;
          reject(new Error(`link fixture: ${runtime} did not open in ${wait} ms`));
        }, wait);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  const opened = { connection, route: entry.route, browser: runtime.split('/')[1], ended: false };
  try {
    opened.receipt = await new Promise((resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('link fixture: no receipt on the open stream')),
        wait
      );
      connection.onclose = () => {
        opened.ended = true;
        reject(new Error('link fixture: stream closed before its receipt'));
      };
      connection.onmessage = (text) => {
        const message = JSON.parse(text);
        if (message.id !== 1) return;
        if (typeof message.result?.receipt === 'string') resolve(message.result.receipt);
        else reject(new Error('link fixture: missing receipt on the open stream'));
      };
      connection.send(JSON.stringify({ id: 1, method: 'Slicc.fixtureReceipt', params: { nonce } }));
    });
    return opened;
  } catch (error) {
    connection.close();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function linkLaunch(chrome, exclusive = false) {
  let ended = false;
  let used = false;
  let retired;
  void chrome.exited.then(() => {
    ended = true;
  });
  const retire = async () => {
    retired ??= Promise.resolve().then(() => chrome.close());
    const closed = await retired.catch(() => null);
    return closed?.exited === true;
  };
  const { targetInfo } = await chrome.cdp.send('Target.getTargetInfo', {}, undefined, 20000);
  const root = targetInfo?.targetId;
  if (
    ended ||
    targetInfo?.type !== 'browser' ||
    typeof root !== 'string' ||
    !/^[A-Za-z0-9-]{1,128}$/.test(root)
  )
    throw new Error('link fixture: the launched child did not identify its live pipe target');
  const key = randomBytes(32);
  return {
    environment(port) {
      return {
        SLICC_CDP_BIND: `127.0.0.1:${port}=${root}`,
        SLICC_CDP_RECEIPT_KEY: key.toString('hex'),
      };
    },
    async pair(reader, open) {
      if (ended || (exclusive && used))
        throw new Error('link fixture: launch ended or already used');
      used = true;
      const { targetInfo } = await reader.send('Target.getTargetInfo', { targetId: root });
      if (targetInfo?.type !== 'browser' || targetInfo.targetId !== root)
        throw new Error('link fixture: the raw reader did not confirm the launch');
      const nonce = randomBytes(32).toString('hex');
      const opened = await open(nonce);
      const id = opened?.browser;
      if (typeof id !== 'string' || !id || id.includes('\0'))
        throw new Error('link fixture: no browser in the open receipt');
      const expected = createHmac('sha256', key)
        .update(['slicc-cdp-open-v1', id, root, nonce].join('\0'))
        .digest('base64url');
      if (ended || opened.receipt !== expected || !opened.client || opened.client === reader)
        throw new Error('link fixture: the open link did not confirm the live launch');
      pairs.set(opened.client, {
        reader,
        exclusive,
        launched: () => !ended,
        live: async () => !ended && (await opened.connected()) && reader.connected() && !ended,
        ...(exclusive ? { retire } : {}),
      });
    },
  };
}
