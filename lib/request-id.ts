import type { Context, MiddlewareHandler } from "hono";
import { ulid } from "ulid";

/** The response header that carries the ID of the request it answers. */
export const REQUEST_ID_HEADER = "Recommand-Request-Id";

/** What the request ID middleware knows about a request once it has been answered. */
export type ApiResponseInfo = {
  requestId: string;
  startedAt: Date;
  durationMs: number;
  /** The messages of a failure response (`success: false`), joined, or null for any other response. */
  errorMessage: string | null;
};

export type ApiResponseObserver = (c: Context, info: ApiResponseInfo) => void;

const observers: ApiResponseObserver[] = [];

/**
 * Calls `observer` after every request under `/api` has been answered, such as
 * to record it. The observer runs before the response is sent, so it must not
 * wait for slow work: it should hand that off and return. An observer that
 * throws is logged and does not change the response.
 */
export function observeApiResponses(observer: ApiResponseObserver) {
  observers.push(observer);
}

/** The ID of the request being handled, set by the request ID middleware. */
export function getRequestId(c: Context): string | null {
  return (c.get("requestId") as string | undefined) ?? null;
}

const MAX_ERROR_MESSAGE_LENGTH = 1_000;

/** The messages of an `actionFailure` body's `errors`, as one line: `Not found`, or `name: Required; type: Invalid`. */
export function summarizeErrors(errors: unknown): string | null {
  if (typeof errors !== "object" || errors === null || Array.isArray(errors)) {
    return null;
  }
  const parts = Object.entries(errors).flatMap(([field, messages]) => {
    const list = (Array.isArray(messages) ? messages : [messages]).filter(
      (message): message is string => typeof message === "string" && message.length > 0
    );
    if (list.length === 0) return [];
    // Some validators already start each message with the field's name
    return field === "root" ? list : list.map((message) => (message.startsWith(`${field}:`) ? message : `${field}: ${message}`));
  });
  if (parts.length === 0) return null;
  const summary = parts.join("; ");
  return summary.length > MAX_ERROR_MESSAGE_LENGTH ? `${summary.slice(0, MAX_ERROR_MESSAGE_LENGTH - 1)}…` : summary;
}

const isJsonResponse = (response: Response) =>
  response.headers.get("content-type")?.toLowerCase().startsWith("application/json") ?? false;

/**
 * Gives every request an ID of ours, returned in the `Recommand-Request-Id`
 * header. An ID the client sends is not used, so the ID always names one
 * request. A failure response (`success: false`) also gets it in its body as
 * `requestId`, for clients that log only the body.
 */
export const requestId = (): MiddlewareHandler => async (c, next) => {
  const id = `req_${ulid()}`;
  c.set("requestId", id);
  const startedAt = new Date();
  const start = performance.now();

  await next();

  const durationMs = Math.round(performance.now() - start);
  let errorMessage: string | null = null;

  if (c.res.status >= 400 && isJsonResponse(c.res)) {
    const body = await c.res
      .clone()
      .json()
      .catch(() => null);
    if (typeof body === "object" && body !== null && !Array.isArray(body) && body.success === false) {
      errorMessage = summarizeErrors(body.errors);
      const { status, statusText } = c.res;
      const headers = new Headers(c.res.headers);
      headers.delete("content-length");
      // Unset first, so Hono does not copy the old response's headers, its length among them, onto the new one.
      c.res = undefined;
      c.res = new Response(JSON.stringify({ ...body, requestId: id }), { status, statusText, headers });
    }
  }

  c.header(REQUEST_ID_HEADER, id);

  for (const observer of observers) {
    try {
      observer(c, { requestId: id, startedAt, durationMs, errorMessage });
    } catch (error) {
      console.error("An API response observer failed", error);
    }
  }
};
