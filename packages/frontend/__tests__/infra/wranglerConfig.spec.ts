import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';
import {getOAuthRedirectUrl} from '../../src/lib/oauth';
import {stubEnvironment} from '../util/environment';

const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

// wrangler.jsonc allows comments; strip line comments outside strings.
const config = JSON.parse(
  read('../../wrangler.jsonc')
    .split('\n')
    .map(line => line.replace(/^\s*\/\/.*$/, ''))
    .join('\n')
) as {
  main: string;
  upload_source_maps: boolean;
  compatibility_flags: string[];
  assets: {directory: string; binding: string; not_found_handling: string};
  env: Record<
    string,
    {
      workers_dev: boolean;
      routes: Array<{pattern: string; custom_domain: boolean}>;
    }
  >;
};

describe('wrangler.jsonc', () => {
  it('serves the Vite build as a single-page app', () => {
    expect(read('../../vite.config.ts')).toContain("outDir: 'build'");
    expect(config.assets).toEqual({
      directory: './build',
      binding: 'ASSETS',
      not_found_handling: 'single-page-application',
    });
    // The Worker answers what no file matches, navigations included.
    expect(config.main).toBe('worker/index.ts');
    expect(config.upload_source_maps).toBe(false);
    expect(config.compatibility_flags).toEqual([
      'assets_navigation_has_no_effect',
    ]);
  });

  // OAuth returns to the app's own origin, so the app must be served there,
  // and only there (the hostname picks the environment, so not workers.dev).
  it.each(['staging', 'production'])(
    'serves %s only on the host its OAuth callbacks return to',
    env => {
      stubEnvironment(env);
      const host = new URL(getOAuthRedirectUrl('github')).host;
      expect(config.env[env]?.routes).toEqual([
        {pattern: host, custom_domain: true},
      ]);
      expect(config.env[env]?.workers_dev).toBe(false);
    }
  );
});
