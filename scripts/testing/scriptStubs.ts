/**
 * Fixtures for testing shell scripts against stubbed commands: throwaway
 * directories, stubs that log their calls to `$TEST_DIR/calls`, and running a
 * script with the stubs first on PATH. Used by the deploy and dev launcher
 * tests.
 */
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

const temporary: string[] = [];

/** A new directory, symlinks resolved, that `removeTemporaryDirs` deletes. */
export function temporaryDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  temporary.push(dir);
  return dir;
}

/** Deletes every `temporaryDir`; call it from `afterEach`. */
export function removeTemporaryDirs(): void {
  for (const dir of temporary.splice(0)) {
    rmSync(dir, {recursive: true, force: true});
  }
}

/** Copies a script directory, without its tests, to `to`. */
export function copyScripts(from: string, to: string): void {
  cpSync(from, to, {
    recursive: true,
    filter: source => !source.endsWith('.test.ts'),
  });
}

/**
 * A `bun` stub that logs each call as `bun <dir>: <args>`, the directory
 * relative to `$TEST_REPO` (`.` for the root), then runs any matching branch
 * of `cases`, the body of a `case "$*" in` statement.
 */
export function bunStub(cases = ''): string {
  return `#!/bin/sh
dir=$(pwd -P | sed "s|^$TEST_REPO||; s|^/||")
printf 'bun %s: %s\\n' "\${dir:-.}" "$*" >>"$TEST_DIR/calls"
case "$*" in
${cases}
esac
`;
}

/** Writes executable stubs, by command name, to `<dir>/bin`. */
export function installStubs(
  dir: string,
  stubs: Readonly<Record<string, string>>
): void {
  mkdirSync(path.join(dir, 'bin'), {recursive: true});
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(path.join(dir, 'bin', name), body);
    chmodSync(path.join(dir, 'bin', name), 0o755);
  }
}

interface ScriptRun {
  /** Holds `bin` (the stubs) and `calls`; the script runs from here. */
  readonly dir: string;
  /** The tree the script belongs to, which `bun` calls are logged against. */
  readonly repo: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** Runs a script with `sh`, with TEST_DIR, TEST_REPO and the stubs on PATH. */
export function runScript(
  script: string,
  args: readonly string[],
  {dir, repo, env}: ScriptRun
) {
  const result = Bun.spawnSync(['sh', script, ...args], {
    cwd: dir,
    env: {
      ...env,
      PATH: `${path.join(dir, 'bin')}:${env['PATH'] ?? process.env['PATH']}`,
      TEST_DIR: dir,
      TEST_REPO: repo,
    },
  });
  const calls = path.join(dir, 'calls');
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
    calls: existsSync(calls)
      ? readFileSync(calls, 'utf8').trimEnd().split('\n')
      : [],
  };
}
