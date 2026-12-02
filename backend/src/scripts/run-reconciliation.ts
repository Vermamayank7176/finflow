/** CLI: run a full reconciliation and print the summary. Exit code 2 if discrepancies exist. */
import mongoose from 'mongoose';
import { connectDatabase } from '../infrastructure/database/connection';
import '../app';
import { reconciliationService } from '../modules/reconciliation';

async function main() {
  await connectDatabase();
  const report = await reconciliationService.runFull('MANUAL');
  console.log(JSON.stringify({ id: report.id, healthy: report.healthy, summary: report.summary, discrepancies: report.discrepancies }, null, 2));
  await mongoose.disconnect();
  process.exit(report.healthy ? 0 : 2);
}

main().catch(async (err) => {
  console.error(err);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
