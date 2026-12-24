import {afterAll, beforeAll, expect, test} from 'bun:test';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// `bun run check` must type-check the pages, not only the `.ts` files. `tsc`
// reads `.astro` files only through the content mapper tsconfig.json names:
// without it, it skips them and still succeeds. This checks a copy of the
// package with one added page.
const root = join(import.meta.dir, '..');
const INPUTS = [
  'src',
  'worker',
  'astro.config.ts',
  'package.json',
  'tsconfig.json',
];
const PAGE = 'src/pages/probe.astro';
let dir = '';

const check = (page: string) => {
  writeFileSync(join(dir, PAGE), page);
  const result = Bun.spawnSync(['bun', 'run', 'check'], {
    cwd: dir,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    passed: result.exitCode === 0,
    output: result.stdout.toString() + result.stderr.toString(),
  };
};

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'website-check-')));
  for (const input of INPUTS) {
    cpSync(join(root, input), join(dir, input), {recursive: true});
  }
  // Link the packages one by one, so the copy keeps its own tool caches.
  mkdirSync(join(dir, 'node_modules'));
  for (const name of readdirSync(join(root, 'node_modules'))) {
    if (name === '.bin' || !name.startsWith('.')) {
      symlinkSync(
        join(root, 'node_modules', name),
        join(dir, 'node_modules', name)
      );
    }
  }
});

afterAll(() => {
  rmSync(dir, {recursive: true, force: true});
});

test('the check passes a page without errors', () => {
  const {passed, output} = check(`---
import Base from '../layouts/Base.astro';
const title: string = 'Probe';
---
<Base title={title} />
<script>
  const title: string = 'Probe';
  console.log(title);
</script>
`);
  expect(passed, output).toBe(true);
}, 60_000);

test.each([
  [
    'the frontmatter',
    `---
const title: number = 'Probe';
---
<p>{title}</p>
`,
  ],
  [
    'a component prop',
    `---
import Base from '../layouts/Base.astro';
---
<Base title={1} />
`,
  ],
  [
    'an inline script',
    `<script>
  const title: number = 'Probe';
  console.log(title);
</script>
`,
  ],
])(
  'the check fails on a type error in %s',
  (_where, page) => {
    const {passed, output} = check(page);
    expect(passed).toBe(false);
    expect(output).toMatch(/src\/pages\/probe\.astro\(\d+,\d+\): error TS2322/);
  },
  60_000
);
