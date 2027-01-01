import type { Server } from 'node:http';

import { createApp } from './app';
import { env } from './config/env';
import { disconnectPrisma, prisma } from './config/prisma';

async function connectWithRetry(
  maxAttempts = 6,
  delayMs = 2500
): Promise<void> {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await prisma.$connect();
      return;
    } catch (error) {
      if (attempt === maxAttempts) {
        throw error;
      }
      console.warn(
        `[HisabPottro API] Waiting for DB connection (attempt ${attempt}/${maxAttempts})...`
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

async function bootstrap(): Promise<void> {
  await connectWithRetry();

  const app = createApp();
  const server: Server = app.listen(env.PORT, () => {
    console.warn(
      `[HisabPottro API] Server running on port ${env.PORT} (${env.NODE_ENV})`
    );
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.warn(`[HisabPottro API] Received ${signal}, shutting down cleanly...`);

    server.close(async (closeErr) => {
      if (closeErr) {
        console.error('[HisabPottro API] HTTP server close error:', closeErr);
      }
      await disconnectPrisma();
      process.exit(closeErr ? 1 : 0);
    });

    setTimeout(() => {
      console.error('[HisabPottro API] Forced shutdown after timeout');
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch(async (error: unknown) => {
  console.error('[HisabPottro API] Failed to start:', error);
  await disconnectPrisma();
  process.exit(1);
});
