import { after } from 'node:test';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { protocol } from './guard-state-fixture.mjs';

const pages = catalog.protectedOrigins;
export const guarded = ['seven.sliccy.ai', 'www.sliccy.ai', 'main--seven.sliccy.ai'];
const own = pages.zones ? [] : guarded.map((host) => `https://${host}`);
catalog.protectedOrigins = {
  ...pages,
  domains: [],
  zones: [{ domain: 'sliccy.ai', unprotectedLabels: ['get', 'mcpcat', 'echo', 'lease-pilot'] }],
  hosts: ['vault.sliccy.ai'],
};
after(() => {
  catalog.protectedOrigins = pages;
});
const { guardProtected } = await import('../../src/seed/guard.js?zones');

export const zoneProtocol = (t) => protocol(t, (raw) => guardProtected(raw, own));
