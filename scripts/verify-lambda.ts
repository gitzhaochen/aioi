import { existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const standalone = path.join(root, '.next', 'standalone');
const handlerPath = path.join(standalone, 'handler.cjs');

if (!existsSync(handlerPath)) {
  throw new Error('Run "npm run build:lambda" before verifying the Lambda handler.');
}

process.env.DATA_DIR = path.join(standalone, 'data');
process.env.LOG_LEVEL = 'info';
process.chdir(standalone);

const require = createRequire(import.meta.url);
const { handler } = require(handlerPath) as {
  handler: (
    event: unknown,
    context: unknown,
  ) => Promise<{ statusCode: number; headers?: Record<string, string>; body?: string }>;
};

const host = 'verify-api.execute-api.ap-southeast-6.amazonaws.com';

function event(options: {
  method: string;
  path: string;
  body?: unknown;
  origin?: string;
}): unknown {
  const headers: Record<string, string> = {
    host,
    'user-agent': 'verify-lambda',
    accept: '*/*',
  };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.origin) headers.origin = options.origin;

  return {
    version: '2.0',
    routeKey: '$default',
    rawPath: options.path,
    rawQueryString: '',
    headers,
    requestContext: {
      accountId: '123456789012',
      apiId: 'verify',
      domainName: host,
      domainPrefix: 'verify',
      requestId: `verify-${Math.random().toString(36).slice(2)}`,
      routeKey: '$default',
      stage: '$default',
      time: new Date().toISOString(),
      timeEpoch: Date.now(),
      http: {
        method: options.method,
        path: options.path,
        protocol: 'HTTP/1.1',
        sourceIp: '203.0.113.10',
        userAgent: 'verify-lambda',
      },
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    isBase64Encoded: false,
  };
}

async function run(): Promise<void> {
  const health = await handler(
    event({ method: 'GET', path: '/v1/health', origin: `https://${host}` }),
    {},
  );
  console.log(`GET /v1/health -> ${health.statusCode}`);
  console.log(health.body ?? '');
  if (health.statusCode !== 200) process.exitCode = 1;

  const page = await handler(event({ method: 'GET', path: '/' }), {});
  console.log(
    `GET / -> ${page.statusCode} (${(page.body ?? '').includes('Find repairers') ? 'title found' : 'title missing'})`,
  );
  if (page.statusCode !== 200) process.exitCode = 1;

  const locate = await handler(
    event({
      method: 'POST',
      path: '/v1/locate',
      body: { address: '1 Queen Street, Auckland Central, Auckland 1010' },
      origin: `https://${host}`,
    }),
    {},
  );
  console.log(`POST /v1/locate -> ${locate.statusCode}`);
  console.log(locate.body ?? '');
  if (locate.statusCode !== 200) process.exitCode = 1;
}

run()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    // The programmatic Next server can leave timers behind; end the verification
    // process explicitly once both invocations have completed.
    setImmediate(() => process.exit(process.exitCode ?? 0));
  });
