/**
 * Idempotent demo seed. Creates (if missing):
 *   - a SUPER_ADMIN from SEED_SUPER_ADMIN_EMAIL / SEED_SUPER_ADMIN_PASSWORD
 *   - an ADMIN from SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD
 *   - when SEED_DEMO_DATA=true: demo users with SIMULATED balances and a few transfers
 * Money is created ONLY through the normal engine (admin simulated deposits + transfers), so
 * the ledger, outbox events and audit trail are exactly what real usage would produce.
 */
import mongoose from 'mongoose';
import { env } from '../config/env';
import { logger } from '../infrastructure/logger/logger';
import { connectDatabase } from '../infrastructure/database/connection';
import { initDatabase } from '../infrastructure/database/init';
import '../app'; // registers every model
import { authService } from '../modules/auth';
import { transferService } from '../modules/transfers';
import { UserModel } from '../modules/users/user.model';
import { walletService, walletRepository } from '../modules/wallets';

const DEMO_PASSWORD = 'Demo#Passw0rd';
const DEMO_USERS = [
  { fullName: 'Aarav Sharma', email: 'aarav@finflow.local', balance: 2_500_000 },
  { fullName: 'Diya Patel', email: 'diya@finflow.local', balance: 1_200_000 },
  { fullName: 'Kabir Singh', email: 'kabir@finflow.local', balance: 600_000 },
];

async function ensureUser(fullName: string, email: string, password: string) {
  const existing = await UserModel.findOne({ email }).lean();
  if (existing) return existing._id.toString();
  const res = await authService.register({ fullName, email, password }, { ip: '127.0.0.1', userAgent: 'seed' });
  return res.user.id;
}

async function main() {
  await connectDatabase();
  await initDatabase();
  await walletService.bootstrapSystemWallets();

  if (env.SEED_SUPER_ADMIN_EMAIL && env.SEED_SUPER_ADMIN_PASSWORD) {
    const superId = await ensureUser('FinFlow Super Admin', env.SEED_SUPER_ADMIN_EMAIL, env.SEED_SUPER_ADMIN_PASSWORD);
    await UserModel.updateOne({ _id: superId }, { role: 'SUPER_ADMIN' });
    logger.info({ email: env.SEED_SUPER_ADMIN_EMAIL }, 'Super admin ready');
  }

  if (!env.SEED_ADMIN_EMAIL || !env.SEED_ADMIN_PASSWORD) {
    logger.warn('SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD not set — skipping admin seed');
  } else {
    const adminId = await ensureUser('FinFlow Administrator', env.SEED_ADMIN_EMAIL, env.SEED_ADMIN_PASSWORD);
    await UserModel.updateOne({ _id: adminId }, { role: 'ADMIN' });
    logger.info({ email: env.SEED_ADMIN_EMAIL }, 'Admin ready');

    if (env.SEED_DEMO_DATA) {
      const ids: string[] = [];
      for (const u of DEMO_USERS) {
        const id = await ensureUser(u.fullName, u.email, DEMO_PASSWORD);
        ids.push(id);
        const wallet = await walletRepository.findByUserId(id);
        // Deterministic idempotency keys make re-running the seed a no-op.
        await transferService.deposit(
          { userId: adminId, role: 'ADMIN' },
          { amount: u.balance, currency: 'INR', description: 'Opening balance (simulated)' },
          `seed-deposit-${u.email.replace(/[^a-z]/g, '')}`,
          wallet!._id.toString(),
        );
      }
      const pairs: [number, number, number, string][] = [
        [0, 1, 45_000, 'Dinner split'],
        [1, 2, 12_500, 'Movie tickets'],
        [2, 0, 30_000, 'Rent share'],
        [0, 2, 99_900, 'Concert'],
      ];
      for (const [i, [from, to, amount, description]] of pairs.entries()) {
        await transferService.createTransfer(
          { userId: ids[from]!, role: 'USER' },
          { recipientEmail: DEMO_USERS[to]!.email, amount, currency: 'INR', description },
          `seed-transfer-${i}`,
        );
      }
      logger.info({ users: DEMO_USERS.map((u) => u.email), password: 'see README (demo only)' }, 'Demo data ready');
    }
  }
  await mongoose.disconnect();
}

main().catch(async (err) => {
  logger.fatal({ err }, 'Seed failed');
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
