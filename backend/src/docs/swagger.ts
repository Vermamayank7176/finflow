import type { Express } from 'express';
import swaggerUi from 'swagger-ui-express';
import { buildOpenApiDocument } from './openapi';

export const mountApiDocs = (app: Express) => {
  const document = buildOpenApiDocument();
  app.get('/api/docs/openapi.json', (_req, res) => res.json(document));
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(document, { customSiteTitle: 'FinFlow API (simulated money)' }));
};
