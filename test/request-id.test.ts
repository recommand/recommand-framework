import { expect, test } from "bun:test";
import { Hono } from "hono";
import { routePath } from "hono/route";
import { createErrorHandler } from "../lib/error-handler";
import { type ApiResponseInfo, observeApiResponses, REQUEST_ID_HEADER, requestId, summarizeErrors } from "../lib/request-id";
import { actionFailure, actionSuccess } from "../lib/utils";

const observed: { info: ApiResponseInfo; route: string }[] = [];
observeApiResponses((c, info) => observed.push({ info, route: routePath(c) }));

function app() {
  const hono = new Hono();
  hono.use("/api/*", requestId());
  const sub = new Hono();
  sub.get("/documents/:id", (c) => c.json(actionSuccess({ id: c.req.param("id") })));
  sub.get("/missing", (c) => c.json(actionFailure("Not found"), 404));
  sub.get("/crash", () => {
    throw new Error("boom");
  });
  sub.get("/text", (c) => c.text("Nope", 400));
  hono.route("/api/v1", sub);
  hono.all("/api/*", (c) => c.json(actionFailure("Not found"), 404));
  hono.onError(createErrorHandler({ isDev: false }));
  return hono;
}

test("a response carries a new request ID, not the one the client sent", async () => {
  const response = await app().request("/api/v1/documents/doc_1", { headers: { [REQUEST_ID_HEADER]: "req_mine", "x-request-id": "mine" } });

  const id = response.headers.get(REQUEST_ID_HEADER);
  expect(id).toMatch(/^req_[0-9A-Z]{26}$/);
  expect(await response.json()).toEqual({ success: true, id: "doc_1" });

  const other = await app().request("/api/v1/documents/doc_1");
  expect(other.headers.get(REQUEST_ID_HEADER)).not.toBe(id);
});

test("a failure carries the request ID in its body as well", async () => {
  const response = await app().request("/api/v1/missing");

  const id = response.headers.get(REQUEST_ID_HEADER);
  expect(response.status).toBe(404);
  expect(response.headers.get("content-type")).toStartWith("application/json");
  expect(await response.json()).toEqual({ success: false, errors: { root: ["Not found"] }, requestId: id });
});

test("an error that escaped the route gets a request ID too", async () => {
  const response = await app().request("/api/v1/crash");

  expect(response.status).toBe(500);
  expect((await response.json()).requestId).toBe(response.headers.get(REQUEST_ID_HEADER));
});

test("a body that is not an action failure is left as it is", async () => {
  const response = await app().request("/api/v1/text");

  expect(await response.text()).toBe("Nope");
  expect(response.headers.get(REQUEST_ID_HEADER)).toStartWith("req_");
});

test("observers learn the request ID, the route that answered and the error", async () => {
  observed.length = 0;
  const response = await app().request("/api/v1/missing");

  expect(observed).toHaveLength(1);
  expect(observed[0].route).toBe("/api/v1/missing");
  expect(observed[0].info.requestId).toBe(response.headers.get(REQUEST_ID_HEADER)!);
  expect(observed[0].info.errorMessage).toBe("Not found");
  expect(observed[0].info.durationMs).toBeGreaterThanOrEqual(0);

  observed.length = 0;
  await app().request("/api/v1/documents/doc_1");
  expect(observed[0].route).toBe("/api/v1/documents/:id");
  expect(observed[0].info.errorMessage).toBeNull();
});

test("errors are summarized on one line", () => {
  expect(summarizeErrors({ root: ["Not found"] })).toBe("Not found");
  expect(summarizeErrors({ name: ["Required"], type: ["Invalid", "Too short"] })).toBe("name: Required; type: Invalid; type: Too short");
  expect(summarizeErrors({ city: ["city: Required"] })).toBe("city: Required");
  expect(summarizeErrors({ name: undefined })).toBeNull();
  expect(summarizeErrors("oops")).toBeNull();
  expect(summarizeErrors({ root: ["x".repeat(2_000)] })).toHaveLength(1_000);
});
