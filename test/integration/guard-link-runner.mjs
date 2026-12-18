import { run as execute } from '@ai-ecoverse/slicc-browsers/guard-runner';
import { traceJarReads } from './guard-jar-reads.mjs';
import { requireLinkPair } from './guard-link-launch.mjs';

export function run(vectors, { jarReads, ...options }) {
  return execute(vectors, {
    ...options,
    async clientFactory(configuration) {
      const bundle = await options.clientFactory(configuration);
      try {
        const live = requireLinkPair(bundle, Boolean(bundle.disposableBrowser));
        if (!(await live())) throw new Error('link fixture: launch pair is no longer live');
      } catch (error) {
        await bundle.close();
        await bundle.disposableBrowser?.retire();
        throw error;
      }
      const unguarded =
        jarReads && configuration.vector.id === 'C10.cookie-plant'
          ? traceJarReads(bundle.unguarded, jarReads)
          : bundle.unguarded;
      return { ...bundle, unguarded };
    },
  });
}
