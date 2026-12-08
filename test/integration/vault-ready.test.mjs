import assert from 'node:assert/strict';
import { test } from 'node:test';
import { vaultReady } from './bios.mjs';

const late = new Error('Timed out after 1000 ms waiting for a truthy result');

function seven(vault, frames) {
  return {
    probed: 0,
    within: () => Promise.reject(late),
    async evaluate(fn) {
      this.probed += 1;
      globalThis.document = {
        querySelector: (selector) =>
          selector === 'slicc-app' && vault ? { model: { vault } } : null,
        querySelectorAll: (selector) =>
          Array.from({ length: selector === 'iframe[data-vault="core"]' ? frames : 0 }),
      };
      try {
        return fn();
      } finally {
        delete globalThis.document;
      }
    },
  };
}

async function refusal(page) {
  const error = await vaultReady(page, { ms: 1000, log: () => {} }).then(
    () => assert.fail('the vault wait did not fail'),
    (error) => error
  );
  assert.equal(error.cause, late);
  return error.message;
}

test('the vault wait logs how long a ready vault took and asks the page nothing more', async () => {
  const lines = [];
  const page = seven(null, 0);
  page.within = async () => true;
  await vaultReady(page, { log: (line) => lines.push(line) });
  assert.deepEqual(lines, ['vault after 0 s: ready']);
  assert.equal(page.probed, 0);
});

test('a vault wait that times out says whether the page answered and whether seven has a vault port', async () => {
  const gone = seven(null, 0);
  gone.evaluate = () => Promise.reject(new Error('https://bb-x.sliccy.ai/os/ went away'));
  assert.equal(
    await refusal(gone),
    'vault after 0 s: not ready within 1 s: the page did not answer'
  );
  assert.equal(
    await refusal(seven(null, 0)),
    'vault after 0 s: not ready within 1 s: seven has no vault port; 0 core frames'
  );
});

test('a vault wait that times out names the page port’s state and keeps URLs, tokens and odd fields out', async () => {
  const createdAt = Date.now() - 270000;
  const vault = {
    availability: () => 'https://vault-preview.sliccy.ai/?token=abc',
    diagnostics: () => ({
      welcomed: 'yes',
      locked: 'https://vault-preview.sliccy.ai/',
      statusNull: false,
      capabilityKeys: ['forward', 'https://vault-preview.sliccy.ai/', 'token=abc', 'kernelOAuth'],
      version: 'https://vault-preview.sliccy.ai/1.27.0',
      createdAt,
      loads: '2',
      loadedAt: createdAt + 2000,
      helloAt: createdAt + 2400,
      welcomedAt: 'later',
    }),
  };
  const said = await refusal(seven(vault, 1));
  assert.equal(
    said,
    'vault after 0 s: not ready within 1 s: availability unknown; 1 core frame, loads unknown; page port 270 s old: loaded at 2 s, hello at 2 s, welcome never; not welcomed; status locked null, version unknown, capabilities forward kernelOAuth'
  );
  assert.doesNotMatch(said, /sliccy|token|https?:/);
});

test('a vault wait that times out without diagnostics still names the availability and the core frames', async () => {
  assert.equal(
    await refusal(seven({ availability: () => 'connecting' }, 2)),
    'vault after 0 s: not ready within 1 s: availability connecting; 2 core frames; no diagnostics'
  );
});
