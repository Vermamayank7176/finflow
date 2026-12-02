import 'dotenv/config';
import { z } from 'zod';

/**
 * Environment configuration, validated once at boot.
 * The process refuses to start with an invalid configuration, and in production it
 * refuses development-default or weak secrets.
 */

const bool = (def: boolean) =>
  z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) => (v === undefined ? def : v === 'true' || v === '1'));

const int = (def: number, min = 0) => z.coerce.number().int().min(min).default(def);

const csv = (def: string) =>
  z
    .string()
    .default(def)
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );

/** Treats an empty string (e.g. `VAR: ""` in compose) as "not set". */
const optionalString = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === '' ? undefined : v), schema.optional());

const PROCESS_ROLES = ['api', 'outbox', 'consumers', 'jobs'] as const;
export type ProcessRole = (typeof PROCESS_ROLES)[number];

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_NAME: z.string().default('finflow-api'),
  PORT: int(4000, 1),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  LOG_PRETTY: bool(false),
  TRUST_PROXY: int(1),
  REQUEST_TIMEOUT_MS: int(30_000, 1000),
  BODY_LIMIT: z.string().default('100kb'),

  /** Which background roles this process runs. Lets you split API / workers later. */
  PROCESS_ROLES: csv(PROCESS_ROLES.join(',')).pipe(z.array(z.enum(PROCESS_ROLES))),

  MONGO_URI: z.string().min(1),
  MONGO_DB_NAME: z.string().optional(),
  MONGO_MAX_POOL_SIZE: int(20, 1),
  MONGO_SERVER_SELECTION_TIMEOUT_MS: int(10_000, 500),

  REDIS_ENABLED: bool(true),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  REDIS_KEY_PREFIX: z.string().default('ff:'),

  EVENT_BUS_TRANSPORT: z.enum(['kafka', 'memory']).default('kafka'),
  KAFKA_BROKERS: csv('localhost:9092'),
  KAFKA_CLIENT_ID: z.string().default('finflow-api'),
  KAFKA_TOPIC_PREFIX: z.string().default('finflow.'),
  KAFKA_CONSUMER_GROUP_PREFIX: z.string().default('finflow-'),
  KAFKA_ENSURE_TOPICS: bool(true),
  KAFKA_TOPIC_PARTITIONS: int(3, 1),
  KAFKA_REPLICATION_FACTOR: int(1, 1),

  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_ACCESS_TTL_SECONDS: int(900, 30),
  JWT_ISSUER: z.string().default('finflow'),
  JWT_AUDIENCE: z.string().default('finflow-web'),
  REFRESH_TOKEN_TTL_DAYS: int(7, 1),
  REFRESH_REUSE_GRACE_SECONDS: int(15, 0),
  COOKIE_SECURE: bool(false),
  COOKIE_DOMAIN: z.string().optional(),
  CORS_ORIGINS: csv('http://localhost:5173'),
  BCRYPT_ROUNDS: int(12, 4),

  LOGIN_MAX_FAILED_ATTEMPTS: int(5, 1),
  LOGIN_LOCKOUT_MINUTES: int(15, 1),
  RATE_LIMIT_ENABLED: bool(true),
  RATE_LIMIT_GLOBAL_PER_MINUTE: int(300, 1),
  RATE_LIMIT_AUTH_PER_15_MINUTES: int(20, 1),
  RATE_LIMIT_TRANSFERS_PER_MINUTE: int(30, 1),

  DEFAULT_CURRENCY: z.string().length(3).default('INR'),
  SUPPORTED_CURRENCIES: csv('INR,USD'),
  SIMULATION_SELF_DEPOSIT_ENABLED: bool(false),
  SIMULATION_MAX_SELF_DEPOSIT_MINOR: int(1_000_000, 1),

  IDEMPOTENCY_TTL_HOURS: int(24, 1),
  IDEMPOTENCY_LOCK_SECONDS: int(30, 1),

  OUTBOX_POLL_INTERVAL_MS: int(1000, 50),
  OUTBOX_BATCH_SIZE: int(100, 1),
  OUTBOX_MAX_ATTEMPTS: int(10, 1),
  OUTBOX_LEASE_SECONDS: int(30, 1),

  JOBS_ENABLED: bool(true),
  RECONCILIATION_INTERVAL_MINUTES: int(60, 1),
  STALE_TRANSACTION_MINUTES: int(15, 1),

  METRICS_TOKEN: z.string().optional(),
  SWAGGER_ENABLED: bool(true),
  /** When set, the API also serves the built web app from this folder (single-container hosting). */
  STATIC_DIR: optionalString(z.string()),

  SEED_ADMIN_EMAIL: optionalString(z.string().email()),
  SEED_ADMIN_PASSWORD: optionalString(z.string()),
  SEED_DEMO_DATA: bool(false),
  SEED_SUPER_ADMIN_EMAIL: optionalString(z.string().email()),
  SEED_SUPER_ADMIN_PASSWORD: optionalString(z.string()),
});

export type Env = z.infer<typeof schema>;

const INSECURE_MARKERS = ['dev-only', 'change-me', 'changeme', 'insecure', 'secret123'];

function load(): Env {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    // Logger is not available yet (it depends on env); stderr is correct here.
    console.error(`Invalid environment configuration:\n${issues}`);
    throw new Error('Invalid environment configuration');
  }
  const env = parsed.data;

  if (!env.SUPPORTED_CURRENCIES.includes(env.DEFAULT_CURRENCY)) {
    throw new Error('DEFAULT_CURRENCY must be one of SUPPORTED_CURRENCIES');
  }

  if (env.NODE_ENV === 'production') {
    const secret = env.JWT_ACCESS_SECRET.toLowerCase();
    if (INSECURE_MARKERS.some((m) => secret.includes(m)) || env.JWT_ACCESS_SECRET.length < 48) {
      throw new Error('Refusing to start in production with a weak or development JWT secret');
    }
    if (!env.COOKIE_SECURE) throw new Error('COOKIE_SECURE must be true in production');
    if (env.SIMULATION_SELF_DEPOSIT_ENABLED) {
      console.warn('SIMULATION_SELF_DEPOSIT_ENABLED is on in production — demo mode only.');
    }
  }
  return env;
}

export const env: Env = load();

export const isProduction = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';
export const hasRole = (role: ProcessRole) => env.PROCESS_ROLES.includes(role);
