/**
 * Runs only when no file of the build matches (Workers serve assets first),
 * page navigations included (`assets_navigation_has_no_effect` in
 * wrangler.jsonc). Every such path is a client route and gets the app shell,
 * except a missing file under /assets/. While a deploy spreads, a new page can
 * ask a server that does not have its files yet; the shell with status 200
 * would pass for the file, and the service worker would store it. A 404 that
 * nothing stores lets the next load ask again.
 */
interface Env {
  ASSETS: {fetch: (request: Request) => Promise<Response>};
}

// Vite puts fingerprinted files directly under /assets/ (`[name]-[hash].[ext]`,
// 8 base64url characters); hosting.spec.ts checks every emitted asset shape
// against this pattern. Other paths under /assets/ are pages of a user named
// `assets` (`/:user/:tag`, `/:user/tags/~.`, `/:user/tags/~..`,
// src/lib/router/route.ts); only a tag matching the fingerprint shape collides.
const ASSET_FILE = /^\/assets\/[^/.][^/]*-[A-Za-z0-9_-]{8}\.(?:js|css|svg)$/;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!ASSET_FILE.test(new URL(request.url).pathname)) {
      return env.ASSETS.fetch(request);
    }
    // The build's _headers reaches only static assets, not this response.
    return new Response('Not found\n', {
      status: 404,
      headers: {
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  },
};
