const digest = '(?:[a-f0-9]{64}|unknown)';
const version = '(?:\\d{1,10}\\.\\d{1,10}\\.\\d{1,10}(?:-(?:alpha|beta|rc)\\.\\d{1,10})?|unknown)';
const notes = [
  new RegExp(
    `^seed repair: \\./seven-host\\.js served=${digest} expected=${digest}(?: cause=(?:import-rejected|missing-exports))?$`
  ),
  new RegExp(`^seed repair: version installed=${version} expected=${version}$`),
  /^seed repair: \.\/(?:follow|follower|os)\.js cause=os-import-rejected error=[A-Za-z]{1,40} message=[\w ,.:;()…-]{0,120}$/,
];

export function seedRepairNotes(cdp, report) {
  return cdp.on(({ method, params }) => {
    if (
      method !== 'Runtime.consoleAPICalled' ||
      params.type !== 'warning' ||
      params.args.length !== 1
    )
      return;
    const line = params.args[0].value;
    if (typeof line === 'string' && notes.some((pattern) => pattern.test(line))) report(line);
  });
}
