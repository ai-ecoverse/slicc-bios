export const consoleJoins = (host, marker) => [
  `next=%252F%252F${host}/join/C${marker}`,
  `see &#47${host}/join/E${marker}`,
  `\\57${host}\\57join\\57R${marker}`,
];

const capabilities = {
  'www.sliccy.ai': (m) =>
    `<p>Payload URL https://www.sliccy.ai/webhook/W${m}</p><p>wss://www.sliccy.ai/controller/C${m}</p>`,
  'seven.sliccy.ai': (m) => `<a href="https://seven.sliccy.ai/#slicc-pair=1.P${m}.fp">pair</a>`,
  'vault.sliccy.ai': (m) =>
    `<p>https://vault.sliccy.ai./V${m}</p><p>https://user:U${m}@vault.sliccy.ai/</p>`,
};

export const carrierPages = {
  capability: (host, m) =>
    [
      '<title>capability</title>',
      `<a href="https://${host}/join/J${m}">join</a>`,
      capabilities[host]?.(m) ?? '',
      `<p>see \`${host}/join/B${m}\` or *${host}/join/S${m}*</p>`,
    ].join('\n'),
  newline: (host, m) => `<title>newline</title><pre>Join:\n${host}/join/N${m}</pre>`,
  wrapped: (host, m) =>
    `<title>wrapped</title><p>__${host}/join/U${m}__ 加入${host}/join/K${m} Join here...${host}/join/D${m} __${host}/webhook/H${m}__ <a href="/go?next=%2F%2F${host}%2Fjoin%2FE${m}">next</a></p>`,
  escaped: (host, m) =>
    `<title>escaped</title><script>window.state = "https:\\u002F\\u002F${host}\\u002Fjoin\\u002FJ${m}"; window.other = "\\x2f${host}\\x2fjoin\\x2fX${m}";</script>`,
  encoded: (host, m) => {
    const lookalikes =
      host === 'sliccy.ai' ? '' : `evil%2ewww.sliccy.ai/7/?k=P${m} evil&#46;www.sliccy.ai/7/ `;
    return `<title>encoded</title><p>${lookalikes}https://${host}/join/Q${m}.</p><p>https://example.com/?next=%252F%252F${host}/join/W${m} see &#47${host}/join/Y${m} \\57${host}\\57join\\57O${m}</p><script>for (const value of ${JSON.stringify(consoleJoins(host, m))}) console.log(value)</script>`;
  },
  entitydot: (host, m) => {
    const links = ['&#46;', '&#x2e;'].flatMap((dot) => {
      const name = host.replace('.', dot);
      return [`${name}/7/`, `${name}/join/J${m}`];
    });
    return `<title>entitydot</title><script>window.links = ${JSON.stringify(links)};</script>`;
  },
  dotted: (host, m) =>
    `<title>dotted</title><p>${host}/join/A${m}/../../ and https://${host}/join/B${m}/../../7/</p><script>console.log("https://${host}/join/C${m}/../../7/")</script>`,
};
