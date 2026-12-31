import path from 'node:path';

import express, { Router } from 'express';
import helmet from 'helmet';

import { env } from '../config/env';
import { buildOpenApiSpec } from './openapi';

const swaggerDistDir = path.dirname(
  require.resolve('swagger-ui-dist/package.json')
);

const SWAGGER_HTML = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>HisabPottro API — Swagger UI</title>
    <link rel="stylesheet" type="text/css" href="/api-docs/swagger-ui.css" />
    <link rel="stylesheet" type="text/css" href="/api-docs/index.css" />
    <link rel="icon" type="image/png" href="/api-docs/favicon-32x32.png" sizes="32x32" />
    <link rel="icon" type="image/png" href="/api-docs/favicon-16x16.png" sizes="16x16" />
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script src="/api-docs/swagger-ui-bundle.js" charset="UTF-8"></script>
    <script src="/api-docs/swagger-ui-standalone-preset.js" charset="UTF-8"></script>
    <script src="/api-docs/swagger-initializer.js" charset="UTF-8"></script>
  </body>
</html>
`;

const SWAGGER_INIT_JS = `window.onload = function () {
  window.ui = SwaggerUIBundle({
    url: '/api-docs/openapi.json',
    dom_id: '#swagger-ui',
    deepLinking: true,
    persistAuthorization: true,
    displayRequestDuration: true,
    docExpansion: 'list',
    filter: true,
    tryItOutEnabled: true,
    presets: [
      SwaggerUIBundle.presets.apis,
      SwaggerUIStandalonePreset,
    ],
    layout: 'StandaloneLayout',
  });
};
`;

const router = Router();

router.use(
  helmet.contentSecurityPolicy({
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:'],
      fontSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      upgradeInsecureRequests: null,
    },
  })
);

router.get('/', (_req, res) => {
  res.type('html').send(SWAGGER_HTML);
});

router.get('/openapi.json', (_req, res) => {
  res.json(buildOpenApiSpec(env.PORT));
});

router.get('/swagger-initializer.js', (_req, res) => {
  res.type('application/javascript').send(SWAGGER_INIT_JS);
});

router.use(express.static(swaggerDistDir, { index: false }));

export const swaggerRouter = router;
