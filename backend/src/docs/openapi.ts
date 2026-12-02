import { z, type ZodType } from 'zod';
import { ErrorCodes } from '../shared/errors/error-codes';
import { documentedRoutes, type RouteDoc } from './registry';

const toJsonSchema = (schema: ZodType) => {
  const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  delete json.$schema;
  return json;
};

const objectProperties = (schema?: ZodType): [string, Record<string, unknown>, boolean][] => {
  if (!schema) return [];
  const json = toJsonSchema(schema) as { properties?: Record<string, Record<string, unknown>>; required?: string[] };
  return Object.entries(json.properties ?? {}).map(([k, v]) => [k, v, (json.required ?? []).includes(k)]);
};

const buildOperation = (route: RouteDoc) => {
  const parameters = [
    ...objectProperties(route.params).map(([name, schema]) => ({ name, in: 'path', required: true, schema })),
    ...objectProperties(route.query).map(([name, schema, required]) => ({ name, in: 'query', required, schema })),
    ...(route.idempotencyKey
      ? [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: true,
            description: 'Unique key per logical operation (8–128 chars [A-Za-z0-9_-]). Retries with the same key return the original result.',
            schema: { type: 'string', minLength: 8, maxLength: 128 },
          },
        ]
      : []),
  ];
  const errorCodes = ['UNAUTHORIZED', 'VALIDATION_ERROR', 'INTERNAL_SERVER_ERROR', ...(route.errorCodes ?? [])];
  const errorStatuses = [...new Set(errorCodes.map((c) => ErrorCodes[c as keyof typeof ErrorCodes]).filter(Boolean))];
  const responses: Record<string, unknown> = {
    [String(route.successStatus ?? 200)]: {
      description: 'Success',
      content: { 'application/json': { schema: { $ref: '#/components/schemas/SuccessEnvelope' } } },
    },
  };
  for (const status of errorStatuses) {
    const codes = errorCodes.filter((c) => ErrorCodes[c as keyof typeof ErrorCodes] === status);
    responses[String(status)] = {
      description: `Error — possible codes: ${codes.join(', ')}`,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } } },
    };
  }
  return {
    tags: route.tags,
    summary: route.summary,
    description: [route.description, route.roles ? `Required role: ${route.roles.join(', ')}` : undefined].filter(Boolean).join('\n\n') || undefined,
    security: route.auth === 'bearer' ? [{ bearerAuth: [] }] : route.auth === 'refresh-cookie' ? [{ refreshCookie: [], csrfHeader: [] }] : [],
    parameters,
    ...(route.body ? { requestBody: { required: true, content: { 'application/json': { schema: toJsonSchema(route.body) } } } } : {}),
    responses,
  };
};

/** Builds the OpenAPI 3.1 document from the same Zod schemas the routes validate with. */
export const buildOpenApiDocument = () => {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of documentedRoutes()) {
    const path = `/api/v1${route.path.replace(/:(\w+)/g, '{$1}')}`;
    paths[path] ??= {};
    paths[path][route.method] = buildOperation(route);
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'FinFlow API',
      version: '1.0.0',
      description:
        'Distributed payment & wallet platform — **all money is simulated**. Amounts are integers in minor units ' +
        '(e.g. 10000 = ₹100.00). Money-moving POSTs require an `Idempotency-Key` header.',
    },
    servers: [{ url: '/' }],
    tags: [...new Set(documentedRoutes().flatMap((r) => r.tags))].map((name) => ({ name })),
    paths: {
      ...paths,
      '/health': { get: { tags: ['Health'], summary: 'Component health', responses: { 200: { description: 'Healthy or degraded' }, 503: { description: 'Critical dependency down' } } } },
      '/health/live': { get: { tags: ['Health'], summary: 'Liveness probe', responses: { 200: { description: 'Process alive' } } } },
      '/health/ready': { get: { tags: ['Health'], summary: 'Readiness probe', responses: { 200: { description: 'Ready' }, 503: { description: 'Not ready' } } } },
      '/metrics': { get: { tags: ['Health'], summary: 'Prometheus metrics', responses: { 200: { description: 'text/plain exposition format' } } } },
    },
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        refreshCookie: { type: 'apiKey', in: 'cookie', name: 'ff_rt' },
        csrfHeader: { type: 'apiKey', in: 'header', name: 'X-CSRF-Token' },
      },
      schemas: {
        SuccessEnvelope: {
          type: 'object',
          properties: {
            success: { const: true },
            data: {},
            meta: { type: 'object', properties: { pagination: { $ref: '#/components/schemas/Pagination' } } },
            requestId: { type: 'string' },
          },
        },
        ErrorEnvelope: {
          type: 'object',
          properties: {
            success: { const: false },
            error: {
              type: 'object',
              properties: { code: { type: 'string', enum: Object.keys(ErrorCodes) }, message: { type: 'string' }, details: {} },
            },
            requestId: { type: 'string' },
          },
        },
        Pagination: {
          type: 'object',
          properties: { page: { type: 'integer' }, limit: { type: 'integer' }, total: { type: 'integer' }, totalPages: { type: 'integer' } },
        },
      },
    },
  };
};
