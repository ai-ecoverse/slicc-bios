import assert from 'node:assert/strict';
import set from '@ai-ecoverse/slicc-browsers/guard-vectors.json' with { type: 'json' };

import { traceJarReads } from './guard-jar-reads.mjs';
import { linkContexts, OWNER_EXIT } from './guard-link-contexts.mjs';
import { exclusiveRetire, requireLinkPair } from './guard-link-launch.mjs';
import { loadFixtureRunner } from './guard-runner-inputs.mjs';

assert.equal(set.setVersion, '1.60.0', 'recheck the link fixture patch when the runner changes');
const { run: execute } = await loadFixtureRunner('link');

export function run(vectors, { jarReads, ...options }) {
  const caps = options.capabilities;
  const contexts = Array.isArray(caps) ? caps.includes('browserContexts') : caps?.browserContexts;
  return execute(vectors, {
    ...options,
    linkContexts,
    async clientFactory(configuration) {
      const { vector } = configuration;
      const exclusiveLink =
        contexts === true && !vector.defaultContext && vector.id === 'X1.after-exit';
      const bundle = await options.clientFactory({ ...configuration, exclusiveLink });
      const linkPairLive = requireLinkPair(bundle, exclusiveLink);
      const retire = exclusiveLink ? exclusiveRetire(bundle) : undefined;
      const owned = (socket) =>
        retire
          ? new Proxy(socket, {
              get: (base, key) => (key === OWNER_EXIT ? retire : Reflect.get(base, key)),
            })
          : socket;
      const client = owned(bundle.client);
      const unguarded =
        jarReads && vector.id === 'C10.cookie-plant'
          ? traceJarReads(bundle.unguarded, jarReads)
          : owned(bundle.unguarded);
      return { ...bundle, client, unguarded, exclusiveLink, linkPairLive };
    },
  });
}
