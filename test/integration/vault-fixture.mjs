import { createRequire } from 'node:module';
import { after } from 'node:test';
import { launch } from './chrome.mjs';
import { CLI } from './cli.mjs';
import { startFakeVault } from './fake-vault.mjs';

export const fake = await startFakeVault({
  locked: true,
  secrets: ['HARBOR_API_KEY', 'TIDE_STATION_TOKEN'],
});

export const chrome = await launch({ vault: false });

after(() => {
  chrome.close();
  fake.close();
});

export const override = (origin) =>
  `() => { if (location.origin === ${JSON.stringify(new URL(chrome.url).origin)}) { localStorage.setItem('slicc-os.vault-origin', ${JSON.stringify(origin)}); globalThis.sliccValueEntry = false; } }`;

export async function logged(check) {
  for (let tries = 0; tries < 100 && !check(); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return check();
}

export const cli = CLI;

export const native = (() => {
  const target = {
    'darwin arm64': 'darwin-arm64',
    'darwin x64': 'darwin-amd64',
    'linux arm64': 'linux-arm64',
    'linux x64': 'linux-amd64',
  }[`${process.platform} ${process.arch}`];
  try {
    return createRequire(import.meta.url).resolve(`@ai-ecoverse/slicc-${target}/bin/slicc`);
  } catch {
    return cli;
  }
})();
