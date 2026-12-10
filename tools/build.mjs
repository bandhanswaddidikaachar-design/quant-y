import { cp, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'dist');
await mkdir(output, { recursive: true });
await cp(path.join(root, 'apps/web'), path.join(output, 'web'), { recursive: true, force: true });
await cp(path.join(root, 'services/search-adapter/src'), path.join(output, 'search-adapter'), { recursive: true, force: true });
await writeFile(path.join(output, 'build-manifest.json'), JSON.stringify({ product: 'Quanty', moduleSystem: 'ESM', runtime: 'node24', entry: 'search-adapter/server.mjs', webRoot: 'web/index.html' }, null, 2) + '\n');
console.log('Static web and zero-dependency adapter build completed.');
