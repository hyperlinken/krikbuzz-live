import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Express, RequestHandler } from 'express';
import express from 'express';
import helmet from 'helmet';
import type { Logger } from '../log.ts';
import { fromRoot } from '../root.ts';
import { errorHandler, notFound } from './errors.ts';

const WEB_ROOT = fromRoot('apps/web/dist');

export const securityHeaders = helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      connectSrc: ["'self'", 'ws:', 'wss:'],
      imgSrc: ["'self'", 'data:'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
    },
  },
});

function logRequests(log: Logger): RequestHandler {
  return (request, response, next) => {
    const started = performance.now();
    const requestId = randomUUID();
    response.set('X-Request-Id', requestId);
    response.on('finish', () => {
      log.info(
        {
          requestId,
          method: request.method,
          // Without the query string. Bodies and headers are never logged either.
          path: request.originalUrl.split('?')[0],
          status: response.statusCode,
          ms: Math.round(performance.now() - started),
        },
        'request',
      );
    });
    next();
  };
}

/** Limits are counted per address, so it matters that a proxy's address is not taken for a fan's. */
function checkProxies(log: Logger, trusted: number): RequestHandler {
  let told = false;
  return (request, _response, next) => {
    const addresses = request.get('x-forwarded-for')?.split(',').length ?? 0;
    if (addresses > trusted && !told) {
      told = true;
      log.warn(
        { TRUST_PROXY: trusted, addresses },
        'fans may be sharing one rate limit: set TRUST_PROXY to the number of proxies in front',
      );
    }
    next();
  };
}

/** The built web app. Hashed assets are cached for good, and everything else is revalidated. */
function webApp(): RequestHandler[] {
  if (!existsSync(path.join(WEB_ROOT, 'index.html'))) return [];
  const cacheControl = (file: string) =>
    file.includes(`${path.sep}assets${path.sep}`)
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';
  return [
    express.static(WEB_ROOT, {
      setHeaders: (response, file) => response.set('Cache-Control', cacheControl(file)),
    }),
    (request, response, next) => {
      if (request.method !== 'GET' || !request.accepts('html')) return next();
      response.set('Cache-Control', 'no-cache').sendFile(path.join(WEB_ROOT, 'index.html'));
    },
  ];
}

export interface AppOptions {
  log: Logger;
  trustProxy: number;
  /** Mounted under /api, in order. */
  routes: Array<[prefix: string, handler: RequestHandler]>;
}

export function createApp({ log, trustProxy, routes }: AppOptions): Express {
  const app = express();
  app.set('trust proxy', trustProxy);
  app.set('etag', false);
  app.use(securityHeaders);

  const api = express.Router();
  api.use(logRequests(log), checkProxies(log, trustProxy));
  api.use((_request, response, next) => {
    response.set('Cache-Control', 'no-store');
    next();
  });
  api.use(express.json({ limit: '8kb' }));
  for (const [prefix, handler] of routes) api.use(prefix, handler);
  api.use(notFound);

  app.use('/api', api);
  app.use(...webApp(), notFound);
  app.use(errorHandler(log));
  return app;
}
