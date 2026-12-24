/** Shared process-group, port, readiness, and Astro build helpers for website tests. */
import type {ChildProcess} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

/** Pick an ephemeral local TCP port. */
export function freePort(): number {
  const probe = Bun.serve({port: 0, fetch: () => new Response()});
  const port = probe.port ?? 0;
  probe.stop(true);
  return port;
}

/** Poll `check` every 250ms until it returns true or `timeoutMs` elapses. */
export async function waitUntilReady(
  check: () => Promise<boolean>,
  timeoutMs: number,
  message: string
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (await check()) {
        return;
      }
    } catch (error) {
      if (Date.now() > deadline) {
        throw error;
      }
    }
    if (Date.now() > deadline) {
      throw new Error(message);
    }
    await Bun.sleep(250);
  }
}

/** Terminate a detached child process group, escalating to SIGKILL after 5s. */
export async function stopProcessGroup(
  server: ChildProcess | undefined
): Promise<void> {
  const pid = server?.pid;
  if (server === undefined || pid === undefined) {
    return;
  }
  const exited = new Promise(resolve => {
    server.once('exit', resolve);
  });
  process.kill(-pid, 'SIGTERM');
  const timeout = Bun.sleep(5_000).then(() => 'timeout');
  if ((await Promise.race([exited, timeout])) === 'timeout') {
    process.kill(-pid, 'SIGKILL');
  }
}

/**
 * Build the Astro site for `mode` into a fresh temporary directory, as a
 * deploy builds it: `bun test` sets NODE_ENV to `test`, which would turn
 * `import.meta.env.PROD`, and with it click tracking, off.
 */
export function buildSite(root: string, mode: string, prefix: string): string {
  const outDir = mkdtempSync(join(tmpdir(), `${prefix}-${mode}-`));
  const result = Bun.spawnSync(
    ['bunx', 'astro', 'build', '--mode', mode, '--outDir', outDir],
    {
      cwd: root,
      env: {...process.env, NODE_ENV: 'production'},
      stdout: 'pipe',
      stderr: 'pipe',
    }
  );
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.toString() || result.stdout.toString());
  }
  return outDir;
}
