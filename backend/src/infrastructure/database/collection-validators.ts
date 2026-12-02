/**
 * MongoDB collection validators — the last line of defence for financial invariants.
 * Even if application code had a bug, the database would reject (and the surrounding
 * transaction would abort) a write that produced a negative user balance, a fractional
 * amount or a malformed ledger posting.
 */
const integerNumber = { bsonType: ['int', 'long', 'double'], multipleOf: 1 };

export const COLLECTION_VALIDATORS: Record<string, Record<string, unknown>> = {
  wallets: {
    $and: [
      {
        $jsonSchema: {
          bsonType: 'object',
          required: ['type', 'currency', 'balance', 'status', 'version', 'entrySequence'],
          properties: {
            type: { enum: ['USER', 'SYSTEM'] },
            currency: { bsonType: 'string', minLength: 3, maxLength: 3 },
            balance: integerNumber,
            status: { enum: ['ACTIVE', 'FROZEN', 'CLOSED'] },
            version: { ...integerNumber, minimum: 0 },
            entrySequence: { ...integerNumber, minimum: 0 },
          },
        },
      },
      { $or: [{ type: 'SYSTEM' }, { balance: { $gte: 0 } }] },
    ],
  },
  ledger_entries: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['transactionId', 'walletId', 'direction', 'amount', 'currency', 'balanceAfter', 'sequence'],
      properties: {
        direction: { enum: ['DEBIT', 'CREDIT'] },
        amount: { ...integerNumber, minimum: 1 },
        balanceAfter: integerNumber,
        sequence: { ...integerNumber, minimum: 1 },
        currency: { bsonType: 'string', minLength: 3, maxLength: 3 },
      },
    },
  },
  transactions: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['reference', 'type', 'status', 'amount', 'currency'],
      properties: {
        type: { enum: ['TRANSFER', 'DEPOSIT_SIMULATION', 'WITHDRAWAL_SIMULATION', 'REFUND_SIMULATION'] },
        status: { enum: ['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED'] },
        amount: { ...integerNumber, minimum: 1 },
      },
    },
  },
};
