import app from './app.js';
import mongoose from 'mongoose';
import { assertRuntimeConfig, config } from './config/env.js';

assertRuntimeConfig();
try {
  await mongoose.connect(config.mongoUri);
} catch {
  console.error('Unable to connect to MongoDB. Check MONGODB_URI and database availability.');
  process.exit(1);
}

const server = app.listen(config.port, () => {
  console.log(`VEYQORA API listening on http://localhost:${config.port}`);
});

let isShuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    if (isShuttingDown) return;
    isShuttingDown = true;

    server.close(async (error) => {
      if (error) {
        console.error('Failed to close the HTTP server cleanly:', error);
        process.exitCode = 1;
      }

      try {
        await mongoose.disconnect();
      } catch (disconnectError) {
        console.error('Failed to disconnect from MongoDB:', disconnectError);
        process.exitCode = 1;
      }
    });
  });
}
