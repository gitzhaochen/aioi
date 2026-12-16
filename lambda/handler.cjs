'use strict';

/**
 * AWS Lambda bridge: API Gateway HTTP API (payload v2) -> Node http.Server ->
 * Next.js standalone request handler.
 *
 * Keeping this bridge in the repository, rather than relying on a Lambda Web
 * Adapter layer, means the deployment does not depend on a region-specific
 * public layer ARN and can be exercised locally with synthetic events.
 */
const http = require('node:http');
const path = require('node:path');
const { parse } = require('node:url');
const serverless = require('serverless-http');

const CLIENT_IP_HEADER = 'x-claim-client-ip';

let handlerPromise = null;

function createHandler() {
  process.env.NODE_ENV = 'production';
  process.chdir(__dirname);

  // The generated standalone server embeds its config in server.js. Load the
  // same config for the programmatic Next server.
  const requiredServerFiles = require(path.join(__dirname, '.next', 'required-server-files.json'));
  process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(requiredServerFiles.config);

  const next = require('next');
  const app = next({
    dev: false,
    dir: __dirname,
    conf: requiredServerFiles.config,
    hostname: '0.0.0.0',
    port: 3000,
  });
  const handle = app.getRequestHandler();

  return app.prepare().then(() => {
    const server = http.createServer((req, res) => {
      const parsedUrl = parse(req.url || '/', true);
      Promise.resolve(handle(req, res, parsedUrl)).catch((error) => {
        // Do not log request URLs or bodies: they can contain personal data.
        console.error(
          '[lambda] request failed',
          error instanceof Error ? error.name : 'UnknownError',
        );
        if (!res.headersSent) {
          res.statusCode = 500;
          res.setHeader('content-type', 'application/json; charset=utf-8');
          res.end(
            JSON.stringify({
              error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' },
            }),
          );
        } else {
          res.destroy();
        }
      });
    });

    return serverless(server, { binary: false });
  });
}

function getHandler() {
  if (!handlerPromise) {
    handlerPromise = createHandler().catch((error) => {
      handlerPromise = null;
      throw error;
    });
  }
  return handlerPromise;
}

/**
 * API Gateway HTTP API v2 events have no body key on GET requests, which
 * serverless-http rejects. Normalise that and inject the trusted client IP and
 * host used by the CORS/rate-limit layer. Any client-supplied copies of the
 * trusted headers are removed first.
 */
function normalizeEvent(event) {
  if (!event || typeof event !== 'object' || event.version !== '2.0') return event;

  const sourceHeaders = event.headers && typeof event.headers === 'object' ? event.headers : {};
  const headers = {};
  for (const [key, value] of Object.entries(sourceHeaders)) {
    const lower = key.toLowerCase();
    if (
      lower === CLIENT_IP_HEADER ||
      lower === 'host' ||
      lower === 'x-forwarded-host' ||
      lower === 'x-forwarded-proto'
    ) {
      continue;
    }
    headers[lower] = Array.isArray(value) ? value.join(', ') : String(value);
  }

  const httpContext =
    event.requestContext && event.requestContext.http ? event.requestContext.http : {};
  const domainName =
    (typeof httpContext.domainName === 'string' && httpContext.domainName) ||
    (typeof event.requestContext?.domainName === 'string' && event.requestContext.domainName) ||
    null;

  if (domainName) {
    headers.host = domainName;
    headers['x-forwarded-host'] = domainName;
  }
  headers['x-forwarded-proto'] = 'https';
  if (typeof httpContext.sourceIp === 'string' && httpContext.sourceIp.length > 0) {
    headers[CLIENT_IP_HEADER] = httpContext.sourceIp;
  }

  return {
    ...event,
    headers,
    rawPath: event.rawPath || httpContext.path || '/',
    rawQueryString: event.rawQueryString || '',
    body: event.body === undefined || event.body === null ? '' : event.body,
  };
}

exports.handler = async (event, context) => {
  const handler = await getHandler();
  return handler(normalizeEvent(event), context);
};

exports.__test = {
  normalizeEvent,
};
