const digest = '(?:[a-f0-9]{64}|unknown)';
const version = '(?:\\d{1,10}\\.\\d{1,10}\\.\\d{1,10}(?:-(?:alpha|beta|rc)\\.\\d{1,10})?|unknown)';
const note = (name, value) =>
  new RegExp(`^seed repair: ${name} installed=${value} expected=${value}$`);
const notes = [note('/seed/(?:seven-host|guard)\\.js', digest), note('version', version)];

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
