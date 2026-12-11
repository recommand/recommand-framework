import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, isAbsolute, join, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { readAppIdentity } from '../app-identity';

const VIRTUAL_ID = 'virtual:recommand-app';
const RESOLVED_ID = `\0${VIRTUAL_ID}`;

/** The files in the identity, which the client imports as asset URLs. */
const FILE_KEYS = ['favicon', 'logo', 'logoDark', 'sidebarLogo'] as const;

/** The content types of the favicon formats browsers take. */
const FAVICON_TYPES: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/**
 * Brings the deployment's app identity (`recommand.app`, see
 * lib/app-identity.ts) to the client: the page title and the favicon link in
 * index.html, and a `virtual:recommand-app` module with the name, contact
 * details and the URLs of the favicon and logos, which Vite serves and bundles
 * as assets.
 *
 * The favicon is also served at a fixed path, `/favicon.svg` for an SVG, and
 * index.html links that path. Browsers, crawlers and link previews that do not
 * run the app's script still find it there.
 */
export default function AppIdentityPlugin(): Plugin {
  const deploymentRoot = resolve(process.cwd(), '../..');
  const require = createRequire(join(deploymentRoot, 'package.json'));
  const identity = readAppIdentity(deploymentRoot);
  const resolveFile = (file: string) =>
    file.startsWith('.') || isAbsolute(file)
      ? resolve(deploymentRoot, file)
      : require.resolve(file);

  const faviconFile = identity.favicon ? resolveFile(identity.favicon) : undefined;
  const faviconExtension = faviconFile ? extname(faviconFile).toLowerCase() : '';
  const faviconType = FAVICON_TYPES[faviconExtension];
  if (faviconFile && !faviconType) {
    throw new Error(
      `recommand.app.favicon must be an SVG, PNG or ICO file, not ${identity.favicon}`,
    );
  }
  const faviconPath = faviconFile ? `/favicon${faviconExtension}` : undefined;

  return {
    name: 'recommand-app-identity',

    configureServer(server) {
      if (!faviconFile || !faviconPath) return;
      server.middlewares.use(faviconPath, (_request, response) => {
        response.setHeader('Content-Type', faviconType);
        response.end(readFileSync(faviconFile));
      });
    },

    generateBundle() {
      if (!faviconFile || !faviconPath) return;
      this.emitFile({
        type: 'asset',
        fileName: faviconPath.slice(1),
        source: readFileSync(faviconFile),
      });
    },

    resolveId(id) {
      if (id === VIRTUAL_ID) return RESOLVED_ID;
    },

    load(id) {
      if (id !== RESOLVED_ID) return;
      const imports: string[] = [];
      const files: string[] = [];
      for (const key of FILE_KEYS) {
        const file = identity[key];
        if (!file) continue;
        imports.push(`import ${key} from ${JSON.stringify(`${resolveFile(file)}?url`)};`);
        files.push(key);
      }
      const { name, supportEmail, website } = identity;
      return [
        ...imports,
        `export const app = { ...${JSON.stringify({ name, supportEmail, website })}, ${files.join(', ')} };`,
        'export default app;',
      ].join('\n');
    },

    transformIndexHtml(html) {
      return {
        html: html.replace(/<title>.*<\/title>/, `<title>${escapeHtml(identity.name)}</title>`),
        tags: faviconPath
          ? [
              {
                tag: 'link',
                attrs: { rel: 'icon', type: faviconType, href: faviconPath },
                injectTo: 'head',
              },
            ]
          : [],
      };
    },
  };
}

function escapeHtml(text: string) {
  return text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
}
