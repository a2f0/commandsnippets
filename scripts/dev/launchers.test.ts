import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  bunStub,
  copyScripts,
  installStubs,
  removeTemporaryDirs,
  runScript,
  temporaryDir,
} from '../testing/scriptStubs';

afterEach(removeTemporaryDirs);

/** A tree holding the launchers and the packages, with a `bun` stub. */
function tree(): {dir: string; repo: string} {
  const dir = temporaryDir('dev-test-');
  const repo = path.join(dir, 'repo');
  copyScripts(import.meta.dirname, path.join(repo, 'scripts/dev'));
  for (const name of ['backend-v2', 'frontend', 'website']) {
    mkdirSync(path.join(repo, 'packages', name), {recursive: true});
  }
  installStubs(dir, {bun: bunStub()});
  return {dir, repo};
}

function run({dir, repo}: {dir: string; repo: string}, script: string) {
  return runScript(path.join(repo, 'scripts/dev', script), ['--extra'], {
    dir,
    repo,
    env: process.env,
  });
}

test.each([
  ['runApp.sh', 'frontend'],
  ['runWebsite.sh', 'website'],
])('%s runs the dev server in packages/%s', (script, pkg) => {
  const result = run(tree(), script);
  expect(result.exitCode).toBe(0);
  expect(result.calls).toEqual([`bun packages/${pkg}: run dev --extra`]);
});

test('runApi.sh migrates the local database, then runs the API', () => {
  const dev = tree();
  writeFileSync(path.join(dev.repo, 'packages/backend-v2/.dev.vars'), '');
  const result = run(dev, 'runApi.sh');
  expect(result.exitCode).toBe(0);
  expect(result.calls).toEqual([
    'bun packages/backend-v2: run db:migrate:local',
    'bun packages/backend-v2: run dev --extra',
  ]);
});

test('runApi.sh asks for .dev.vars before running anything', () => {
  const result = run(tree(), 'runApi.sh');
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('.dev.vars.example');
  expect(result.calls).toEqual([]);
});
