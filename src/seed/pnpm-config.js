export const CONFIG = "minimumReleaseAgeExclude:\n  - '@ai-ecoverse/*'\n";
const SCRIPT = `f="$HOME/.config/pnpm/config.yaml"
[ -e "$f" ] || [ -L "$f" ] || { mkdir -p -- "\${f%/*}" && set -C && printf %s "$1" > "$f"; }`;

export async function seedPnpmConfig(kernel) {
  await kernel
    .run(['bash', '-c', SCRIPT, 'pnpm-config', CONFIG], { cwd: '/' })
    .then(({ status, stderr }) => {
      if (status) throw new Error(stderr?.trim() || `bash exited with ${status}`);
    })
    .catch((error) => console.warn(`pnpm config: ${error.message}`));
}
