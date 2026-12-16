import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const standalone = path.join(root, '.next', 'standalone');
const staticDir = path.join(root, '.next', 'static');

if (!existsSync(path.join(standalone, 'server.js')) || !existsSync(staticDir)) {
  throw new Error('Next standalone output is missing. Run "npm run build" first.');
}

function removeIfPresent(target: string): void {
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
}

/**
 * Next's tracing can copy workspace files (for example the local docs folder
 * containing the confidential brief) into the standalone output. Only runtime
 * files belong in the Lambda asset.
 */
for (const forbidden of [
  'docs',
  'tests',
  'scripts',
  'infra',
  'cdk.out',
  'README.md',
  'DESIGN.md',
  'AI_USAGE.md',
  'DATA_QUALITY.md',
  'AGENTS.md',
  '.github',
  'package-lock.json',
]) {
  removeIfPresent(path.join(standalone, forbidden));
}

for (const entry of readdirSync(standalone)) {
  if (entry.startsWith('.env')) removeIfPresent(path.join(standalone, entry));
}

// Native image-optimisation packages are unnecessary (next.config disables the
// optimizer) and, if built on macOS, are the wrong platform for Lambda.
removeIfPresent(path.join(standalone, 'node_modules', 'sharp'));
removeIfPresent(path.join(standalone, 'node_modules', '@img'));

// The programmatic handler uses serverless-http; it is not part of Next's
// traced dependency graph, so copy the package (it has no dependencies).
const serverlessHttp = path.join(root, 'node_modules', 'serverless-http');
if (!existsSync(serverlessHttp)) throw new Error('serverless-http is not installed.');
cpSync(serverlessHttp, path.join(standalone, 'node_modules', 'serverless-http'), {
  recursive: true,
});

mkdirSync(path.join(standalone, '.next'), { recursive: true });
cpSync(staticDir, path.join(standalone, '.next', 'static'), { recursive: true });

const publicDir = path.join(root, 'public');
if (existsSync(publicDir)) {
  cpSync(publicDir, path.join(standalone, 'public'), { recursive: true });
}

cpSync(path.join(root, 'data'), path.join(standalone, 'data'), { recursive: true });
cpSync(path.join(root, 'lambda', 'handler.cjs'), path.join(standalone, 'handler.cjs'));

function totalBytes(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir)) {
    const child = path.join(dir, entry);
    const info = statSync(child);
    total += info.isDirectory() ? totalBytes(child) : info.size;
  }
  return total;
}

// Fail loudly if an input artefact could have leaked into the deployment.
if (existsSync(path.join(standalone, 'docs'))) {
  throw new Error('The standalone Lambda asset still contains docs/.');
}

const sizeMb = (totalBytes(standalone) / 1024 / 1024).toFixed(1);
console.log(`Lambda asset ready at ${path.relative(root, standalone)} (${sizeMb} MB unzipped).`);
