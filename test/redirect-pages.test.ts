import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { redirectPages } from "../lib/redirect-pages";

const BASE_URL = "https://app.example.com";
const PAGE = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

const createApp = (hosts?: string) => {
  const app = new Hono();
  app.get("/api/data", (c) => c.json({ ok: true }));
  app.get("*", redirectPages({ baseUrl: BASE_URL, hosts }));
  app.all("*", (c) => c.html("the app"));

  return app;
};
const open = (url: string, { accept = PAGE, hosts = "old.example.com, OLDER.example.com", method = "GET" } = {}) =>
  createApp(hosts).request(url, { headers: { Accept: accept }, method });

describe("opening the app on another host", () => {
  test("goes to the same page on the app's own host", async () => {
    for (const host of ["old.example.com", "older.example.com"]) {
      const response = await open(`https://${host}/oauth/authorize?client_id=a%20b&state=x`);
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("https://app.example.com/oauth/authorize?client_id=a%20b&state=x");
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect((await open("https://old.example.com/", { method: "HEAD" })).status).toBe(302);
  });

  test("can't be sent to another site", async () => {
    const location = (await open("https://old.example.com//evil.example.org/login")).headers.get("location")!;
    expect(new URL(location).origin).toBe(BASE_URL);
  });

  test("leaves the API, files and other requests alone", async () => {
    expect((await open("https://old.example.com/api/data")).status).toBe(200);
    expect((await open("https://old.example.com/assets/index.js", { accept: "*/*" })).status).toBe(200);
    expect((await open("https://old.example.com/login", { method: "POST" })).status).toBe(200);
    expect((await createApp("old.example.com").request("https://old.example.com/login")).status).toBe(200);
  });

  test("doesn't happen on the app's own host, on a host that isn't listed, or without the setting", async () => {
    expect((await open("https://app.example.com/login", { hosts: "app.example.com,old.example.com" })).status).toBe(200);
    expect((await open("https://health.example.com/login")).status).toBe(200);
    expect((await open("https://old.example.com/login", { hosts: "" })).status).toBe(200);
    expect((await createApp().request("https://old.example.com/login", { headers: { Accept: PAGE } })).status).toBe(200);
  });
});
