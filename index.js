import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

import { createGraphClient } from './lib/graph.js';
import { runJob } from './lib/job.js';

// Hora (UTC) en cada línea: la Plataforma tarda minutos por página y sin ella no se ve dónde se va el tiempo.
for (const method of ['log', 'error']) {
  const original = console[method].bind(console);
  console[method] = (...args) => original(new Date().toISOString(), ...args);
}

try {
  await runJob({
    dumpDir: join(dirname(fileURLToPath(import.meta.url)), 'dump'),
    createClient: createGraphClient,
  });
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
