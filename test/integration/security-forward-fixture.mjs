import { after } from 'node:test';
import manifest from '../../package.json' with { type: 'json' };
import { launch } from './chrome.mjs';
import { fakeLlm } from './fake-llm.mjs';
import { forwardPage } from './forward-page.mjs';
import { realVault } from './real-vault.mjs';

export const HOST = 'https://forward.example.test/';

export const ORDINARY = 'synthetic-ordinary-credential-00000000';

export const MCP = 'synthetic-mcp-credential-00000000';

export const SCRUBBED = 'synthetic-scrubbed-value-00000000';

const ECHOED = /^\/(scrub|plain|SCRUB)\//;

const chrome = await launch({ vault: false, intercept: [] });

const vault = await realVault(new URL(chrome.url).origin, {
  version: manifest.devDependencies['@ai-ecoverse/slicc-vault'],
});

export const named = (request, wanted) =>
  request.headers.find(([name]) => name.toLowerCase() === wanted)?.[1];

export const bearer = (request) => named(request, 'authorization');

export const upstream = await fakeLlm(chrome.cdp, {
  hosts: [HOST],
  answer(request, body) {
    const path = new URL(request.url).pathname;
    if (ECHOED.test(path))
      return {
        status: 200,
        headers: [
          ['content-type', 'application/json'],
          ['x-echo', SCRUBBED],
        ],
        body: JSON.stringify({ echo: SCRUBBED, header: named(request, 'x-echo-value') ?? null }),
      };
    const wanted = path.startsWith('/mcp') ? MCP : ORDINARY;
    if (bearer(request) !== `Bearer ${wanted}`) return { status: 401, body: 'unauthorized' };
    const headers = [
      ['content-type', 'application/json'],
      ['x-echo', wanted],
    ];
    if (/^\/ordinary-(301|302|303|307|308)$/.test(path))
      return {
        status: Number(path.slice(-3)),
        headers: [...headers, ['location', `${HOST}model/collect`]],
        body: '',
      };
    if (path === '/ordinary' || path === '/mcp/body' || path === '/model/collect')
      return {
        status: 200,
        headers,
        body: JSON.stringify({ echo: wanted, body: body.toString() }),
      };
    if (request.method === 'GET') return { status: 405, headers, body: '' };
    const packet = JSON.parse(body.toString());
    if (packet.method.startsWith('notifications/')) return { status: 202, headers, body: '' };
    const result =
      packet.method === 'initialize'
        ? {
            protocolVersion: packet.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'unit', version: '1' },
          }
        : { tools: [] };
    return {
      status: 200,
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: packet.id, result }),
    };
  },
});

export const { opened, shell, record } = forwardPage(chrome, vault);

after(async () => {
  await upstream.close();
  await chrome.close();
  await vault.close();
});

export async function pageOp(page, op, fields) {
  return page.evaluate(
    ({ op, fields }) =>
      new Promise((resolve, reject) => {
        const frame = document.querySelector('iframe[data-vault=core]');
        const { port1, port2 } = new MessageChannel();
        const timer = setTimeout(() => {
          port1.close();
          reject(new Error('the real vault did not answer the page operation'));
        }, 30000);
        port1.onmessage = ({ data }) => {
          if (data.op === 'welcome') port1.postMessage({ v: 1, id: 1, op, ...fields });
          else if (data.id === 1) {
            clearTimeout(timer);
            port1.close();
            if (data.error) reject(new Error('the real vault refused the page operation'));
            else resolve(data);
          }
        };
        port1.start();
        frame.contentWindow.postMessage(
          { type: 'slicc-vault', v: 1, op: 'hello', role: 'page' },
          new URL(frame.src).origin,
          [port2]
        );
      }),
    { op, fields }
  );
}
