import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after } from 'node:test';
import { launch } from './chrome.mjs';
import { eventFrame, fakeLlm } from './fake-llm.mjs';

export const KEY = 'dummy-bedrock-key-0000';
export const HARBOR = 'dummy-harbor-value-0123456789';
export const HARBOR_SEALED = 'fnox_proxy_00000000000000000000beef';
export const HOME_KB = '/home/cone/kb';
export const FOLDER_KB = '/mnt/picked/wiki';
export const FILED = 'Filed one concept.';
const HELD_MS = 5 * 60 * 1000;
const BEDROCK = 'https://bedrock-runtime.us-west-2.amazonaws.com/';

export const keyOf = (root) => createHash('sha256').update(root).digest('hex').slice(0, 10);

export const WRITES = [
  'id -un',
  'id -Gn',
  'printenv HARBOR_TOKEN | wc -c',
  'curl -sS http://example.test/',
  'echo x | tee /mnt/picked/planted.md',
  'echo x | tee /home/cone/planted.md',
  'echo new > new.md',
].join('; ');

const stop = (stopReason) => [
  eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
  eventFrame('messageStop', { stopReason }),
  eventFrame('metadata', {
    usage: { inputTokens: 3, outputTokens: 5, totalTokens: 8 },
    metrics: { latencyMs: 1 },
  }),
];

const text = (said) =>
  Buffer.concat([
    eventFrame('messageStart', { role: 'assistant' }),
    eventFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text: said } }),
    ...stop('end_turn'),
  ]);

const bash = (toolUseId, command) =>
  Buffer.concat([
    eventFrame('messageStart', { role: 'assistant' }),
    eventFrame('contentBlockStart', {
      contentBlockIndex: 0,
      start: { toolUse: { toolUseId, name: 'bash' } },
    }),
    eventFrame('contentBlockDelta', {
      contentBlockIndex: 0,
      delta: { toolUse: { input: JSON.stringify({ command }) } },
    }),
    ...stop('tool_use'),
  ]);

const dreams = new Map(
  [HOME_KB, FOLDER_KB].map((root) => [
    root,
    { read: null, wrote: Promise.withResolvers(), finish: Promise.withResolvers() },
  ])
);

const late = (what) =>
  new Promise((_, reject) => {
    setTimeout(
      () => reject(new Error(`${what} didn't happen within ${HELD_MS / 60_000} min`)),
      HELD_MS
    ).unref();
  });

export async function dreamt(root) {
  const { wrote } = dreams.get(root);
  const output = await Promise.race([wrote.promise, late(`the dream over ${root} writing`)]);
  return { read: dreams.get(root).read, output };
}

export const finish = (root) => dreams.get(root).finish.resolve();

async function answer(body) {
  const { messages = [] } = JSON.parse(body.toString());
  const content = messages.at(-1)?.content ?? [];
  const result = content.find((item) => item.toolResult)?.toolResult;
  const said = content.map((item) => item.text ?? '').join(' ');
  if (!result) {
    const root = [...dreams.keys()].find((root) => said.includes(`is a copy of ${root},`));
    return root ? bash(`read ${root}`.replace(/\W/g, '-'), 'cat old.md') : text('Done.');
  }
  const output = result.content.map((item) => item.text ?? '').join('');
  for (const [root, dream] of dreams) {
    const id = root.replace(/\W/g, '-');
    if (result.toolUseId === `read-${id}`) {
      dream.read = output;
      return bash(`write-${id}`, WRITES);
    }
    if (result.toolUseId !== `write-${id}`) continue;
    dream.wrote.resolve(output);
    await Promise.race([dream.finish.promise, late(`the test's leave for ${root} to finish`)]);
    return text(FILED);
  }
  return text('Done.');
}

export const chrome = await launch({ intercept: [], agent: true, timeout: 60000 });

const BUILT = 'https://registry.npmjs.org/@ai-ecoverse/slicc-agent/-/slicc-agent-10.99.0.tgz';
const built = await readFile(new URL('./fixtures/agent-probe/agent.tgz', import.meta.url));

const llm = await fakeLlm(chrome.cdp, {
  hosts: [BEDROCK, BUILT],
  answer: async (request, body) =>
    request.url === BUILT
      ? { status: 200, headers: [['content-type', 'application/octet-stream']], body: built }
      : {
          status: 200,
          headers: [['content-type', 'application/vnd.amazon.eventstream']],
          body: await answer(body),
        },
});

after(async () => {
  await llm.close();
  await chrome.close();
});

export const helpers = () => {
  globalThis.sliccKernelDebug = true;
  window.asked = [];
  window.showDirectoryPicker = async () => {
    const root = await navigator.storage.getDirectory();
    const tmp = await root.getDirectoryHandle('tmp', { create: true });
    return tmp.getDirectoryHandle('picked', { create: true });
  };
  window.sh = async (command, options = {}) => {
    window.rootClient ??= await globalThis.sliccKernelClient();
    const argv = ['bash', '-c', command];
    const { status, stdout, stderr } = await window.rootClient.run(argv, { cwd: '/', ...options });
    return { status, stdout, stderr };
  };
  window.shAs = async (user, agentId, command) => {
    const client = await globalThis.sliccAgentSource().client({ user, agentId });
    try {
      const { status, stdout, stderr } = await client.run(['bash', '-c', command], { cwd: '/' });
      return { status, stdout, stderr };
    } finally {
      await client.close();
    }
  };
  window.readsAs = async (agentId, path) => {
    const client = await globalThis.sliccAgentSource().client({ user: 'cone', agentId });
    try {
      const text = await client.fs.readText(path);
      const ran = await client.run(['id', '-u'], { cwd: '/' }).then(
        ({ stdout }) => stdout,
        (error) => `${error.code} ${error.message}`
      );
      return { text, ran };
    } finally {
      await client.close();
    }
  };
  window.groupsOf = async (user) =>
    (await globalThis.sliccAgentSource().groups.list())
      .filter((group) => group.members.includes(user))
      .map((group) => group.name)
      .sort();
};
