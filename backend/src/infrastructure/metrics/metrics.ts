import client from 'prom-client';

/**
 * Prometheus metrics. One registry per process; scraped at GET /metrics.
 */
export const registry = new client.Registry();
registry.setDefaultLabels({ service: 'finflow-api' });
client.collectDefaultMetrics({ register: registry, prefix: 'finflow_' });

const counter = (name: string, help: string, labelNames: string[] = []) =>
  new client.Counter({ name, help, labelNames, registers: [registry] });
const gauge = (name: string, help: string, labelNames: string[] = []) =>
  new client.Gauge({ name, help, labelNames, registers: [registry] });

export const metrics = {
  httpRequestsTotal: counter('finflow_http_requests_total', 'HTTP requests', ['method', 'route', 'status']),
  httpRequestDuration: new client.Histogram({
    name: 'finflow_http_request_duration_seconds',
    help: 'HTTP request latency',
    labelNames: ['method', 'route', 'status'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  }),
  httpErrorsTotal: counter('finflow_http_errors_total', 'HTTP error responses by code', ['code', 'status']),

  moneyMovementsTotal: counter('finflow_money_movements_total', 'Money movements by type and final status', [
    'type',
    'status',
  ]),
  moneyMovementFailuresTotal: counter('finflow_money_movement_failures_total', 'Failed money movements by reason', [
    'type',
    'code',
  ]),
  moneyVolumeMinorTotal: counter('finflow_money_volume_minor_total', 'Completed volume in minor units', [
    'type',
    'currency',
  ]),

  dbTransactionsTotal: counter('finflow_db_transactions_total', 'MongoDB transactions by outcome', ['label', 'outcome']),
  dbTransactionRetriesTotal: counter('finflow_db_transaction_retries_total', 'Transient transaction retries', ['label']),

  idempotencyTotal: counter('finflow_idempotency_total', 'Idempotency outcomes', ['outcome']),

  outboxBacklog: gauge('finflow_outbox_backlog', 'Outbox events by status', ['status']),
  outboxOldestPendingSeconds: gauge('finflow_outbox_oldest_pending_seconds', 'Age of oldest unpublished event'),
  outboxPublishedTotal: counter('finflow_outbox_published_total', 'Outbox events published', ['event_type']),
  outboxPublishFailuresTotal: counter('finflow_outbox_publish_failures_total', 'Outbox publish failures'),

  eventsConsumedTotal: counter('finflow_events_consumed_total', 'Events handled by consumers', [
    'group',
    'event_type',
    'outcome',
  ]),
  kafkaConsumerLag: gauge('finflow_kafka_consumer_lag', 'Kafka consumer lag (messages)', ['group', 'topic']),

  cacheOperationsTotal: counter('finflow_cache_operations_total', 'Cache operations', ['op', 'result']),
  dependencyUp: gauge('finflow_dependency_up', '1 when a dependency is reachable', ['dependency']),

  riskFlagsTotal: counter('finflow_risk_flags_total', 'Risk flags raised', ['rule', 'severity']),
  reconciliationDiscrepancies: gauge('finflow_reconciliation_discrepancies', 'Discrepancies in latest full run'),
  jobRunsTotal: counter('finflow_job_runs_total', 'Scheduled job executions', ['job', 'outcome']),
  socketConnections: gauge('finflow_socket_connections', 'Open Socket.IO connections'),
  authEventsTotal: counter('finflow_auth_events_total', 'Authentication events', ['event']),
};
