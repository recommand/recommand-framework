import type { Hono } from "hono";
import { hc } from "hono/client";

type UnauthorizedHandler = () => void;

let unauthorizedHandler: UnauthorizedHandler | null = null;

/**
 * Registers what to do when the app's own API answers 401 to a request made
 * with the browser's session cookie, for example sending the user to the login
 * page once their session has expired. The handler decides whether the 401
 * really means the session is gone; a later call replaces an earlier one.
 */
export function onUnauthorized(handler: UnauthorizedHandler | null) {
  unauthorizedHandler = handler;
}

/** Whether a request goes to this app's own API, `/api/...` on the page's origin. */
function isOwnApiRequest(input: RequestInfo | URL): boolean {
  if (typeof location === "undefined") return false;
  try {
    const url = new URL(input instanceof Request ? input.url : input, location.origin);
    return url.origin === location.origin && url.pathname.startsWith("/api/");
  } catch {
    return false;
  }
}

/**
 * Whether the request authenticates itself, with an API key or an OAuth token,
 * rather than with the session cookie. Its 401 says nothing about the session.
 */
function sendsAuthorizationHeader(input: RequestInfo | URL, init?: RequestInit): boolean {
  if (init?.headers && new Headers(init.headers).has("Authorization")) return true;
  return input instanceof Request && input.headers.has("Authorization");
}

/**
 * `fetch` for calls from the app to its own API. It behaves exactly like
 * `fetch`, and hands a 401 on a cookie-authenticated request to the handler
 * registered with `onUnauthorized`. The caller still gets the response.
 */
export const appFetch: typeof fetch = Object.assign(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await fetch(input, init);
    if (
      response.status === 401 &&
      unauthorizedHandler &&
      isOwnApiRequest(input) &&
      !sendsAuthorizationHeader(input, init)
    ) {
      unauthorizedHandler();
    }
    return response;
  },
  { preconnect: fetch.preconnect }
);

/**
 * Create a Recommand client for the given url
 * @param url The url of the Recommand app
 * @returns A client for the given url
 */
export function rc<T extends Hono<any, any, any>>(url: string) {
  return hc<T>('/api/' + url, { fetch: appFetch });
}
