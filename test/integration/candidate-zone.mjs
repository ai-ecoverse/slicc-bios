export const HERE = 'Asia/Tokyo';
export const WANTED = ['JST', 'JST', 'CET', 'UTC', 'JST', 'JST', 'JST', 'JST'];
export const NAMES = [
  'printf',
  'printf without TZ',
  'printf with TZ=Europe/Berlin',
  'printf with TZ=UTC',
  'the prompt’s \\D{%Z}',
  'history',
  'a bash script',
  'date',
];
const print = `printf "%(%Z)T" 86400`;
export const SCRIPT = [
  `${print}; echo`,
  `env -u TZ bash -c '${print}'; echo`,
  `TZ=Europe/Berlin bash -c '${print}'; echo`,
  `TZ=UTC bash -c '${print}'; echo`,
  `P='\\D{%Z}'; echo "\${P@P}"`,
  `set -o history; HISTTIMEFORMAT='%Z@'; history -s zone-probe; history 1 | sed 's/@.*//; s/.* //'`,
  `printf '%s\\n' '#!/bin/bash' '${print}' > ~/zone.sh; bash ~/zone.sh; echo; rm ~/zone.sh`,
  'date +%Z',
].join('\n');

export const said = (lines) =>
  lines.map((line, index) => `  ${NAMES[index] ?? '?'}: ${line}`).join('\n');
