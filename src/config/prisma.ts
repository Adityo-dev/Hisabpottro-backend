import { PrismaClient } from '@prisma/client';

import { env } from './env';

const globalForPrisma = globalThis as unknown as {
  __hisabpottroPrisma?: PrismaClient;
};

export const prisma: PrismaClient =
  globalForPrisma.__hisabpottroPrisma ??
  new PrismaClient({
    log: env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });

if (env.NODE_ENV !== 'production') {
  globalForPrisma.__hisabpottroPrisma = prisma;
}

export async function disconnectPrisma(): Promise<void> {
  await prisma.$disconnect();
}
