/**
 * Runs in every Jest worker before any test module is imported (config/env reads
 * process.env at import time). Each test FILE gets its own Mongo database and Redis key
 * prefix, so files can run in parallel without interfering.
 */
const unique = `${process.pid}_${Math.random().toString(36).slice(2, 8)}`;

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL ??= 'silent';
process.env.JWT_ACCESS_SECRET ??= 'test-only-jwt-secret-0123456789abcdef0123456789';
process.env.BCRYPT_ROUNDS = '4';
process.env.MONGO_URI ??= 'mongodb://127.0.0.1:1/unused-in-unit-tests';
process.env.MONGO_DB_NAME = `ff_test_${unique}`;
process.env.REDIS_URL ??= 'redis://127.0.0.1:6379/15';
process.env.REDIS_KEY_PREFIX = `fftest:${unique}:`;
process.env.EVENT_BUS_TRANSPORT = 'memory';
process.env.JOBS_ENABLED = 'false';
process.env.SWAGGER_ENABLED ??= 'false';
process.env.SIMULATION_SELF_DEPOSIT_ENABLED = 'true';
process.env.RATE_LIMIT_GLOBAL_PER_MINUTE = '100000';
process.env.RATE_LIMIT_AUTH_PER_15_MINUTES = '100000';
process.env.RATE_LIMIT_TRANSFERS_PER_MINUTE = '100000';
process.env.CORS_ORIGINS = 'http://localhost:5173';
