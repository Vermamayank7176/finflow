import { emitToAdmins } from '../../infrastructure/socket/socket-server';
import { notifyOutbox } from '../outbox/outbox.writer';
import type { ConsumerDefinition } from '../events/event-bus';
import { riskService, toRiskFlagDto } from './risk.service';

/** Kafka consumer group "risk": asynchronous, detective risk scoring of money movements. */
export const riskConsumer: ConsumerDefinition = {
  group: 'risk',
  eventTypes: ['TRANSFER_COMPLETED', 'TRANSFER_FAILED'],
  async handle(event, session) {
    const flags = await riskService.evaluate(event, session);
    if (flags.length === 0) return;
    return () => {
      notifyOutbox();
      for (const f of flags) emitToAdmins('risk:flag', toRiskFlagDto(f));
    };
  },
};
