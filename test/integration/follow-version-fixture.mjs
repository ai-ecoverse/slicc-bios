import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { agentState, agentUp, booting, connectAccount, listsAccount, ready } from './bios.mjs';
import { launch } from './chrome.mjs';
import { model, startHub } from './fake-hub.mjs';
import { eventFrame, fakeLlm } from './fake-llm.mjs';
import { shoot } from './shots.mjs';

const KEY = 'dummy-bedrock-key-0000';
const BEDROCK = 'https://bedrock-runtime.us-west-2.amazonaws.com/';
const AGENT = '@ai-ecoverse/slicc-agent';
export const NOTICE = 'follow:other-agent-version';
export const SENTENCE =
  /^That SLICC runs another version of the agent, so this tab can't follow it\. Update both SLICCs, then reload this page\.$/;

const agentFiles = (base) =>
  Object.fromEntries(
    ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'].map((file) => [
      `/packages/agent/${file}`,
      readFileSync(new URL(file, base), 'utf8'),
    ])
  );
const versionOf = (files) => JSON.parse(files['/packages/agent/package.json']).dependencies[AGENT];

export function fixture(version) {
  const files = agentFiles(new URL(`fixtures/agent-${version}/`, import.meta.url));
  assert.equal(versionOf(files), version);
  return files;
}
export const PINNED_AGENT = agentFiles(new URL('../../src/packages/agent/', import.meta.url));
export const PINNED = versionOf(PINNED_AGENT);
const PINNED_MAJOR = new RegExp(`^${PINNED.split('.')[0]}\\.`);

const usage = eventFrame('metadata', {
  usage: { inputTokens: 3, outputTokens: 5, totalTokens: 8 },
  metrics: { latencyMs: 1 },
});
const text = (said) =>
  Buffer.concat([
    eventFrame('messageStart', { role: 'assistant' }),
    eventFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text: said } }),
    eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
    eventFrame('messageStop', { stopReason: 'end_turn' }),
    usage,
  ]);
const bash = (id, command) =>
  Buffer.concat([
    eventFrame('messageStart', { role: 'assistant' }),
    eventFrame('contentBlockStart', {
      contentBlockIndex: 0,
      start: { toolUse: { toolUseId: id, name: 'bash' } },
    }),
    eventFrame('contentBlockDelta', {
      contentBlockIndex: 0,
      delta: { toolUse: { input: JSON.stringify({ command }) } },
    }),
    eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
    eventFrame('messageStop', { stopReason: 'tool_use' }),
    usage,
  ]);

function answer(body) {
  let sent = {};
  try {
    sent = JSON.parse(body.toString());
  } catch {}
  const content = sent.messages?.at(-1)?.content ?? [];
  const said = content.map((item) => item.text ?? '').join(' ');
  if (content.some((item) => item.toolResult?.toolUseId === 'old-sudo'))
    return text('Seven said no, so I left /root alone.');
  if (sent.toolConfig?.tools?.length && said.includes('List root'))
    return bash('old-sudo', 'sudo ls -la /root');
  if (said.includes('Are you there')) return text('Owner still here.');
  return text('Done.');
}

export const owners = await launch({ intercept: [], agent: true, tools: false, timeout: 60000 });
export const followers = await launch({
  agent: true,
  tools: false,
  timeout: 60000,
  args: ['--disable-features=IsolateSandboxedIframes'],
});
const llm = await fakeLlm(owners.cdp, {
  hosts: [BEDROCK, 'https://registry.npmjs.org/'],
  answer: async (request, body) => {
    if (request.url.startsWith('https://registry.npmjs.org/')) {
      const type = request.url.endsWith('.tgz') ? 'application/octet-stream' : 'application/json';
      return { status: 200, headers: [['content-type', type]], body: await download(request.url) };
    }
    if (!request.url.startsWith(BEDROCK))
      return { status: 404, headers: [], body: Buffer.alloc(0) };
    return {
      status: 200,
      headers: [['content-type', 'application/vnd.amazon.eventstream']],
      body: answer(body),
    };
  },
});
after(async () => {
  await llm.close();
  await Promise.all([owners.close(), followers.close()]);
});

const find = (selector) => {
  const walk = (root) => {
    const found = root.querySelector(selector);
    if (found) return found;
    for (const element of root.querySelectorAll('*')) {
      const inner = element.shadowRoot && walk(element.shadowRoot);
      if (inner) return inner;
    }
    return null;
  };
  return walk(document);
};

const confirmDialog = () => {
  const deep = (root) => {
    const found = root.querySelector('slicc-confirm');
    if (found) return found;
    for (const element of root.querySelectorAll('*')) {
      const inner = element.shadowRoot && deep(element.shadowRoot);
      if (inner) return inner;
    }
    return null;
  };
  return deep(document)?.shadowRoot?.querySelector('dialog[open]') ?? null;
};

export const attempts = (page) =>
  page.console.filter((line) => line.includes('following the agent:'));

const integrityLog = async () => {
  try {
    let dir = await navigator.storage.getDirectory();
    for (const part of ['var', 'log', 'slicc']) dir = await dir.getDirectoryHandle(part);
    return (await (await dir.getFileHandle('integrity.log')).getFile()).text();
  } catch {
    return '';
  }
};

export const installed = (page) =>
  page.evaluate(async (name) => {
    try {
      let dir = await navigator.storage.getDirectory();
      for (const part of ['opt', 'agent', 'node_modules', ...name.split('/')])
        dir = await dir.getDirectoryHandle(part);
      return JSON.parse(await (await (await dir.getFileHandle('package.json')).getFile()).text())
        .version;
    } catch {
      return null;
    }
  }, AGENT);

export const receipts = (page) =>
  page.evaluate(async () => {
    let marker = null;
    try {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('.slicc');
      marker = JSON.parse(
        await (await (await dir.getFileHandle('agent-profile.json')).getFile()).text()
      );
    } catch {}
    return {
      marker,
      record: localStorage.getItem('slicc-os.agent-schema'),
      by: JSON.parse(localStorage.getItem('slicc-os.agent-schema-by') ?? 'null'),
    };
  });

const followState = () => {
  const state = document.querySelector('slicc-app').model.follow.state();
  return {
    link: state.link,
    owner: state.owner,
    control: state.access?.control === true,
    refused: state.refused ?? null,
  };
};

const top = (page) =>
  page.evaluate(
    new Function(`
      const owner = document.querySelector('slicc-app').model.follow.state().owner;
      const light = (${find})('[data-follow="connected"]');
      return { owner, light: light?.textContent.replace(/\\s+/g, ' ').trim() ?? null, footer: !!(${find})('p.watch-only') };
    `)
  );

async function asks(page, owner, joinUrl) {
  await booting({ owner, follower: page }, 'follower', 'opening the follow link', async () => {
    await page.goto(`/#follow=${encodeURIComponent(joinUrl)}`);
    await page.until(new Function(`return !!(${confirmDialog})()`));
  });
  await page.evaluate(
    new Function(
      `[...(${confirmDialog})().getRootNode().host.shadowRoot.querySelectorAll('swc-button')].find((b) => b.textContent.trim() === 'Follow').click()`
    )
  );
  await page.until(
    () => document.querySelector('slicc-app')?.model?.follow?.state().link === 'connected'
  );
  await owner.until(() =>
    document
      .querySelector('slicc-app')
      .model.network.status()
      .links.devices.some((d) => d.kind === 'seven' && d.asking)
  );
  const [device] = await model(owner, (network) => network.status().links.devices);
  return device;
}

async function refusedWarning(page, owner) {
  const shown = await page
    .within(
      3 * 60 * 1000,
      (id) => {
        const notices = document.querySelector('slicc-app').model.notices.list();
        return notices.find((notice) => notice.id === id) ?? null;
      },
      NOTICE
    )
    .catch(async (error) => {
      throw new Error(
        `the follower never showed the other-version warning: ${error.message}\nfollower notices: ${JSON.stringify(await page.evaluate(() => document.querySelector('slicc-app').model.notices.list()))}\nfollower attempts: ${attempts(page).join('\n')}\nfollower console:\n${page.console.slice(-15).join('\n')}\nowner: ${await agentState(owner)}`
      );
    });
  assert.equal(shown.tone, 'warning');
  assert.equal(shown.dismissible, false);
  assert.match(shown.body, SENTENCE);
  const refused = await page
    .within(30000, () => document.querySelector('slicc-app').model.follow.state().refused ?? null)
    .catch(async (error) => {
      throw new Error(
        `the follow state never said refused: ${error.message}\n${JSON.stringify(await page.evaluate(followState))}`
      );
    });
  assert.match(refused, SENTENCE);
  const shownTop = await page
    .within(
      30000,
      new Function(`
        const owner = document.querySelector('slicc-app').model.follow.state().owner;
        const light = (${find})('[data-follow="connected"]')?.textContent.replace(/\\s+/g, ' ').trim() ?? null;
        return light?.includes('Can’t follow') ? { owner, light, footer: !!(${find})('p.watch-only') } : null;
      `)
    )
    .catch(async (error) => {
      throw new Error(
        `the top bar never said Can’t follow: ${error.message}\n${JSON.stringify(await top(page))}`
      );
    });
  assert.ok(shownTop.light.includes(`Can’t follow ${shownTop.owner}`), JSON.stringify(shownTop));
  assert.equal(shownTop.footer, false, JSON.stringify(shownTop));
  await shoot(page, 'follower-other-agent-version', { show: 'chat' });
}

async function sameSessionStaysRefused(page, owner, hub, device) {
  const tried = attempts(page).length;
  const dials = JSON.stringify(hub.dials);
  for (const on of [true, false]) {
    await model(owner, (network, [id, on]) => network.setAccess(id, 'control', on), [
      device.id,
      on,
    ]);
    const seen = await page
      .within(
        60000,
        new Function(
          'on',
          `const seen = (${followState})(); return seen.control === on ? seen : null;`
        ),
        on
      )
      .catch(async (error) => {
        throw new Error(
          `the follower never saw Control turn ${on ? 'on' : 'off'}: ${error.message}\n${JSON.stringify(await page.evaluate(followState))}`
        );
      });
    assert.equal(seen.link, 'connected', JSON.stringify(seen));
    assert.match(seen.refused ?? '', SENTENCE, JSON.stringify(seen));
  }
  assert.equal(
    attempts(page).length,
    tried,
    `the follower dialled the agent again in the refused follow session:\n${attempts(page).join('\n')}`
  );
  assert.equal(JSON.stringify(hub.dials), dials, 'the follower opened another follow session');
  assert.ok(
    await page.evaluate(
      (id) =>
        document
          .querySelector('slicc-app')
          .model.notices.list()
          .some((notice) => notice.id === id),
      NOTICE
    )
  );
}

export async function followsAgain(page, why, ms) {
  const following = await page
    .within(
      ms,
      new Function(
        'id',
        `const { model } = document.querySelector('slicc-app');
        const state = model.follow?.state();
        if (!state || state.link !== 'connected' || state.refused) return null;
        if (model.notices.list().some((notice) => notice.id === id)) return null;
        const light = (${find})('[data-follow="connected"]')?.textContent.replace(/\\s+/g, ' ').trim();
        return light?.includes('Following ' + state.owner) ? { owner: state.owner, light } : null;`
      ),
      NOTICE
    )
    .catch(async (error) => {
      throw new Error(
        `the follower didn't follow the owner again ${why}: ${error.message}\nfollower top: ${JSON.stringify(await top(page).catch(() => null))}\nfollower state: ${JSON.stringify(await page.evaluate(followState).catch(() => null))}\nfollower asks: ${await page.evaluate(new Function(`return (${confirmDialog})()?.textContent.replace(/\\s+/g, ' ').trim() ?? null`)).catch(() => null)}\nfollower integrity log: ${await page.evaluate(integrityLog).catch(() => '')}\nfollower attempts: ${attempts(page).join('\n')}\nfollower console:\n${page.console.slice(-15).join('\n')}`
      );
    });
  assert.match(following.owner, /^SLICC on /);
}

export async function lead(t, hub, { agent = null, init = null } = {}) {
  const owner = await owners.page(t);
  for (const [path, body] of Object.entries(agent ?? {})) owners.overrides.set(path, body);
  if (init) await owner.init(init);
  await owner.init(
    `() => { if (location.origin === ${JSON.stringify(new URL(owners.url).origin)}) localStorage.setItem('slicc-os.tray-hub', ${JSON.stringify(hub.url)}); }`
  );
  await booting({ owner }, 'owner', 'cold boot', async () => {
    await owner.goto('/');
    await ready(owner);
  });
  return owner;
}

export const boots = (page, who) =>
  booting({ [who]: page }, who, 'cold boot', async () => {
    await page.goto('/');
    await ready(page);
  });

export async function pair(t, { owner: ownerAgent = null, follower: followerAgent = null }) {
  const hub = await startHub();
  t.after(() => hub.close());
  const page = await followers.page(t);
  for (const [path, body] of Object.entries(followerAgent ?? {}))
    followers.overrides.set(path, body);
  const [owner] = await Promise.all([lead(t, hub, { agent: ownerAgent }), boots(page, 'follower')]);
  await Promise.all([
    agentUp(owner, { label: 'owner agent' }),
    agentUp(page, { label: 'follower agent' }),
  ]);
  const joinUrl = await owner.until(
    () => document.querySelector('slicc-app').model.network.status().links?.joinUrl
  );
  const device = await asks(page, owner, joinUrl);
  await model(owner, (network, id) => network.setAccess(id, 'view', true), device.id);
  return { hub, owner, page, device };
}

export async function oldOwner(t, version) {
  const paired = await pair(t, { owner: fixture(version) });
  assert.equal(await installed(paired.owner), version);
  await refusedOwner(paired);
}

async function refusedOwner({ hub, owner, page, device }) {
  await refusedWarning(page, owner);
  assert.match(await installed(page), PINNED_MAJOR);
  await sameSessionStaysRefused(page, owner, hub, device);

  await listsAccount(owner, 'amazon-bedrock');
  await connectAccount(owner, 'amazon-bedrock', KEY);
  await owner.evaluate(() => {
    const { notices } = document.querySelector('slicc-app').model;
    for (const notice of notices.list()) notices.dismiss(notice.id);
    const { agent } = document.querySelector('slicc-app').model;
    document.querySelector('slicc-app').show('chat');
    void agent.send(agent.active(), 'List root’s home');
  });
  const [asked] = await owner.within(5 * 60 * 1000, () => {
    const list = document.querySelector('slicc-app').model.approvals.list();
    return list.length ? list : null;
  });
  assert.equal(asked.kind, 'sudo');
  assert.equal(asked.command, '/usr/bin/ls -la /root');
  assert.equal(asked.requester.kind, 'agent');
  assert.match(asked.requester.agentId, /\bcone\b/);
  await owner.until(
    new Function(
      'id',
      `const list = document.querySelector('slicc-app').model.approvals.list();
      if (!list.some((item) => item.id === id)) return true;
      (${find})('slicc-approvals')?.shadowRoot?.querySelector('dialog[data-approval="' + id + '"] [data-action="deny"]')?.click();
      return false;`
    ),
    asked.id
  );
  await owner.within(5 * 60 * 1000, () => {
    const { agent } = document.querySelector('slicc-app').model;
    const id = agent.active();
    return !agent.busy(id) && JSON.stringify(agent.messages(id)).includes('left /root alone');
  });
  assert.match(
    await owner.evaluate(() => {
      const { agent } = document.querySelector('slicc-app').model;
      return JSON.stringify(agent.messages(agent.active()));
    }),
    /approval denied/
  );
}

export async function ownerUpgrades(t, version, { before, after: upgraded }) {
  const paired = await pair(t, { owner: fixture(version) });
  const { owner, page } = paired;
  assert.equal(await installed(owner), version);
  await before(owner);
  await refusedOwner(paired);
  for (const [path, body] of Object.entries(PINNED_AGENT)) owners.overrides.set(path, body);
  await owner.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

  await owner
    .within(
      20 * 60 * 1000,
      () => document.querySelector('slicc-app').model.updates.get('agent')?.state === 'ready'
    )
    .catch(async (error) => {
      throw new Error(
        `the owner never got the newer agent ready: ${error.message}\n${await agentState(owner)}`
      );
    });
  await owner.evaluate(() =>
    document.querySelector('slicc-app').model.updates.act('agent', 'restart-agent')
  );
  await owner.within(
    5 * 60 * 1000,
    () => document.querySelector('slicc-app').model.updates.get('agent')?.state === 'current'
  );
  await booting({ owner, follower: page }, 'owner', 'reload after the upgrade', async () => {
    await owner.reload();
    await ready(owner);
  });
  await agentUp(owner, { label: 'owner agent after the upgrade' });
  assert.match(await installed(owner), PINNED_MAJOR);
  await upgraded(owner);
  await followsAgain(page, 'after it upgraded', 5 * 60 * 1000);
  const log = await page.evaluate(integrityLog);
  if (log) t.diagnostic(`follower integrity log:\n${log}`);
}

export async function oldFollower(t, version) {
  const { hub, owner, page, device } = await pair(t, { follower: fixture(version) });
  assert.match(await installed(owner), PINNED_MAJOR);
  await refusedWarning(page, owner);
  assert.equal(await installed(page), version);
  await sameSessionStaysRefused(page, owner, hub, device);

  await listsAccount(owner, 'amazon-bedrock');
  await connectAccount(owner, 'amazon-bedrock', KEY);
  await owner.evaluate(() => {
    const { notices } = document.querySelector('slicc-app').model;
    for (const notice of notices.list()) notices.dismiss(notice.id);
    const { agent } = document.querySelector('slicc-app').model;
    document.querySelector('slicc-app').show('chat');
    void agent.send(agent.active(), 'Are you there?');
  });
  await owner.within(5 * 60 * 1000, () => {
    const { agent } = document.querySelector('slicc-app').model;
    const id = agent.active();
    return !agent.busy(id) && JSON.stringify(agent.messages(id)).includes('Owner still here.');
  });
  assert.deepEqual(owner.errors, []);

  for (const [path, body] of Object.entries(PINNED_AGENT)) followers.overrides.set(path, body);
  await page.reload();
  await followsAgain(page, 'once it took the pinned agent', 5 * 60 * 1000);
  assert.match(await installed(page), PINNED_MAJOR);
}
