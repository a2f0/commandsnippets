import {afterEach, expect, test} from 'bun:test';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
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

/**
 * The environment without Git's repository variables, the user's Git config,
 * or variables the deploys refuse.
 */
const testEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(GIT_|VITE_|PUBLIC_|DEPLOY_|NODE_ENV$)/.test(name)
    )
  ),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(['git', ...args], {cwd, env: testEnv});
  expect(result.exitCode).toBe(0);
  return result.stdout.toString().trim();
}

/**
 * Keeps what `secret bulk` reads from stdin, and lists TEST_PENDING as the
 * unapplied migrations. A package's deploy pushes the clone at TEST_ADVANCE to
 * origin's main, as a merge would.
 */
const BUN_STUB = bunStub(`  *'secret bulk'*) cat >"$TEST_DIR/stdin" ;;
  *'d1 migrations list'*)
    if [ -n "\${TEST_PENDING:-}" ]; then
      printf 'Migrations to be applied:\\n%s\\n' "$TEST_PENDING"
    else
      echo 'No migrations to apply!'
    fi
    ;;
  *'run deploy:'*) [ -z "\${TEST_ADVANCE:-}" ] || git -C "$TEST_ADVANCE" push -q origin HEAD:refs/heads/main ;;`);

/**
 * Logs each URL, failing for TEST_FAIL_URL. The API's healthcheck serves
 * TEST_API_VERSION (no header when it is empty), after TEST_STALE_CALLS calls
 * that serve an older one, and the app's page TEST_APP_VERSION. A requested
 * status code is TEST_STATUS, or 200.
 */
const CURL_STUB = `#!/bin/sh
for arg; do url=$arg; done
printf 'curl %s\\n' "$url" >>"$TEST_DIR/calls"
case "$*" in *'%{http_code}'*) printf '%s' "\${TEST_STATUS:-200}" ;; esac
case "$url" in
  "\${TEST_FAIL_URL:-}")
    echo 'curl: (22) The requested URL returned error: 404' >&2
    exit 22
    ;;
  */healthcheck)
    count=$(($(cat "$TEST_DIR/count" 2>/dev/null || echo 0) + 1))
    echo "$count" >"$TEST_DIR/count"
    version=$TEST_API_VERSION
    [ "$count" -gt "\${TEST_STALE_CALLS:-0}" ] || version=0.0.1
    printf 'HTTP/2 200\\r\\n'
    [ -z "$version" ] || printf 'API-Version: %s\\r\\n' "$version"
    printf '\\r\\n'
    ;;
  https://app*) printf '<html lang="en" data-version="%s">' "$TEST_APP_VERSION" ;;
esac
`;

interface Checkout {
  readonly dir: string;
  readonly repo: string;
}

/**
 * A clone holding the deploy scripts and the packages' manifests, whose one
 * commit is origin's main, with `bun` and `curl` stubs.
 */
function checkout(): Checkout {
  const dir = temporaryDir('deploy-test-');
  const origin = path.join(dir, 'origin.git');
  const repo = path.join(dir, 'repo');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'init', '-q', '-b', 'main', repo);
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'remote', 'add', 'origin', origin);
  copyScripts(import.meta.dirname, path.join(repo, 'scripts/deploy'));
  for (const [name, version] of [
    ['backend-v2', '1.2.3'],
    ['frontend', '4.5.6'],
    ['website', undefined],
  ] as const) {
    mkdirSync(path.join(repo, 'packages', name), {recursive: true});
    writeFileSync(
      path.join(repo, 'packages', name, 'package.json'),
      JSON.stringify({name, version})
    );
  }
  commit(repo, 'chore: init');
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  installStubs(dir, {bun: BUN_STUB, curl: CURL_STUB});
  return {dir, repo};
}

function commit(repo: string, message: string): void {
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '--allow-empty', '-m', message);
}

function run(
  {dir, repo}: Checkout,
  script: string,
  args: readonly string[] = [],
  env: Record<string, string> = {}
) {
  return runScript(path.join(repo, 'scripts/deploy', script), args, {
    dir,
    repo,
    env: {
      ...testEnv,
      TEST_API_VERSION: '1.2.3',
      TEST_APP_VERSION: '4.5.6',
      DEPLOY_VERIFY_ATTEMPTS: '2',
      DEPLOY_VERIFY_DELAY: '0',
      ...env,
    },
  });
}

const HOSTS = {
  staging: {
    api: 'https://api-staging.commandsnippets.com',
    website: 'https://website-staging.commandsnippets.com',
    app: 'https://app-staging.commandsnippets.com',
  },
  production: {
    api: 'https://api.commandsnippets.com',
    website: 'https://commandsnippets.com',
    app: 'https://app.commandsnippets.com',
  },
};

const wrangler = (pkg: string, env: string, args: string) =>
  `bun packages/${pkg}: x --no-install wrangler ${args} --env ${env}`;

const INSTALL = 'bun .: install --frozen-lockfile';

type Env = 'staging' | 'production';

/** The calls of one package's deploy, after its install. */
const apiCalls = (env: Env) => [
  wrangler('backend-v2', env, 'd1 time-travel info DB'),
  wrangler('backend-v2', env, 'd1 migrations apply DB --remote'),
  wrangler('backend-v2', env, 'd1 migrations list DB --remote'),
  `bun packages/backend-v2: --no-env-file run deploy:${env}`,
  `curl ${HOSTS[env].api}/healthcheck`,
];
const websiteCalls = (env: Env) => [
  `bun packages/website: --no-env-file run deploy:${env}`,
  `curl ${HOSTS[env].website}/`,
  `curl ${HOSTS[env].website}/about/`,
  `curl ${HOSTS[env].website}/contact/`,
  `curl ${HOSTS[env].website}/privacy/`,
  `curl ${HOSTS[env].website}/terms/`,
];
const appCalls = (env: Env) => [
  `bun packages/frontend: --no-env-file run deploy:${env}`,
  `curl ${HOSTS[env].app}/`,
];

/** The calls of a full deploy to one environment, after its install. */
const deployCalls = (env: Env) => [
  ...apiCalls(env),
  ...websiteCalls(env),
  ...appCalls(env),
];

/** The calls of a full rollback: the app, the website, then the API. */
const rollbackCalls = (env: Env) => [
  ...appCalls(env),
  ...websiteCalls(env),
  ...apiCalls(env),
];

// Dry runs skip the checkout checks: they upload nothing.
test('a dry run builds and bundles everything and uploads nothing', () => {
  const clone = checkout();
  writeFileSync(path.join(clone.repo, 'untracked'), '');
  const result = run(clone, 'deployStaging.sh', ['--dry-run']);
  expect(result.exitCode).toBe(0);
  expect(result.calls).toEqual([INSTALL, ...dryRunCalls('staging')]);
});

/** The calls of a dry run of a full deploy to one environment, after its install. */
function dryRunCalls(env: string): string[] {
  return [
    wrangler('backend-v2', env, 'd1 migrations list DB --remote'),
    wrangler('backend-v2', env, 'deploy --dry-run'),
    `bun packages/website: --no-env-file run build:${env}`,
    wrangler('website', env, 'deploy --dry-run'),
    `bun packages/frontend: --no-env-file run build:${env}`,
    wrangler('frontend', env, 'deploy --dry-run'),
  ];
}

test('staging takes any committed checkout, a package at a time', () => {
  const clone = checkout();
  git(clone.repo, 'switch', '-q', '-c', 'feat/unmerged');
  commit(clone.repo, 'feat: unmerged');
  const result = run(clone, 'deployStaging.sh');
  expect(result.stderr).toBe('');
  expect(result.exitCode).toBe(0);
  expect(result.calls).toEqual([INSTALL, ...deployCalls('staging')]);
});

test('production takes the tip of origin/main', () => {
  const result = run(checkout(), 'deployProduction.sh');
  expect(result.stderr).toBe('');
  expect(result.exitCode).toBe(0);
  expect(result.calls).toEqual([INSTALL, ...deployCalls('production')]);
});

/** A clone whose HEAD is one commit behind origin's main. */
function behindMain(): Checkout {
  const clone = checkout();
  commit(clone.repo, 'feat: newer');
  git(clone.repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  git(clone.repo, 'switch', '-q', '--detach', 'HEAD~1');
  return clone;
}

// A checkout that was not pulled must not roll production back unasked.
test('production refuses an older commit of origin/main', () => {
  const result = run(behindMain(), 'deployProduction.sh');
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('is behind origin/main');
  expect(result.stderr).toContain('--rollback');
  expect(result.calls).toEqual([]);
});

test('production takes an older commit of origin/main with --rollback', () => {
  const result = run(behindMain(), 'deployProduction.sh', ['--rollback']);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain('Rolling production back to');
  expect(result.calls).toEqual([INSTALL, ...rollbackCalls('production')]);
});

// Declining Wrangler's confirmation still exits 0.
test('migrations left unapplied stop the Worker deploy', () => {
  const result = run(checkout(), 'deployApi.sh', ['staging'], {
    TEST_PENDING: '0042_next.sql',
  });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('0042_next.sql');
  expect(result.stderr).toContain('the Worker was not deployed');
  expect(result.calls).toEqual([INSTALL, ...apiCalls('staging').slice(0, 3)]);
});

test('production refuses --rollback at the tip of origin/main', () => {
  const result = run(checkout(), 'deployProduction.sh', ['--rollback']);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('--rollback is for older commits');
  expect(result.calls).toEqual([]);
});

test('production refuses a commit that is not on origin/main', () => {
  const clone = checkout();
  commit(clone.repo, 'feat: unmerged');
  const result = run(clone, 'deployProduction.sh');
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('only commits on origin/main');
  expect(result.calls).toEqual([]);
});

test('production fails closed when origin cannot be read', () => {
  const clone = checkout();
  git(clone.repo, 'remote', 'set-url', 'origin', path.join(clone.dir, 'gone'));
  const result = run(clone, 'deployProduction.sh');
  expect(result.exitCode).not.toBe(0);
  expect(result.calls).toEqual([]);
});

// What a run records covers only checks at least as strict as the step's own.
test.each(['staging', 'dry-run'])(
  'a %s check does not pass production',
  kind => {
    const clone = behindMain();
    const head = git(clone.repo, 'rev-parse', 'HEAD');
    const result = run(clone, 'deployProduction.sh', [], {
      DEPLOY_CHECKED_COMMIT: `${kind} ${head}`,
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('is behind origin/main');
    expect(result.calls).toEqual([]);
  }
);

// Later steps take the commit the deploy checked, though main moved on.
test('a production deploy finishes after origin/main moves on', () => {
  const clone = checkout();
  const other = path.join(clone.dir, 'other');
  git(clone.dir, 'clone', '-q', path.join(clone.dir, 'origin.git'), other);
  git(other, 'config', 'user.name', 'Test');
  git(other, 'config', 'user.email', 'test@example.com');
  commit(other, 'feat: merged meanwhile');
  const result = run(clone, 'deployProduction.sh', [], {TEST_ADVANCE: other});
  expect(result.exitCode).toBe(0);
  expect(result.calls).toEqual([INSTALL, ...deployCalls('production')]);
  expect(git(clone.repo, 'ls-remote', 'origin', 'refs/heads/main')).toStartWith(
    git(other, 'rev-parse', 'HEAD')
  );
});

test('one package takes an older production commit with --rollback', () => {
  const result = run(behindMain(), 'deployApi.sh', [
    'production',
    '--rollback',
  ]);
  expect(result.exitCode).toBe(0);
  expect(result.calls).toEqual([INSTALL, ...apiCalls('production')]);
});

test('a --rollback dry run checks nothing and uploads nothing', () => {
  const result = run(behindMain(), 'deployProduction.sh', [
    '--rollback',
    '--dry-run',
  ]);
  expect(result.exitCode).toBe(0);
  const calls = dryRunCalls('production');
  expect(result.calls).toEqual([
    INSTALL,
    ...calls.slice(4),
    ...calls.slice(2, 4),
    ...calls.slice(0, 2),
  ]);
});

test('a deploy refuses an ignored .env file a build would read', () => {
  const clone = checkout();
  writeFileSync(
    path.join(clone.repo, 'packages/frontend/.gitignore'),
    '.env\n'
  );
  commit(clone.repo, 'chore: ignore .env');
  writeFileSync(path.join(clone.repo, 'packages/frontend/.env'), 'VITE_X=1\n');
  const result = run(clone, 'deployApp.sh', ['staging']);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('!! packages/frontend/.env');
  expect(result.calls).toEqual([]);
});

test.each(['VITE_API_URL', 'PUBLIC_APP_URL'])(
  'a deploy refuses an exported %s a build would read',
  name => {
    const result = run(checkout(), 'deployWebsite.sh', ['staging'], {
      [name]: 'https://example.com',
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(`would read them: ${name}`);
    expect(result.calls).toEqual([]);
  }
);

test('a deploy refuses a development NODE_ENV', () => {
  const result = run(checkout(), 'deployApp.sh', ['staging'], {
    NODE_ENV: 'development',
  });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('unset NODE_ENV (development)');
  expect(result.calls).toEqual([]);
});

test('a deploy sees untracked files that git status is set to hide', () => {
  const clone = checkout();
  git(clone.repo, 'config', 'status.showUntrackedFiles', 'no');
  mkdirSync(path.join(clone.repo, 'packages/frontend/src'));
  writeFileSync(path.join(clone.repo, 'packages/frontend/src/stray.ts'), '');
  const result = run(clone, 'deployStaging.sh');
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('packages/frontend/src/stray.ts');
  expect(result.calls).toEqual([]);
});

test.each([
  ['deployStaging.sh', [], 'an untracked file', 'notes.txt'],
  ['deployProduction.sh', [], 'an untracked file', 'notes.txt'],
  ['deployApi.sh', ['staging'], 'an untracked file', 'notes.txt'],
  ['deployWebsite.sh', ['staging'], 'an untracked file', 'notes.txt'],
  [
    'deployApp.sh',
    ['production'],
    'a changed file',
    'packages/frontend/package.json',
  ],
])('%s %j refuses %s', (script, args, _kind, file) => {
  const clone = checkout();
  writeFileSync(path.join(clone.repo, file), '{}');
  const result = run(clone, script, args);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(file);
  expect(result.calls).toEqual([]);
});

test('the API check waits for the new version to reach the edge', () => {
  const result = run(checkout(), 'verifyDeployment.sh', ['staging', 'api'], {
    TEST_STALE_CALLS: '1',
  });
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toContain('serves API-Version 0.0.1, not 1.2.3 yet');
  expect(result.calls).toEqual([
    `curl ${HOSTS.staging.api}/healthcheck`,
    `curl ${HOSTS.staging.api}/healthcheck`,
  ]);
});

test('an API that never serves the new version stops the deploy', () => {
  const result = run(checkout(), 'deployStaging.sh', [], {
    TEST_STALE_CALLS: '2',
  });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(
    `FAIL: ${HOSTS.staging.api} serves API-Version 1.2.3`
  );
  expect(result.calls).toEqual([
    INSTALL,
    ...apiCalls('staging'),
    `curl ${HOSTS.staging.api}/healthcheck`,
  ]);
});

test('the app check fails while the app serves another build', () => {
  const result = run(checkout(), 'verifyDeployment.sh', ['production', 'app'], {
    TEST_APP_VERSION: '4.5.5',
  });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('does not serve version 4.5.6 yet');
});

test('a full check covers the API, the website and the app', () => {
  const result = run(checkout(), 'verifyDeployment.sh', ['production']);
  expect(result.exitCode).toBe(0);
  expect(result.calls).toEqual(deployCalls('production').filter(isCurl));
});

const isCurl = (call: string) => call.startsWith('curl ');

test('the website check fails while a page does not load', () => {
  const page = `${HOSTS.staging.website}/terms/`;
  const result = run(
    checkout(),
    'verifyDeployment.sh',
    ['staging', 'website'],
    {
      TEST_FAIL_URL: page,
    }
  );
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(
    `FAIL: ${HOSTS.staging.website} serves its pages`
  );
  expect(result.calls.filter(call => call === `curl ${page}`)).toHaveLength(2);
});

test('the website check fails while a page answers other than 200', () => {
  const result = run(
    checkout(),
    'verifyDeployment.sh',
    ['staging', 'website'],
    {
      TEST_STATUS: '301',
    }
  );
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(`${HOSTS.staging.website}/ answers 301`);
});

test('the API check fails without an API-Version header', () => {
  const result = run(checkout(), 'verifyDeployment.sh', ['staging', 'api'], {
    TEST_API_VERSION: '',
  });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('serves API-Version (none), not 1.2.3 yet');
});

test('deployEverything deploys staging, then production', () => {
  const result = run(checkout(), 'deployEverything.sh');
  expect(result.exitCode).toBe(0);
  expect(result.calls).toEqual([
    INSTALL,
    ...deployCalls('staging'),
    ...deployCalls('production'),
  ]);
});

test('deployEverything --dry-run dry-runs staging, then production', () => {
  const result = run(checkout(), 'deployEverything.sh', ['--dry-run']);
  expect(result.exitCode).toBe(0);
  expect(result.calls).toEqual([
    INSTALL,
    ...dryRunCalls('staging'),
    ...dryRunCalls('production'),
  ]);
});

test('deployEverything --rollback rolls back staging, then production', () => {
  const result = run(behindMain(), 'deployEverything.sh', ['--rollback']);
  expect(result.exitCode).toBe(0);
  expect(result.calls).toEqual([
    INSTALL,
    ...rollbackCalls('staging'),
    ...rollbackCalls('production'),
  ]);
});

test('deployEverything stops before production when staging fails', () => {
  const result = run(checkout(), 'deployEverything.sh', [], {
    TEST_STALE_CALLS: '2',
  });
  expect(result.exitCode).toBe(1);
  expect(result.calls).toEqual([
    INSTALL,
    ...apiCalls('staging'),
    `curl ${HOSTS.staging.api}/healthcheck`,
  ]);
});

test('deployEverything refuses before staging what production would', () => {
  const clone = checkout();
  commit(clone.repo, 'feat: unmerged');
  const result = run(clone, 'deployEverything.sh');
  expect(result.exitCode).toBe(1);
  expect(result.calls).toEqual([]);
});

test.each([
  ['deployApi.sh', [], 'name an environment'],
  ['deployApp.sh', ['prod'], 'unknown argument: prod'],
  ['deployStaging.sh', ['production'], 'not staging and production'],
  ['deployEverything.sh', ['staging'], 'takes no environment'],
  [
    'putApiSecrets.sh',
    ['production', '--rollback'],
    'unknown argument: --rollback',
  ],
  ['verifyDeployment.sh', ['staging', 'db'], 'unknown argument: db'],
  [
    'verifyDeployment.sh',
    ['staging', 'production'],
    'not staging and production',
  ],
  ['putApiSecrets.sh', ['--force'], 'unknown argument: --force'],
])('%s %j is a usage error', (script, args, message) => {
  const result = run(checkout(), script, args);
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain(message);
  expect(result.stderr).toContain(`Usage: ${script}`);
  expect(result.calls).toEqual([]);
});

test('--help prints usage', () => {
  const result = run(checkout(), 'deployProduction.sh', ['--help']);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain(
    'Usage: deployProduction.sh [--dry-run] [--rollback]'
  );
  expect(result.calls).toEqual([]);
});

const SECRETS = [
  'GITHUB_CLIENT_ID=github-id',
  'GITHUB_CLIENT_SECRET=github-secret',
  'GOOGLE_CLIENT_ID=google-id',
  'GOOGLE_CLIENT_SECRET=google-secret',
];

function withSecrets(tier: string, lines: readonly string[]): Checkout {
  const clone = checkout();
  mkdirSync(path.join(clone.repo, '.secrets', tier), {recursive: true});
  writeFileSync(
    path.join(clone.repo, '.secrets', tier, 'worker.env'),
    `${lines.join('\n')}\n`
  );
  return clone;
}

test.each([
  ['staging', 'staging'],
  ['production', 'prod'],
])("putApiSecrets uploads %s's OAuth secrets alone, unprinted", (env, tier) => {
  const clone = withSecrets(tier, ['# A comment', ...SECRETS, 'OTHER=x']);
  const result = run(clone, 'putApiSecrets.sh', [env]);
  expect(result.exitCode).toBe(0);
  expect(result.calls).toEqual([wrangler('backend-v2', env, 'secret bulk')]);
  expect(readFileSync(path.join(clone.dir, 'stdin'), 'utf8')).toBe(
    `${SECRETS.join('\n')}\n`
  );
  expect(result.stdout + result.stderr).not.toMatch(/github-|google-/);
});

test('putApiSecrets refuses a tier without worker.env', () => {
  const result = run(checkout(), 'putApiSecrets.sh', ['production']);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('.secrets/prod/worker.env is missing');
  expect(result.calls).toEqual([]);
});

test('putApiSecrets refuses a file missing a secret', () => {
  const clone = withSecrets('staging', SECRETS.slice(1));
  const result = run(clone, 'putApiSecrets.sh', ['staging']);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('no value for GITHUB_CLIENT_ID');
  expect(result.calls).toEqual([]);
});

test('a putApiSecrets dry run names the secrets and uploads nothing', () => {
  const clone = withSecrets('prod', SECRETS);
  const result = run(clone, 'putApiSecrets.sh', ['production', '--dry-run']);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain('GOOGLE_CLIENT_SECRET');
  expect(result.stdout).not.toMatch(/github-|google-/);
  expect(result.calls).toEqual([]);
});

test('every root deploy and dev script runs a script that exists', () => {
  const root = path.resolve(import.meta.dirname, '../..');
  const {scripts} = JSON.parse(
    readFileSync(path.join(root, 'package.json'), 'utf8')
  ) as {scripts: Record<string, string>};
  const launchers = Object.entries(scripts).filter(([name]) =>
    /^(deploy|dev):/.test(name)
  );
  expect(launchers.length).toBeGreaterThan(0);
  for (const [name, command] of launchers) {
    const file = /^sh (scripts\/\S+\.sh)$/.exec(command)?.[1];
    expect({
      name,
      exists: Boolean(file && existsSync(path.join(root, file))),
    }).toEqual({name, exists: true});
  }
});

// The stubs answer any package script, so check the real manifests name the
// ones the deploys and launchers run.
test.each([
  [
    'backend-v2',
    ['deploy:staging', 'deploy:production', 'dev', 'db:migrate:local'],
  ],
  [
    'frontend',
    [
      'build:staging',
      'build:production',
      'deploy:staging',
      'deploy:production',
      'dev',
    ],
  ],
  [
    'website',
    [
      'build:staging',
      'build:production',
      'deploy:staging',
      'deploy:production',
      'dev',
    ],
  ],
])(
  'packages/%s has the scripts the deploys and launchers run',
  (pkg, names) => {
    const root = path.resolve(import.meta.dirname, '../..');
    const {scripts} = JSON.parse(
      readFileSync(path.join(root, 'packages', pkg, 'package.json'), 'utf8')
    ) as {scripts: Record<string, string>};
    expect(names.filter(name => !(name in scripts))).toEqual([]);
  }
);
