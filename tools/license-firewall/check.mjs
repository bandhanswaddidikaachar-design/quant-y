import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ignored = new Set(['.git', 'dist', 'node_modules', 'coverage']);
const textExtensions = new Set(['.css', '.html', '.js', '.json', '.md', '.mjs', '.txt', '.yml', '.yaml', '.xml', '.svg', '']);
const fromCodes = (...codes) => String.fromCharCode(...codes);
const forbiddenProjects = [
  fromCodes(115, 101, 97, 114, 120, 110, 103),
  fromCodes(112, 101, 114, 112, 108, 101, 120, 105, 99, 97),
  fromCodes(111, 112, 101, 110, 105, 109, 45, 115, 100, 107, 45, 99, 111, 114, 101),
];
const restrictedLicenseMarkers = [
  fromCodes(97, 103, 112, 108),
  fromCodes(115, 115, 112, 108),
  fromCodes(98, 117, 115, 108),
];
const directVendorHosts = [
  fromCodes(97, 112, 105, 46, 111, 112, 101, 110, 97, 105, 46, 99, 111, 109),
  fromCodes(97, 112, 105, 46, 97, 110, 116, 104, 114, 111, 112, 105, 99, 46, 99, 111, 109),
  fromCodes(111, 112, 101, 110, 114, 111, 117, 116, 101, 114, 46, 97, 105),
];
const violations = [];
let scanned = 0;

function walk(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (ignored.has(entry.name)) continue;
    const absolute = path.join(directory, entry.name);
    const relative = path.relative(root, absolute).replaceAll('\\', '/');
    if (entry.isDirectory()) {
      if (entry.name === 'ee' || entry.name === fromCodes(101, 110, 116, 101, 114, 112, 114, 105, 115, 101)) {
        violations.push(`${relative}: restricted commercial directory`);
      }
      walk(absolute);
      continue;
    }
    if (!textExtensions.has(path.extname(entry.name)) || statSync(absolute).size > 1_000_000) continue;
    scanned += 1;
    const content = readFileSync(absolute, 'utf8');
    for (const marker of forbiddenProjects) {
      if (content.toLowerCase().includes(marker)) violations.push(`${relative}: blocked project marker`);
    }
    for (const marker of restrictedLicenseMarkers) {
      if (new RegExp(`\\b${marker}\\b`, 'i').test(content)) violations.push(`${relative}: restricted license marker`);
    }
    for (const host of directVendorHosts) {
      if (content.toLowerCase().includes(host)) violations.push(`${relative}: direct model vendor endpoint`);
    }
    if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(content)) violations.push(`${relative}: private key material`);
    if (/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{36,}\b/.test(content)) violations.push(`${relative}: credential-shaped token`);
  }
}

for (const required of ['LICENSE', 'NOTICES.txt', 'REPO_MANIFEST.json', 'package-lock.json']) {
  if (!statSync(path.join(root, required), { throwIfNoEntry: false })?.isFile()) violations.push(`${required}: required governance file is missing`);
}
const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
if (Object.keys(manifest.dependencies ?? {}).length || Object.keys(manifest.devDependencies ?? {}).length) {
  violations.push('package.json: zero-dependency boundary violated');
}
if (manifest.engines?.node !== '>=24 <25') violations.push('package.json: Node 24 engine pin is required');
walk(root);
if (violations.length) {
  console.error(violations.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`Local governance firewall passed (${scanned} files scanned).`);
}
