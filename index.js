import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

import { createGraphClient } from './lib/graph.js';
import { runJob } from './lib/job.js';

try {
  await runJob({
    dumpDir: join(dirname(fileURLToPath(import.meta.url)), 'dump'),
    createClient: createGraphClient,
  });
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
