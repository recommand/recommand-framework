import "./env";
import { Hono } from "hono";
import dotenv from "dotenv";
import { getApps } from "./lib/app";
import { attachApps } from "./lib/attach";
import { migrateAllApps } from "./lib/migrate";
import { proxy } from "hono/proxy";
import { serveStatic } from "@hono/bun";
import fs from "fs/promises";
import path from "path";
import { openAPIRouteHandler } from "hono-openapi";
import { Scalar } from "@scalar/hono-api-reference";
import { actionFailure } from "./lib/utils";
import { getAppIdentity } from "./lib/app-identity";
import { createErrorHandler } from "./lib/error-handler";
import { allowOwnOrigin, rejectCrossSiteRequests } from "./lib/cross-site";
import { forbidContentSniffing } from "./lib/content-type-options";
import { redirectPages } from "./lib/redirect-pages";

const isDev = process.env.NODE_ENV === "development";

const hono = new Hono();

hono.use(forbidContentSniffing());
hono.use(allowOwnOrigin(process.env.BASE_URL!));
hono.use(rejectCrossSiteRequests({ baseUrl: process.env.BASE_URL!, sessionCookie: "session" }));

const apps = await getApps();
// Create a framework app object for migrations
const frameworkApp = {
  name: "__recommand_framework",
  absolutePath: __dirname,
};

// Load per-package .env files (override root values)
for (const app of [frameworkApp, ...apps]) {
  const envPath = path.resolve(app.absolutePath, ".env");
  dotenv.config({ path: envPath, override: true });
}

// Run all migrations chronologically across all apps
await migrateAllApps([frameworkApp, ...apps]);

// Attach in reverse order to preserve route overrides, then start background work.
let { indexOverride } = await attachApps(apps.reverse(), hono);

// For all /api/* routes that have no definition, return a 404
hono.all("/api/*", (c) => {
  return c.json(actionFailure("Not found"), 404);
});

hono.onError(createErrorHandler({ isDev }));

// The product name from the deployment's app identity (recommand.app).
const { name: appName } = getAppIdentity();

hono.get(
  "/openapi",
  openAPIRouteHandler(hono, {
    // An `Output` component is written over its input form, so the two don't
    // repeat each other's inline enumerations.
    composeOutputComponents: true,
    defaultValidationErrorResponse: false,
    documentation: {
      info: {
        title: `${appName} API`,
        version: "1.0.0",
        description: `Welcome to the ${appName} API documentation.`,
      },
      servers: [{ url: process.env.BASE_URL!, description: `${appName} API` }],
      components: {
        securitySchemes: {
          httpBasic: {
            type: "http",
            scheme: "basic",
            description:
              `Basic API key authentication. Create a new API key and secret in the ${appName} dashboard.`,
          },
          jwt: {
            bearerFormat: "JWT",
            description:
              `JWT authentication. Create a new JWT token in the ${appName} dashboard.`,
            scheme: "bearer",
            type: "http",
          },
        },
      },
      security: [{ httpBasic: [] }, { jwt: [] }],
    },
  })
);

hono.get(
  "/api-reference",
  Scalar({
    theme: "saturn",
    pageTitle: `${appName} API Documentation`,
    url: "/openapi",
    generateOperationSlug: (operation) => `${operation.method}${operation.path}`,
    hideClientButton: true,
    authentication: {
      preferredSecurityScheme: "httpBasic",
      securitySchemes: {
        httpBasic: {
          username: "key_xxx (replace with your API key)",
          password: "secret_xxx (replace with your API secret)",
        },
      },
    },
  })
);

// For backwards compatibility, redirect /docs to /api-reference
hono.get("/docs", (c) => {
  return c.redirect("/api-reference");
});

// What is left are the pages of the app, and their files
hono.get("*", redirectPages({ baseUrl: process.env.BASE_URL!, hosts: process.env.REDIRECT_HOSTS }));

if (isDev) {
  // For all other routes, proxy to the app on port 5173
  hono.all("*", async (c) => {
    // If the indexOverride is set, and the request has no extension (.) and no @, serve the indexOverride
    if (
      indexOverride &&
      !c.req.path.includes(".") &&
      !c.req.path.includes("@")
    ) {
      const indexHtml = await fs.readFile(indexOverride, "utf-8");
      // Add the react refresh script
      const script = `<script type="module">
import RefreshRuntime from "/@react-refresh"
RefreshRuntime.injectIntoGlobalHook(window)
window.$RefreshReg$ = () => {}
window.$RefreshSig$ = () => (type) => type
window.__vite_plugin_react_preamble_installed__ = true
</script>`;
      let newIndexHtml = indexHtml.replace("</head>", script + "</head>");

      // Add the module script to the body
      const moduleScript = `<script type="module" src="/src/main.tsx"></script>`;
      newIndexHtml = newIndexHtml.replace("</body>", moduleScript + "</body>");
      return c.html(newIndexHtml);
    }

    const response = await proxy(`http://localhost:5173/${c.req.path}`, {
      ...c.req,
    });

    // Add cache control headers to the response
    response.headers.set(
      "Cache-Control",
      "no-store, no-cache, must-revalidate, proxy-revalidate"
    );
    response.headers.set("Pragma", "no-cache");
    response.headers.set("Expires", "0");

    return response;
  });
} else {
  // For all other routes, return static files from the dist folder
  const distPath = path.resolve("./app/dist");
  const publicDirFilenames = await fs.readdir(distPath);

  // As the indexOverride does not have the correct script and stylesheet tags, we need to copy those from the index.html in the dist folder
  if (indexOverride) {
    const distIndexHtml = await fs.readFile(
      path.join(distPath, "index.html"),
      "utf-8"
    );
    const overrideIndexHtml = await fs.readFile(indexOverride, "utf-8");
    // Get the <script type="module" ... and <link rel="stylesheet" ... tags
    const distScript = distIndexHtml.match(
      /<script type="module"[^>]*>.*?<\/script>/g
    );
    const distStylesheet = distIndexHtml.match(/<link rel="stylesheet"[^>]*>/g);
    // Add those to the overrideIndexHtml
    const newOverrideIndexHtml = overrideIndexHtml.replace(
      "</head>",
      (distScript?.toString() ?? "") +
        (distStylesheet?.toString() ?? "") +
        "</head>"
    );
    // Write the overrideIndexHtml to the dist folder as index_override.html
    indexOverride = path.join(distPath, "index_override.html");
    await fs.writeFile(indexOverride, newOverrideIndexHtml);
  }

  hono.get(
    "*",
    serveStatic({
      root: "/",
      rewriteRequestPath: (requestPath) => {
        // Normalize the path to prevent directory traversal
        const normalizedPath = path
          .normalize(requestPath)
          .replace(/^(\.\.(\/|\\|$))+/, "");

        // Resolve the full path
        const fullPath = path.join(distPath, normalizedPath);

        // Ensure the resolved path is within the dist directory
        if (!fullPath.startsWith(distPath)) {
          return (
            indexOverride || path.join(process.cwd(), "app/dist/index.html")
          );
        }

        // Check if the file exists in the dist directory
        const relativePath = path.relative(distPath, fullPath);
        if (publicDirFilenames.includes(relativePath.split(path.sep)[0])) {
          return path.join(process.cwd(), "app/dist", normalizedPath);
        }

        // Clients probe well-known URIs (RFC 8615), for example for OAuth
        // discovery. index.html would answer with a 200 and claim the
        // document exists, so these stay unresolved and 404 below.
        if (normalizedPath.startsWith("/.well-known/")) {
          return fullPath;
        }

        // Default to index.html for all other routes
        return indexOverride || path.join(process.cwd(), "app/dist/index.html");
      },
    })
  );

  hono.get("/.well-known/*", (c) => {
    return c.json(actionFailure("Not found"), 404);
  });
}

const DEFAULT_PORT = 3000;
const MAX_PORT_ATTEMPTS = 10;

function serve(port: number) {
  Bun.serve({
    fetch: hono.fetch,
    idleTimeout: 0,
    port,
    maxRequestBodySize: 500 * 1024 * 1024, // 500MB
  });
  process.env.PORT = String(port);
  console.log(`Server running on http://localhost:${port}`);
}

if (isDev) {
  let port = DEFAULT_PORT;
  for (let i = 0; i < MAX_PORT_ATTEMPTS; i++) {
    try {
      serve(port);
      break;
    } catch (e: any) {
      if (e?.code === "EADDRINUSE") {
        console.warn(`Port ${port} is in use, trying ${port + 1}...`);
        port++;
      } else {
        throw e;
      }
    }
  }
} else {
  serve(DEFAULT_PORT);
}
