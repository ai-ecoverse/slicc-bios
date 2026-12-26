import os, sys, signal, subprocess, threading, time, socket, select, tempfile, errno
SLEEP = [sys.executable, '-c', 'import time; time.sleep(60)']
def main():
    def show(name, fn):
        try: r = repr(fn())
        except BaseException as e: r = type(e).__name__ + ' ' + str(e)[:150]
        print(f'{name} | {r}', flush=True)
    def zombie(code='pass'):
        p = subprocess.Popen(['sleep', '0.1']); time.sleep(1.5); return p
    for sig in (0, 15, 9):
        p = zombie(); show(f'zombie Popen os.kill {sig}', lambda: os.kill(p.pid, sig))
        r = []
        def inthread():
            try: r.append(os.kill(p.pid, sig))
            except Exception as e: r.append(repr(e))
        t = threading.Thread(target=inthread); t.start(); t.join(); show(f'zombie from a thread {sig}', lambda: r)
        show('  wait', p.wait); show(f'after wait os.kill {sig}', lambda: os.kill(p.pid, sig))
    pid = os.posix_spawnp('sleep', ['sleep', '0.1'], os.environ); time.sleep(1.5)
    for sig in (0, 15, 9): show(f'zombie posix_spawn os.kill {sig}', lambda: os.kill(pid, sig))
    show('  waitpid', lambda: os.waitpid(pid, 0)[1]); show('after waitpid os.kill 0', lambda: os.kill(pid, 0))
    show('waitpid again', lambda: os.waitpid(pid, 0))
    show('waitpid(-1) no children', lambda: os.waitpid(-1, os.WNOHANG))
    p = subprocess.Popen(['sleep', '30'])
    show('waitpid(-1, WNOHANG) running', lambda: os.waitpid(-1, os.WNOHANG))
    show('waitpid(pid, WNOHANG) running', lambda: os.waitpid(p.pid, os.WNOHANG))
    show('poll running', p.poll); show('os.kill 0 running', lambda: os.kill(p.pid, 0))
    show('send_signal', lambda: p.send_signal(signal.SIGTERM)); show('  wait', lambda: p.wait(20))
    for m in ('terminate', 'kill'):
        p = subprocess.Popen(['sleep', '30']); time.sleep(.3); show(m, getattr(p, m)); show('  wait', lambda: p.wait(20)); show('  again', getattr(p, m))
    def killown():
        p = subprocess.Popen(['sleep', '30']); time.sleep(.3); return os.kill(p.pid, 15), p.wait(20)
    show('os.kill own SIGTERM', killown)
    def anychild():
        p = subprocess.Popen(['sleep', '0.2']); a = os.waitpid(-1, 0); return a[0] == p.pid, a[1]
    show('waitpid(-1) blocking', anychild)
    def two():
        a = subprocess.Popen(['sleep', '0.1']); b = subprocess.Popen(['sleep', '30']); time.sleep(1.5)
        x = os.waitpid(-1, os.WNOHANG); y = os.waitpid(-1, os.WNOHANG); b.kill(); return x[0] == a.pid, y, b.wait(20)
    show('waitpid(-1, WNOHANG) one ended one running', two)
    show('run timeout', lambda: subprocess.run(['sleep', '30'], timeout=1))
    show('run timeout python', lambda: subprocess.run(SLEEP, timeout=4) )
    show('run capture', lambda: subprocess.run(['bash', '-c', 'cat; echo err >&2; exit 3'], input=b'x' * 200000, capture_output=True).returncode)
    show('check_output', lambda: subprocess.check_output('echo a | tr a b', shell=True))
    show('missing command', lambda: subprocess.run(['nope-nope']))
    ev = threading.Event(); t = threading.Thread(target=ev.wait); t.start()
    show('pthread_kill 0 other thread', lambda: signal.pthread_kill(t.ident, 0)); ev.set(); t.join()
    show('pthread_kill 0 self', lambda: signal.pthread_kill(threading.get_ident(), 0))
    got = []; signal.signal(signal.SIGUSR1, lambda *a: got.append(a[0]))
    show('os.kill self', lambda: (os.kill(os.getpid(), signal.SIGUSR1), time.sleep(.3), got)[2])
    show('raise_signal', lambda: (signal.raise_signal(signal.SIGUSR1), time.sleep(.1), len(got))[2])
    show('kill absent', lambda: os.kill(900000, 15)); show('kill absent 0', lambda: os.kill(900000, 0))
    show('killpg absent', lambda: os.killpg(900000, 0))
    def alarm():
        hit = []; signal.signal(signal.SIGALRM, lambda *a: hit.append(1)); signal.setitimer(signal.ITIMER_REAL, .2); time.sleep(.6); return hit
    show('setitimer', alarm)
    import concurrent.futures as cf, asyncio, multiprocessing
    from multiprocessing.pool import ThreadPool
    def pool():
        with cf.ThreadPoolExecutor(4) as x: return sum(x.map(lambda i: i * i, range(100)))
    show('ThreadPoolExecutor', pool)
    def tpool():
        with ThreadPool(3) as x: return x.map(abs, [-1, -2])
    show('multiprocessing ThreadPool', tpool)
    async def aio():
        p = await asyncio.create_subprocess_exec('bash', '-c', 'cat; exit 4', stdin=-1, stdout=-1)
        o, _ = await p.communicate(b'hi'); return o, p.returncode
    show('asyncio subprocess', lambda: asyncio.run(asyncio.wait_for(aio(), 20)))
    async def aiokill():
        p = await asyncio.create_subprocess_exec('sleep', '30'); p.terminate(); return await p.wait()
    show('asyncio terminate', lambda: asyncio.run(asyncio.wait_for(aiokill(), 20)))
    def mp():
        c = multiprocessing.get_context('spawn'); p = c.Process(target=abs, args=(1,)); p.start(); p.join(30); return p.exitcode
    show('multiprocessing spawn', mp)
    def tcp():
        s = socket.create_server(('127.0.0.1', 0)); out = []
        def serve(): c, _ = s.accept(); out.append(c.recv(100)); c.sendall(b'z' * 300000); c.close()
        t = threading.Thread(target=serve); t.start(); c = socket.create_connection(s.getsockname(), 5); c.sendall(b'hello'); n = 0
        while d := c.recv(65536): n += len(d)
        t.join(); s.close(); return out, n
    show('TCP loopback', tcp)
    show('TCP refused', lambda: socket.create_connection(('127.0.0.1', 9), 5))
    def udp():
        a = socket.socket(type=socket.SOCK_DGRAM); a.bind(('127.0.0.1', 0)); b = socket.socket(type=socket.SOCK_DGRAM); b.sendto(b'u', a.getsockname()); a.settimeout(5); return a.recvfrom(10)[0]
    show('UDP loopback', udp)
    def pair():
        a, b = socket.socketpair(); a.sendall(b'p'); r = select.select([b], [], [], 2)[0] == [b]; return r, b.recv(5)
    show('socketpair select', pair)
    def unix():
        d = tempfile.mkdtemp(); s = socket.socket(socket.AF_UNIX); s.bind(d + '/s'); s.listen(); c = socket.socket(socket.AF_UNIX); c.connect(d + '/s'); a, _ = s.accept(); c.send(b'q'); return a.recv(3)
    show('unix socket', unix)
    def accept_timeout():
        s = socket.create_server(('127.0.0.1', 0)); s.settimeout(.3); return s.accept()
    show('accept timeout', accept_timeout)
    def http():
        import http.server, urllib.request
        class H(http.server.BaseHTTPRequestHandler):
            def do_GET(self): self.send_response(200); self.end_headers(); self.wfile.write(b'ok' * 9)
            def log_message(*a): pass
        s = http.server.ThreadingHTTPServer(('127.0.0.1', 0), H); threading.Thread(target=s.serve_forever, daemon=True).start()
        r = urllib.request.urlopen(f'http://127.0.0.1:{s.server_port}/', timeout=5).read(); s.shutdown(); return r
    show('http.server', http)
    def pipes():
        r, w = os.pipe(); os.set_blocking(r, False)
        try: os.read(r, 1)
        except BlockingIOError: a = 'EAGAIN'
        os.write(w, b'1'); p = select.poll(); p.register(r, select.POLLIN); n = len(p.poll(1000)); os.close(w); return a, n, os.read(r, 5), os.read(r, 5)
    show('pipe poll', pipes)
    def epipe():
        r, w = os.pipe(); os.close(r); os.write(w, b'1')
    show('EPIPE', epipe)
    def files():
        d = tempfile.mkdtemp(); f = d + '/a'
        open(f, 'wb').write(b'x' * 5000); os.symlink('a', d + '/l'); os.chmod(f, 0o640); os.utime(f, (1e9, 1e9 + .5)); s = os.stat(f)
        os.rename(f, d + '/b'); os.truncate(d + '/b', 10); os.makedirs(d + '/x/y'); os.close(os.open(d + '/x/n', os.O_CREAT | os.O_EXCL | os.O_WRONLY))
        try: os.rmdir(d + '/x')
        except OSError as e: err = errno.errorcode[e.errno]
        try: os.stat(d + '/l')
        except OSError as e: err += ' ' + errno.errorcode[e.errno]
        out = s.st_size, oct(s.st_mode), s.st_mtime, os.readlink(d + '/l'), sorted(e.name for e in os.scandir(d)), err, os.path.getsize(d + '/b')
        import shutil; shutil.copytree(d + '/x', d + '/z'); shutil.rmtree(d); return out + (os.path.exists(d),)
    show('files', files)
    def link():
        d = tempfile.mkdtemp(); open(d + '/a', 'w').close(); os.link(d + '/a', d + '/b'); return os.stat(d + '/a').st_nlink
    show('hard link', link)
    def mapped():
        import mmap
        with tempfile.TemporaryFile() as f: f.write(b'abc' * 2000); f.flush(); m = mmap.mmap(f.fileno(), 0); m[0:1] = b'Z'; m.flush(); f.seek(0); return m[:3], f.read(3)
    show('mmap', mapped)
    def locks():
        import fcntl
        with tempfile.NamedTemporaryFile() as f:
            fcntl.flock(f, fcntl.LOCK_EX); fcntl.lockf(f, fcntl.LOCK_UN); r = subprocess.run([sys.executable, '-c', f'import fcntl; fcntl.flock(open({f.name!r}), fcntl.LOCK_EX | fcntl.LOCK_NB)'], capture_output=True, text=True); return r.returncode, r.stderr.strip().splitlines()[-1:]
    show('flock', locks)
    def sql():
        import sqlite3
        d = tempfile.mkdtemp(); c = sqlite3.connect(d + '/x.db'); m = c.execute('pragma journal_mode=wal').fetchone(); c.execute('create table t(a)'); c.executemany('insert into t values(?)', [(i,) for i in range(1000)]); c.commit(); c.close(); return m, sqlite3.connect(d + '/x.db').execute('select sum(a) from t').fetchone()
    show('sqlite', sql)
    show('denied', lambda: open('/root/x', 'w')); show('missing', lambda: open('/nope')); show('isdir', lambda: open('/tmp', 'w'))
    def big():
        with tempfile.TemporaryFile() as f: f.seek(3 << 20); f.write(b'e'); f.seek(0, 2); return f.tell(), os.pread(f.fileno(), 1, 3 << 20), os.fstat(f.fileno()).st_size
    show('seek pread', big)
    show('ids', lambda: (os.getuid() > 0, os.geteuid() == os.getuid(), os.getcwd(), os.getpgid(0) > 0, os.getppid() > 0))
    import pwd, glob, platform, pty
    show('pwd', lambda: pwd.getpwuid(os.getuid()).pw_name)
    show('pty', lambda: os.isatty(pty.openpty()[1]))
    show('getaddrinfo', lambda: socket.getaddrinfo('localhost', 80, type=socket.SOCK_STREAM)[0][4])
    show('time', lambda: (time.strftime('%Y', time.localtime(0)), time.tzname, abs(time.time() - time.time_ns() / 1e9) < 1))
    show('environ child', lambda: subprocess.check_output(['printenv', 'Q'], env={**os.environ, 'Q': 'ü'}).decode())
    show('exec', lambda: subprocess.check_output([sys.executable, '-c', 'import os; os.execvp("echo", ["echo", "exec"])']))
    show('cwd, fds', lambda: subprocess.check_output(['pwd'], cwd='/tmp', start_new_session=True))
    show('exit signal of a child', lambda: subprocess.run([sys.executable, '-c', 'import os; os.abort()'], capture_output=True).returncode)
    def fork():
        pid = os.fork()
        if pid == 0: os._exit(3)
        time.sleep(1); return os.kill(pid, 0), os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])
    show('fork', fork)
    def forkkill():
        pid = os.fork()
        if pid == 0:
            time.sleep(60); os._exit(0)
        x = os.waitpid(-1, os.WNOHANG); time.sleep(.3); return x, os.kill(pid, 9), os.waitpid(pid, 0)[1]
    show('fork, kill', forkkill)
    def mpfork():
        c = multiprocessing.get_context('fork'); q = c.SimpleQueue(); p = c.Process(target=q.put, args=(7,)); p.start(); r = q.get(); p.join(30); return r, p.exitcode
    show('multiprocessing fork', mpfork)
    print('probe finished', flush=True)

if __name__ == '__main__': main()
