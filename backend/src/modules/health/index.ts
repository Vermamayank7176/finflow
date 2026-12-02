export { healthRouter, metricsHandler, markShuttingDown } from './health.routes';
export { getHealth, registerHealthCheck } from './health.service';
export type { CheckResult, CheckStatus } from './health.service';
