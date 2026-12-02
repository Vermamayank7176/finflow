import type { RiskRule, RiskSeverity } from './risk-flag.model';

/**
 * SIMULATED risk heuristics for demonstration. They are detective (raise flags for human
 * review), not preventive, and make no claim to be real fraud detection.
 */
export const RISK_THRESHOLDS = {
  velocityWindowMinutes: 10,
  velocityCount: 10,
  failedWindowMinutes: 15,
  failedCount: 3,
  repeatedRecipientWindowMinutes: 60,
  repeatedRecipientCount: 5,
  newAccountAgeDays: 7,
  passThroughWindowMinutes: 60,
  passThroughMinIncoming: 100_000, // ₹1,000 in minor units
  unusualMultiplier: 5,
  unusualMinHistory: 5,
} as const;

export interface RiskContext {
  kind: 'TRANSFER_COMPLETED' | 'TRANSFER_FAILED';
  amount: number;
  largeTransferThreshold: number;
  newAccountMaxAmount: number;
  accountAgeDays: number;
  recentCompletedCount: number;
  recentFailedCount: number;
  recentToSameRecipientCount: number;
  incomingLastHour: number;
  outgoingLastHour: number;
  /** Sum and count of the sender's completed transfers in the last 30 days (excluding this one). */
  historicalSum: number;
  historicalCount: number;
}

export interface RiskFinding {
  rule: RiskRule;
  severity: RiskSeverity;
  description: string;
  evidence: Record<string, unknown>;
}

/** Pure rule evaluation — all inputs pre-computed, integer arithmetic only. */
export function evaluateRules(c: RiskContext): RiskFinding[] {
  const t = RISK_THRESHOLDS;
  const findings: RiskFinding[] = [];

  if (c.kind === 'TRANSFER_FAILED') {
    if (c.recentFailedCount >= t.failedCount) {
      findings.push({
        rule: 'REPEATED_FAILED_TRANSFERS',
        severity: c.recentFailedCount >= t.failedCount * 2 ? 'HIGH' : 'MEDIUM',
        description: `${c.recentFailedCount} failed transfers within ${t.failedWindowMinutes} minutes`,
        evidence: { failedCount: c.recentFailedCount, windowMinutes: t.failedWindowMinutes },
      });
    }
    return findings;
  }

  if (c.amount >= c.largeTransferThreshold) {
    findings.push({
      rule: 'LARGE_TRANSFER',
      severity: c.amount >= c.largeTransferThreshold * 2 ? 'HIGH' : 'MEDIUM',
      description: 'Large simulated transfer',
      evidence: { amount: c.amount, threshold: c.largeTransferThreshold },
    });
  }
  if (c.recentCompletedCount >= t.velocityCount) {
    findings.push({
      rule: 'HIGH_VELOCITY',
      severity: 'HIGH',
      description: `${c.recentCompletedCount} transfers within ${t.velocityWindowMinutes} minutes`,
      evidence: { count: c.recentCompletedCount, windowMinutes: t.velocityWindowMinutes },
    });
  }
  if (c.recentToSameRecipientCount >= t.repeatedRecipientCount) {
    findings.push({
      rule: 'REPEATED_RECIPIENT',
      severity: 'LOW',
      description: `${c.recentToSameRecipientCount} transfers to the same recipient within ${t.repeatedRecipientWindowMinutes} minutes`,
      evidence: { count: c.recentToSameRecipientCount },
    });
  }
  // amount ≥ 50% of the new-account cap, for accounts younger than N days
  if (c.accountAgeDays < t.newAccountAgeDays && c.amount * 2 >= c.newAccountMaxAmount) {
    findings.push({
      rule: 'NEW_ACCOUNT_HIGH_VALUE',
      severity: 'MEDIUM',
      description: 'High-value transfer from a new account',
      evidence: { amount: c.amount, accountAgeDays: c.accountAgeDays },
    });
  }
  // money in and (≥ 90%) straight back out within the hour — "pass-through" pattern
  if (c.incomingLastHour >= t.passThroughMinIncoming && c.outgoingLastHour * 10 >= c.incomingLastHour * 9) {
    findings.push({
      rule: 'RAPID_PASS_THROUGH',
      severity: 'HIGH',
      description: 'Funds received and sent onward within an hour',
      evidence: { incoming: c.incomingLastHour, outgoing: c.outgoingLastHour },
    });
  }
  // amount > multiplier × average  ⇔  amount × count > multiplier × sum  (integers only)
  if (c.historicalCount >= t.unusualMinHistory && c.amount * c.historicalCount > c.historicalSum * t.unusualMultiplier) {
    findings.push({
      rule: 'UNUSUAL_AMOUNT',
      severity: 'LOW',
      description: `Amount is more than ${t.unusualMultiplier}× this user's average`,
      evidence: { amount: c.amount, historicalSum: c.historicalSum, historicalCount: c.historicalCount },
    });
  }
  return findings;
}
