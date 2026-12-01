import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import set from '@ai-ecoverse/slicc-browsers/guard-vectors.json' with { type: 'json' };
import { protectedOrigins } from '@ai-ecoverse/slicc-browsers/protected.mjs';

const matcher = protectedOrigins(catalog.protectedOrigins);
export const protectedHost = (host) => Boolean(host && matcher.url(`https://${host}/`));
export const protectedFixtureHosts = Object.values(set.targets)
  .map(({ host }) => host)
  .filter(protectedHost);

const local = {
  ordinary: 'ordinary.example.test',
  plain: 'ordinary.example.test',
  cross: 'cross.test',
  own: 'client.example.test',
  client: 'client.example.test',
  log: 'log.example.test',
};

export function fixtureTargets(origin) {
  const targets = Object.fromEntries(
    Object.entries(local).map(([name, host]) => [name, origin(host)])
  );
  for (const [name, { host, url }] of Object.entries(set.targets)) {
    if (host) targets[name] = origin(host);
    else if (url) targets[name] = url;
  }
  return targets;
}
