import {afterEach, expect, test} from 'bun:test';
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
afterEach(() => {
  for (const dir of temporary.splice(0)) {
    rmSync(dir, {recursive: true, force: true});
  }
});

/** A tree holding the launchers and the packages, with a `bun` stub that logs each call. */
function tree(): {dir: string; repo: string} {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'dev-test-')));
  temporary.push(dir);
  const repo = path.join(dir, 'repo');
  cpSync(import.meta.dirname, path.join(repo, 'scripts/dev'), {
    recursive: true,
    filter: source => !source.endsWith('.test.ts'),
  });
  for (const name of ['backend-v2', 'frontend', 'website']) {
    mkdirSync(path.join(repo, 'packages', name), {recursive: true});
  }
  mkdirSync(path.join(dir, 'bin'));
  writeFileSync(
    path.join(dir, 'bin/bun'),
    `#!/bin/sh\nprintf '%s: %s\\n' "$(pwd -P | sed "s|^${repo}/||")" "$*" >>'${dir}/calls'\n`
  );
  chmodSync(path.join(dir, 'bin/bun'), 0o755);
  return {dir, repo};
}

function run({dir, repo}: {dir: string; repo: string}, script: string) {
  const result = Bun.spawnSync(
    ['sh', path.join(repo, 'scripts/dev', script), '--extra'],
    {
      cwd: dir,
      env: {
        ...process.env,
        PATH: `${path.join(dir, 'bin')}:${process.env['PATH']}`,
      },
    }
  );
  const calls = path.join(dir, 'calls');
  return {
    exitCode: result.exitCode,
    stderr: result.stderr.toString(),
    calls: existsSync(calls)
      ? readFileSync(calls, 'utf8').trimEnd().split('\n')
      : [],
  };
}

test.each([
  ['runApp.sh', 'frontend'],
  ['runWebsite.sh', 'website'],
])('%s runs the dev server in packages/%s', (script, pkg) => {
  const result = run(tree(), script);
  expect(result.exitCode).toBe(0);
  expect(result.calls).toEqual([`packages/${pkg}: run dev --extra`]);
});

test('runApi.sh migrates the local database, then runs the API', () => {
  const dev = tree();
  writeFileSync(path.join(dev.repo, 'packages/backend-v2/.dev.vars'), '');
  const result = run(dev, 'runApi.sh');
  expect(result.exitCode).toBe(0);
  expect(result.calls).toEqual([
    'packages/backend-v2: run db:migrate:local',
    'packages/backend-v2: run dev --extra',
  ]);
});

test('runApi.sh asks for .dev.vars before running anything', () => {
  const result = run(tree(), 'runApi.sh');
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('.dev.vars.example');
  expect(result.calls).toEqual([]);
});
