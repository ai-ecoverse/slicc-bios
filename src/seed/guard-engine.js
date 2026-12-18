import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { loadEngine, protectedOrigins } from '@ai-ecoverse/slicc-browsers/protected.mjs';

await loadEngine();

export const guardOf = (own) =>
  protectedOrigins(catalog.protectedOrigins, [own ?? []].flat().filter(Boolean));

export const protectedDefault = (is, aux, origin) =>
  (aux?.isDefault === true || aux?.type === 'default') &&
  is.frame({ url: 'about:blank', contextOrigin: origin }, false);

const DOMAINS = new Set(catalog.commandScope.knownDomains);
const NEVER = new Set([
  ...catalog.commandScope.neverForward,
  ...`
    BackgroundService.* Memory.* PWA.* SystemInfo.* Browser.cancelDownload
    Browser.getGlobalPrivacyControl Browser.getHistogram Browser.getHistograms Browser.setContentsSize
    Network.clearBrowserCookies Network.loadNetworkResource Target.attachToBrowserTarget`
    .trim()
    .split(/\s+/),
]);

export const never = (method) => {
  const domain = method.split('.')[0];
  return (
    (method !== 'Slicc.action' && !DOMAINS.has(domain)) ||
    NEVER.has(method) ||
    NEVER.has(`${domain}.*`)
  );
};
