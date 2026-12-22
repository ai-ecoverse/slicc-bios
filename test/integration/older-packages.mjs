import { readFileSync } from 'node:fs';

const source = (file) =>
  readFileSync(new URL(`../../src/packages/${file}`, import.meta.url), 'utf8');

const FILES = ['package.json', 'package-lock.json', 'pnpm-lock.yaml'];

const locked = JSON.parse(source('package-lock.json')).packages;

export const bash = 'node_modules/@ai-ecoverse/wasm-bash';
export const coreutils = 'node_modules/@ai-ecoverse/wasm-coreutils';

export const SHIPPED = locked[bash].version;
export const OLDER_BASH = '5.3.0-13';
export const SHIPPED_COREUTILS = locked[coreutils].version;
export const OLDER_COREUTILS = '9.12.0-18';

export const BASH_PINS = [
  [SHIPPED, OLDER_BASH],
  [
    locked[bash].integrity,
    'sha512-pusddMmR2Y7k1fSDtF8vCNzPcpe4LCPEvwPhsxhnx9V7NmMcdudBvPE1nKLzetnqNQtXLjVaMNvKPxzrLO9KGw==',
  ],
];

const pnpm = locked['node_modules/@ai-ecoverse/wasi-pnpm'];
export const SHIPPED_PNPM = pnpm.version;

export const PNPM_PINS = [
  [SHIPPED_PNPM, '12.9.1-21'],
  [
    pnpm.integrity,
    'sha512-9UmGRnBXtZpRSH+9+X5LUeafqURymTnP0OZuN3h3Tf4bdin6H103zYnvMjiXm9I7XKi0CcfHlDOtLeHwxDTtnQ==',
  ],
];

export const COREUTILS_PINS = [
  [SHIPPED_COREUTILS, OLDER_COREUTILS],
  [
    locked[coreutils].integrity,
    'sha512-ji6CAW17/0JUZSqtvPQ0i4s4pQpkWjnjzU80XRktKllSLGSz/GkAXcAeLWvLi/pP99cXrHnB9fBDEeqUyvuSlQ==',
  ],
];

export function deployed(overrides, pins = []) {
  for (const file of FILES) {
    const pinned = pins.reduce((data, [from, to]) => data.replaceAll(from, to), source(file));
    if (pins.length) overrides.set(`/packages/${file}`, pinned);
    else overrides.delete(`/packages/${file}`);
  }
}
