import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after } from 'node:test';
import { launch } from './chrome.mjs';

export const chrome = await launch({ tools: false });

after(() => chrome.close());

export const current = await readFile(new URL('../../src/sw.js', import.meta.url), 'utf8');

export const SIZE = 64 * 1024 * 1024;

let bump = 0;

const INSTALL = '.then(() => self.skipWaiting())';

export function waitingWorker() {
  assert.ok(current.includes(INSTALL));
  bump += 1;
  chrome.overrides.set(
    '/sw.js',
    current.replace(INSTALL, '').replace('const own = ', `const own =${' '.repeat(bump)} `)
  );
}

export function bumpWorker() {
  bump += 1;
  chrome.overrides.set(
    '/sw.js',
    current.replace('const own = ', `const own =${' '.repeat(bump)} `)
  );
}

const ACTIVATE = "data?.activate === 'now'";

export function stayingWorker() {
  assert.ok(current.includes(INSTALL) && current.includes(ACTIVATE));
  bump += 1;
  chrome.overrides.set(
    '/sw.js',
    current
      .replace(INSTALL, '')
      .replace(ACTIVATE, "data?.activate === 'never'")
      .replace('const own = ', `const own =${' '.repeat(bump)} `)
  );
}

export const settled = (page) =>
  page.within(5 * 60 * 1000, () => document.querySelector('slicc-app').model.updates.ready());

export const hold = (page) =>
  page.evaluate(async () => {
    const reader = (await fetch('/os/held.bin?token=<b>s3cret</b>#frag')).body.getReader();
    window.heldBytes = (await reader.read()).value.byteLength;
    window.heldReader = reader;
  });

export const update = (page) =>
  page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    await registration.update();
    return (registration.installing ?? registration.waiting)?.state ?? null;
  });

export const workers = (page) =>
  page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return {
      active: registration.active?.state ?? null,
      waiting: registration.waiting?.state ?? null,
      installing: registration.installing?.state ?? null,
    };
  });

export const fixture = new URL('fixtures/sse-fixture/', import.meta.url);
