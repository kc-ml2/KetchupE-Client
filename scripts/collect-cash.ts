import { loadConfig } from '../electron/config.js';
import { collect } from './daily-cash-snapshots.js';
import { CaperError } from '../electron/integrations/caper.js';

loadConfig();
try {
  for (const month of process.argv.slice(2)) await collect(month);
} catch (error) {
  console.error(error instanceof CaperError ? error.code : 'Snapshot collection stopped');
  process.exitCode = 1;
}
