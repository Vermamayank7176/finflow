import { buildNotifications, balanceChangingUsers } from '../../src/modules/notifications/notification.builder';
import { evaluateRules, type RiskContext } from '../../src/modules/risk/risk.rules';
import { buildEvent, parseEnvelope, topicFor, dlqTopicFor } from '../../src/modules/events';
import { retryDelayMs } from '../../src/modules/outbox/outbox.worker';
import { canTransition, isTerminal, assertTransition } from '../../src/modules/transactions/transaction.state';
import { fillDays } from '../../src/modules/analytics/analytics.service';

const transferEvent = () =>
  buildEvent('TRANSFER_COMPLETED', { type: 'transaction', id: 't1' }, {
    transactionId: 't1', reference: 'FF-20261201-AAAAAAAA', amount: 150_075, currency: 'INR', description: '',
    fromWalletId: 'w1', toWalletId: 'w2', fromUserId: 'u1', toUserId: 'u2', senderName: 'Asha', recipientName: 'Ravi',
    completedAt: new Date().toISOString(),
  });

describe('event envelope', () => {
  it('builds envelopes with ids, version and correlation', () => {
    const e = transferEvent();
    expect(e).toMatchObject({ eventType: 'TRANSFER_COMPLETED', eventVersion: 1, aggregateType: 'transaction', aggregateId: 't1' });
    expect(e.eventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(topicFor('TRANSFER_COMPLETED')).toBe('finflow.transfer.completed');
    expect(dlqTopicFor('risk')).toBe('finflow.dlq.risk');
  });
  it('rejects malformed messages from the wire', () => {
    expect(parseEnvelope(Buffer.from(JSON.stringify(transferEvent()))).eventType).toBe('TRANSFER_COMPLETED');
    for (const bad of ['', 'not json', '{}', JSON.stringify({ eventId: 'x', eventType: 'NOPE', payload: {} }), 'null']) {
      expect(() => parseEnvelope(bad)).toThrow();
    }
  });
});

describe('notification builder', () => {
  it('creates sent/received notifications with formatted amounts', () => {
    const n = buildNotifications(transferEvent());
    expect(n.map((x) => [x.userId, x.type, x.message])).toEqual([
      ['u1', 'MONEY_SENT', 'You sent ₹1,500.75 to Ravi.'],
      ['u2', 'MONEY_RECEIVED', 'You received ₹1,500.75 from Asha.'],
    ]);
    expect(balanceChangingUsers(transferEvent())).toEqual(['u1', 'u2']);
  });
  it('maps security alerts', () => {
    const e = buildEvent('SECURITY_ALERT', { type: 'user', id: 'u1' }, { userId: 'u1', alert: 'PASSWORD_CHANGED' });
    expect(buildNotifications(e)[0]).toMatchObject({ type: 'SECURITY_ALERT', title: 'Password changed' });
  });
});

describe('risk rules (pure)', () => {
  const base: RiskContext = {
    kind: 'TRANSFER_COMPLETED', amount: 1_000, largeTransferThreshold: 5_000_000, newAccountMaxAmount: 2_500_000, accountAgeDays: 90,
    recentCompletedCount: 1, recentFailedCount: 0, recentToSameRecipientCount: 1, incomingLastHour: 0, outgoingLastHour: 0, historicalSum: 0, historicalCount: 0,
  };
  const rules = (c: Partial<RiskContext>) => evaluateRules({ ...base, ...c }).map((f) => `${f.rule}:${f.severity}`);

  it('raises nothing for ordinary activity', () => expect(rules({})).toEqual([]));
  it('detects large transfers (HIGH at 2× threshold)', () => {
    expect(rules({ amount: 5_000_000 })).toEqual(['LARGE_TRANSFER:MEDIUM']);
    expect(rules({ amount: 10_000_000 })).toEqual(['LARGE_TRANSFER:HIGH']);
  });
  it('detects velocity, repeated recipients and new-account high value', () => {
    expect(rules({ recentCompletedCount: 10 })).toContain('HIGH_VELOCITY:HIGH');
    expect(rules({ recentToSameRecipientCount: 5 })).toContain('REPEATED_RECIPIENT:LOW');
    expect(rules({ accountAgeDays: 2, amount: 1_250_000 })).toContain('NEW_ACCOUNT_HIGH_VALUE:MEDIUM');
  });
  it('detects pass-through funds with integer math', () => {
    expect(rules({ incomingLastHour: 100_000, outgoingLastHour: 90_000 })).toContain('RAPID_PASS_THROUGH:HIGH');
    expect(rules({ incomingLastHour: 100_000, outgoingLastHour: 89_999 })).not.toContain('RAPID_PASS_THROUGH:HIGH');
  });
  it('detects unusual amounts relative to history', () => {
    expect(rules({ amount: 6_000, historicalSum: 5_000, historicalCount: 5 })).toContain('UNUSUAL_AMOUNT:LOW');
    expect(rules({ amount: 5_000, historicalSum: 5_000, historicalCount: 5 })).not.toContain('UNUSUAL_AMOUNT:LOW');
    expect(rules({ amount: 99_999, historicalSum: 100, historicalCount: 4 })).not.toContain('UNUSUAL_AMOUNT:LOW');
  });
  it('detects repeated failures', () => {
    expect(evaluateRules({ ...base, kind: 'TRANSFER_FAILED', recentFailedCount: 3 }).map((f) => f.rule)).toEqual(['REPEATED_FAILED_TRANSFERS']);
  });
});

describe('outbox backoff', () => {
  it('grows exponentially and caps at 5 minutes', () => {
    expect([1, 2, 3].map(retryDelayMs)).toEqual([2_000, 4_000, 8_000]);
    expect(retryDelayMs(30)).toBe(300_000);
  });
});

describe('transaction state machine', () => {
  it('allows only forward transitions and treats terminal states as final', () => {
    expect(canTransition('PROCESSING', 'COMPLETED')).toBe(true);
    expect(canTransition('PROCESSING', 'FAILED')).toBe(true);
    expect(canTransition('COMPLETED', 'FAILED')).toBe(false);
    expect(canTransition('FAILED', 'COMPLETED')).toBe(false);
    expect(isTerminal('CANCELLED')).toBe(true);
    expect(() => assertTransition('COMPLETED', 'PROCESSING')).toThrow(expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' }));
  });
});

describe('analytics fillDays', () => {
  it('produces a gap-free series ending today', () => {
    const end = new Date('2026-12-01T10:00:00Z');
    const days = fillDays([{ date: '2026-11-30', incoming: 5, outgoing: 1 }], 3, end);
    expect(days).toEqual([
      { date: '2026-11-29', incoming: 0, outgoing: 0 },
      { date: '2026-11-30', incoming: 5, outgoing: 1 },
      { date: '2026-12-01', incoming: 0, outgoing: 0 },
    ]);
  });
});
