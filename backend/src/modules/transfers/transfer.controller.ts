import type { RequestHandler, Response } from 'express';
import { getContext } from '../../shared/context/request-context';
import { sendPaginated, sendSuccess } from '../../shared/http/response';
import { validated } from '../../shared/middleware/validate';
import { requireAuthContext } from '../auth/auth.middleware';
import type { StoredResponse } from '../idempotency';
import { transactionService, type ListQuery } from '../transactions';
import { isRefundableBy, transferService, type MovementOutcome } from './transfer.service';
import type { SimulationBody, TransferBody } from './transfer.validators';

/** Sends an idempotent outcome; replays carry `Idempotent-Replayed: true`. */
export const sendMovement = (res: Response, { response, replayed }: MovementOutcome) => {
  if (replayed) res.setHeader('Idempotent-Replayed', 'true');
  const body: StoredResponse['body'] = { ...response.body, requestId: getContext()?.requestId };
  res.status(response.statusCode).json(body);
};

const actorOf = (req: Parameters<RequestHandler>[0]) => {
  const auth = requireAuthContext(req);
  // The money engine distinguishes channels (USER vs ADMIN); a SUPER_ADMIN acts on the ADMIN channel.
  return { userId: auth.userId, role: auth.role === 'USER' ? ('USER' as const) : ('ADMIN' as const) };
};

export const transferController: Record<string, RequestHandler> = {
  async create(req, res) {
    const outcome = await transferService.createTransfer(actorOf(req), validated<TransferBody>(req, 'body'), req.idempotencyKey!);
    sendMovement(res, outcome);
  },

  async list(req, res) {
    const { items, pagination } = await transactionService.listForUser(requireAuthContext(req).userId, validated<ListQuery>(req, 'query'), [
      'TRANSFER',
      'REFUND_SIMULATION',
    ]);
    sendPaginated(res, items, pagination);
  },

  async get(req, res) {
    const userId = requireAuthContext(req).userId;
    const { transactionId } = validated<{ transactionId: string }>(req, 'params');
    sendSuccess(res, await transactionService.getForUser(userId, transactionId, (t) => isRefundableBy(t, userId)));
  },

  async status(req, res) {
    const { transactionId } = validated<{ transactionId: string }>(req, 'params');
    sendSuccess(res, await transactionService.statusForUser(requireAuthContext(req).userId, transactionId));
  },

  async recentRecipients(req, res) {
    sendSuccess(res, await transactionService.recentRecipients(requireAuthContext(req).userId));
  },

  async refund(req, res) {
    const { transactionId } = validated<{ transactionId: string }>(req, 'params');
    sendMovement(res, await transferService.refund(actorOf(req), transactionId, validated(req, 'body'), req.idempotencyKey!));
  },

  async deposit(req, res) {
    sendMovement(res, await transferService.deposit(actorOf(req), validated<SimulationBody>(req, 'body'), req.idempotencyKey!));
  },

  async withdraw(req, res) {
    sendMovement(res, await transferService.withdraw(actorOf(req), validated<SimulationBody>(req, 'body'), req.idempotencyKey!));
  },
};
