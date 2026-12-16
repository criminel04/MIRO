// Bundles apps/web with esbuild. Looks for esbuild/react in ./node_modules first, then in SITEBID_TOOLS (default /opt/npm-tools/node_modules).
import { createRequire } from 'node:module';
import { cpSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'); const tools = process.env.SITEBID_TOOLS ?? '/opt/npm-tools/node_modules';
const paths = [join(root, 'node_modules'), tools].filter(existsSync); const require = createRequire(join(root, 'package.json'));
const esbuild = require(require.resolve('esbuild', { paths }));
const out = join(root, 'apps/web/dist'); rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
const prod = process.env.NODE_ENV !== 'development';
await esbuild.build({ entryPoints: { app: join(root, 'apps/web/src/main.tsx') }, bundle: true, outdir: out, format: 'esm', splitting: true, chunkNames: 'chunk-[name]-[hash]', entryNames: '[name]', target: ['es2022'], jsx: 'automatic', minify: prod, sourcemap: false, nodePaths: paths, define: { 'process.env.NODE_ENV': JSON.stringify(prod ? 'production' : 'development') }, loader: { '.css': 'css' }, logLevel: 'info', legalComments: 'none' });
cpSync(join(root, 'apps/web/public'), out, { recursive: true });
console.log('web build complete ->', out);
