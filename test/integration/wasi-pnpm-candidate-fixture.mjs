import assert from 'node:assert/strict';
import { CANDIDATE, PINS, PUBLISHED } from './candidate.mjs';
import { runAs } from './run-as.mjs';

export { CANDIDATE, PINS, PUBLISHED };
export const PNPM = 'node_modules/@ai-ecoverse/wasi-pnpm';
export const DEBUG = '() => { globalThis.sliccKernelDebug = true; }';
export const NO_TOOLS = '() => { globalThis.sliccTools = false; }';
export const PROMPTS = ['slicc:/home# ', 'slicc:/home$ '];

export async function sh(page, line, user = 'root', cwd = '/home') {
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  const { status, out } = await page.evaluate(
    async ([line, options]) => {
      globalThis.candidateClient ??= await globalThis.sliccKernelClient();
      const { status, stdout, stderr } = await globalThis.candidateClient.run(
        ['bash', '-c', line],
        options
      );
      return { status, out: `${stdout}${stderr}`.trim() };
    },
    [line, runAs(user, cwd)]
  );
  assert.equal(status, 0, `${user} in ${cwd}: ${line}\n${out}`);
  return out;
}

export const bios = (page) =>
  page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.updates.list()
      .find((item) => item.id === 'bios')
  );

export async function ended(page, states, what) {
  await page
    .within(
      5 * 60 * 1000,
      (states) =>
        states.includes(
          document
            .querySelector('slicc-app')
            .model.updates.list()
            .find((item) => item.id === 'bios')?.state
        ),
      states
    )
    .catch(async (error) => {
      throw new Error(`${what} never ended: ${JSON.stringify(await bios(page))} ${error}`);
    });
  return bios(page);
}

export const real = (errors) => errors.filter((error) => !/Transition was skipped/.test(error));
