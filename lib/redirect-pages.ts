import type { MiddlewareHandler } from "hono";

/**
 * Sends browsers that open a page on one of `hosts`, a comma-separated list, to the same page on the
 * host of `baseUrl`. Sessions and passkeys belong to one host, so the app is best used on only one.
 *
 * Everything else on those hosts keeps working, such as the API and the files of a page that is still
 * open: only a browser opening a page asks for `text/html`.
 */
export const redirectPages = ({ baseUrl, hosts = "" }: { baseUrl: string; hosts?: string }): MiddlewareHandler => {
  const { hostname, origin } = new URL(baseUrl);
  const redirected = new Set(
    hosts
      .split(",")
      .map((host) => host.trim().toLowerCase())
      // Its own host would redirect to itself forever
      .filter((host) => host && host !== hostname)
  );

  return async (c, next) => {
    const url = new URL(c.req.url);
    if (!redirected.has(url.hostname) || !c.req.header("accept")?.includes("text/html")) {
      return next();
    }

    c.header("Cache-Control", "no-store");

    return c.redirect(`${origin}${url.pathname}${url.search}`);
  };
};
