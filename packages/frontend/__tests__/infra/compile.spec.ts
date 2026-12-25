// @vitest-environment node
import {spawnSync} from 'node:child_process';
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterAll, beforeAll, expect, it} from 'vitest';

// `bun run compile` must never need a manual clean of `.ts-out`: after a pull
// or checkout, its output must match the sources. So it rebuilds everything
// (`--force`). A plain `tsc -b` compares the files it read last time, so it
// misses an install that points a package's link at another version (still so
// in TypeScript 7.1.2). Before 7.1 it also kept old declarations of unchanged
// files when a global declaration file changed (microsoft/typescript-go#4664).
// This runs `compile` in a copy of the package across both kinds of change and
// back, and checks that the changed declaration is current, an unchanged
// file's is emitted again, and the new version's errors are reported.
const root = fileURLToPath(new URL('../..', import.meta.url));
// Copy only compiler inputs, never local dotenv/configuration or build output.
const COMPILE_INPUTS = new Set([
  'src',
  'test',
  '__tests__',
  'types',
  'public',
  'worker',
  'package.json',
  'tsconfig.json',
  'tsconfig-base.json',
  'vite.config.ts',
]);
let dir = '';

const compile = () => {
  const result = spawnSync('bun', ['run', 'compile'], {
    cwd: dir,
    encoding: 'utf8',
  });
  return {status: result.status, output: result.stdout + result.stderr};
};
const read = (path: string) => readFileSync(join(dir, path), 'utf8');
const replaceIn = (path: string, from: string, to: string) => {
  const text = read(path);
  expect(text.includes(from), `${path} holds ${from}`).toBe(true);
  writeFileSync(join(dir, path), text.replace(from, to));
};

const APP_STATE = 'src/lib/state/appState.ts';
const FIELD = 'showTagCounts: boolean;';
const PROBE = 'compile_probe?: string;';
const declaresProbe = () =>
  read('.ts-out/src/lib/state/appState.d.ts').includes('compile_probe');
// A file the change leaves alone, whose declaration must be emitted again.
const UNCHANGED = '.ts-out/src/hooks/useEntrySortOrder.d.ts';
const emittedAt = () => statSync(join(dir, UNCHANGED)).mtimeMs;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'app-compile-'));
  cpSync(root, dir, {
    recursive: true,
    filter: source => {
      const parts = relative(root, source).split('/');
      return (
        source === root ||
        (COMPILE_INPUTS.has(parts[0] ?? '') &&
          parts.every(part => !part.startsWith('.')))
      );
    },
  });
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
  // Check the copy before any compile can create its expected .ts-out output.
  expect(readdirSync(dir).sort()).toEqual(
    [...COMPILE_INPUTS, 'node_modules'].sort()
  );
});

afterAll(() => {
  rmSync(dir, {recursive: true, force: true});
});

it('keeps the declarations current across a model and global type change', () => {
  let result = compile();
  expect(result.status, result.output).toBe(0);
  expect(declaresProbe()).toBe(false);

  // A type and a global declaration file change together, as when checking
  // out another commit.
  const before = emittedAt();
  replaceIn(APP_STATE, FIELD, `${FIELD}\n  ${PROBE}`);
  appendFileSync(join(dir, 'types/window.d.ts'), '\n// changed\n');
  result = compile();
  expect(result.status, result.output).toBe(0);
  expect(declaresProbe(), 'appState.d.ts is current').toBe(true);
  expect(emittedAt(), `${UNCHANGED} is emitted again`).toBeGreaterThan(before);

  // And back.
  replaceIn(APP_STATE, `\n  ${PROBE}`, '');
  replaceIn('types/window.d.ts', '\n// changed\n', '');
  result = compile();
  expect(result.status, result.output).toBe(0);
  expect(declaresProbe(), 'appState.d.ts is current').toBe(false);
}, 180_000);

it('checks against the version an install links', () => {
  // Bun links each package to a versioned directory. An upgrade moves the link
  // and leaves the old version's files as they were.
  const probe = join(dir, 'src/compileProbe');
  const link = join(probe, 'node_modules/compile-probe');
  mkdirSync(join(probe, 'node_modules/.versions'), {recursive: true});
  for (const [version, type] of [
    ['1.0.0', 'string'],
    ['2.0.0', 'number'],
  ] as const) {
    const target = join(probe, 'node_modules/.versions', version);
    mkdirSync(target);
    writeFileSync(
      join(target, 'package.json'),
      JSON.stringify({name: 'compile-probe', version, types: 'index.d.ts'})
    );
    writeFileSync(
      join(target, 'index.d.ts'),
      `export declare const value: ${type};\n`
    );
  }
  writeFileSync(
    join(probe, 'probe.ts'),
    "import {value} from 'compile-probe';\n\nexport const text: string = value;\n"
  );
  const install = (version: string) => {
    rmSync(link, {force: true});
    symlinkSync(join('.versions', version), link, 'dir');
  };

  install('1.0.0');
  let result = compile();
  expect(result.status, result.output).toBe(0);

  install('2.0.0');
  result = compile();
  expect(result.status, result.output).not.toBe(0);
  expect(result.output).toMatch(/compileProbe\/probe\.ts.*error TS2322/);

  // And back.
  install('1.0.0');
  result = compile();
  expect(result.status, result.output).toBe(0);
}, 180_000);
