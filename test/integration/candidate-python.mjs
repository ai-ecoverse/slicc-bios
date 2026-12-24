export const STEPS = {
  version:
    'python3 --version; python3 -c "import sys, ssl, sqlite3; print(sys.version.split()[0], ssl.OPENSSL_VERSION, sqlite3.sqlite_version)"',
  'python3 -X dev': "python3 -X dev -c 'print(1)'",
  'python3 -X faulthandler':
    "python3 -X faulthandler -c 'import faulthandler; print(faulthandler.is_enabled())'",
  'PYTHONFAULTHANDLER=1':
    "PYTHONFAULTHANDLER=1 python3 -c 'import faulthandler; print(faulthandler.is_enabled())'",
  'faulthandler.register':
    'python3 -c \'import faulthandler, signal, os, time; faulthandler.register(signal.SIGUSR1); os.kill(os.getpid(), signal.SIGUSR1); time.sleep(0.2); print("registered")\'',
  'the fork build with -X dev':
    'PYTHON_FORK=true python3 -X dev -c \'import os; pid = os.fork(); os._exit(3) if pid == 0 else print("child", os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))\'',
  subprocess:
    'python3 -c \'import subprocess; print(subprocess.run(["echo", "sub"], capture_output=True, text=True).stdout.strip())\'',
  https:
    'python3 -c \'import urllib.request; r = urllib.request.urlopen("https://pypi.org/simple/six/"); print(r.status, b"six-1.17.0" in r.read())\'',
  'https through http.client':
    'python3 -c \'import urllib.request, json; r = urllib.request.urlopen("https://registry.npmjs.org/is-odd/3.0.1"); print(r.status, json.load(r)["version"])\'',
  venv: 'rm -rf venv && python3 -m venv venv && venv/bin/python -c "import sys; print(sys.prefix, sys.prefix != sys.base_prefix)"',
  'pip install pytest in it':
    '. venv/bin/activate && pip install -q --disable-pip-version-check pytest && python -c "import pytest; print(pytest.__version__)"',
  'pytest, one passes and one fails':
    'mkdir -p suite && printf \'def test_right():\\n    assert 1 + 1 == 2\\n\\n\\ndef test_wrong():\\n    assert 1 + 1 == 3\\n\' > suite/test_two.py; . venv/bin/activate; pytest suite; echo "pytest exit $?"',
  'pytest, only the passing one':
    '. venv/bin/activate; python -m pytest -q suite -k right; echo "pytest exit $?"',
};

const RIGHT = {
  'python3 -X dev': /^1$/m,
  'python3 -X faulthandler': /^True$/m,
  'PYTHONFAULTHANDLER=1': /^True$/m,
  'faulthandler.register': /^registered$/m,
  'the fork build with -X dev': /^child 3$/m,
  subprocess: /^sub$/m,
  https: /^200 True$/m,
  'https through http.client': /^200 3\.0\.1$/m,
  venv: /venv True$/m,
  'pip install pytest in it': /^\d+\.\d+/m,
  'pytest, one passes and one fails': /1 failed, 1 passed[\s\S]*pytest exit 1$/m,
  'pytest, only the passing one': /1 passed[\s\S]*pytest exit 0$/m,
};

export const wrong = (seen) =>
  Object.entries(RIGHT)
    .filter(([name, pattern]) => !pattern.test(seen[name] ?? ''))
    .map(([name]) => name);

export async function sh(page, script, { cwd = '/home' } = {}) {
  await page.evaluate(
    ([script, cwd]) => {
      window.candidateRan = undefined;
      globalThis
        .sliccKernelClient()
        .then((client) => client.run(['bash', '-c', script], { cwd }))
        .then(
          ({ status, stdout, stderr }) => ({ status, out: `${stdout}${stderr}`.trim() }),
          (error) => ({ status: null, out: error.message })
        )
        .then((ran) => {
          window.candidateRan = ran;
        });
    },
    [script, cwd]
  );
  return page
    .within(6 * 60 * 1000, () => window.candidateRan)
    .catch((error) => ({ status: null, out: `never finished: ${error.message}` }));
}

export async function session(page, what) {
  const seen = {};
  for (const [name, script] of Object.entries(STEPS)) {
    const started = Date.now();
    const { status, out } = await sh(page, script);
    seen[name] = out;
    console.log(
      `candidate: ${what} | ${name} | ${status} | ${((Date.now() - started) / 1000).toFixed(1)} s | ${out.replace(/\s+/g, ' ').slice(-300)}`
    );
  }
  return seen;
}
