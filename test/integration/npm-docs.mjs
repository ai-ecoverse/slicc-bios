import { mutable } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';

export function undeprecated(text) {
  if (!text.includes('"deprecated"')) return text;
  const doc = JSON.parse(text);
  delete doc.deprecated;
  for (const release of Object.values(doc.versions ?? {})) delete release.deprecated;
  return JSON.stringify(doc);
}

export const withoutDeprecations =
  (send) =>
  async (...args) => {
    const response = await send(...args);
    const url = String(args[0]?.url ?? args[0]);
    if (!response.ok || !mutable(url)) return response;
    const headers = new Headers(response.headers);
    for (const name of ['content-encoding', 'content-length']) headers.delete(name);
    return new Response(undeprecated(await response.text()), { status: response.status, headers });
  };

const NOTE = 'Everything old is deprecated.';

export const everythingOldDeprecated =
  (send) =>
  async (...args) => {
    const response = await send(...args);
    const url = String(args[0]?.url ?? args[0]);
    if (!response.ok || !mutable(url) || url.includes('/-/')) return response;
    const doc = await response.json();
    const latest = doc['dist-tags']?.latest;
    for (const [version, release] of Object.entries(doc.versions ?? {}))
      if (version !== latest) release.deprecated = NOTE;
    if (doc.version && !url.endsWith('/latest')) doc.deprecated = NOTE;
    console.log(`probe: deprecated ${url}`);
    return Response.json(doc);
  };
