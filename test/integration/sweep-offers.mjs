import assert from 'node:assert/strict';

export function snapshot(fetcher) {
  const seen = new Map();
  const fetch = async (url, init) => {
    if (!seen.has(url)) {
      const pending = fetcher(url, init).then(async (response) => ({
        status: response.status,
        body: await response.text(),
      }));
      seen.set(url, pending);
      pending.catch(() => seen.delete(url));
    }
    const { status, body } = await seen.get(url);
    return new Response(body, { status });
  };
  const serve = async (registry) => {
    const missing = [];
    for (const [url, pending] of seen) {
      const answer = await pending.catch(() => null);
      if (answer?.status === 404) missing.push(url);
      else if (answer?.status === 200) registry.docs.set(url, answer.body);
    }
    registry.missing = missing.length
      ? new RegExp(`^(?:${missing.map((url) => RegExp.escape(url)).join('|')})$`)
      : null;
    return missing;
  };
  return { fetch, serve };
}

export function atOffers(base, found) {
  for (const { name, version } of base)
    assert.equal(found[name]?.version, version, `${name} in OPFS: ${JSON.stringify(found[name])}`);
}
