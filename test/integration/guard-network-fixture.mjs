import { fakeBrowser, ORDINARY } from './guard-fake.mjs';

export async function attached(t) {
  const browser = fakeBrowser(t);
  const target = browser.page('ordinary', ORDINARY);
  return { browser, target, session: await browser.attach('ordinary') };
}

export const cookie = (name, domain) => ({ name, value: `${name}-value`, domain, path: '/' });
