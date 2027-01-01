import 'dotenv/config';
import { z } from 'zod';

const DEFAULT_DEV_ACCESS =
  'hisabpottro_dev_access_secret_replace_before_production_32ch';
const DEFAULT_DEV_REFRESH =
  'hisabpottro_dev_refresh_secret_replace_before_production_32ch';

const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
    DATABASE_URL: z
      .string()
      .default('postgresql://postgres:postgres@localhost:5432/hisabpottro'),
    DIRECT_URL: z
      .string()
      .default('postgresql://postgres:postgres@localhost:5432/hisabpottro'),
    JWT_ACCESS_SECRET: z.string().min(32).default(DEFAULT_DEV_ACCESS),
    JWT_REFRESH_SECRET: z.string().min(32).default(DEFAULT_DEV_REFRESH),
    JWT_ACCESS_EXPIRES_IN: z.string().min(2).default('15m'),
    JWT_REFRESH_EXPIRES_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    CORS_ORIGINS: z
      .string()
      .default('http://localhost:8081,http://192.168.0.107:8081'),
    CLOUDINARY_CLOUD_NAME: z.string().default(''),
    CLOUDINARY_API_KEY: z.string().default(''),
    CLOUDINARY_API_SECRET: z.string().default(''),
    CLOUDINARY_BASE_FOLDER: z.string().default('hisabpottro'),
    GEMINI_API_KEY: z.string().trim().default(''),
    GEMINI_VOICE_MODEL: z.string().trim().default('gemini-3.5-flash-lite'),
    GOOGLE_TTS_API_KEY: z.string().trim().default(''),
    AZURE_SPEECH_KEY: z.string().trim().default(''),
    AZURE_SPEECH_REGION: z.string().trim().default('southeastasia'),
  })
  .superRefine((val, ctx) => {
    if (val.JWT_ACCESS_SECRET === val.JWT_REFRESH_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_REFRESH_SECRET'],
        message: 'JWT_REFRESH_SECRET must differ from JWT_ACCESS_SECRET',
      });
    }

    if (val.NODE_ENV === 'production') {
      if (
        val.JWT_ACCESS_SECRET === DEFAULT_DEV_ACCESS ||
        val.JWT_REFRESH_SECRET === DEFAULT_DEV_REFRESH
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['JWT_ACCESS_SECRET'],
          message: 'Production JWT secrets must not use development defaults',
        });
      }
      const origins = val.CORS_ORIGINS.split(',')
        .map((o) => o.trim())
        .filter(Boolean);
      if (origins.length === 0 || origins.includes('*')) {
        ctx.addIssue({
          code: 'custom',
          path: ['CORS_ORIGINS'],
          message:
            'Production CORS_ORIGINS must specify explicit trusted origins without wildcards',
        });
      }
      if (
        !val.DATABASE_URL.startsWith('postgresql://') &&
        !val.DATABASE_URL.startsWith('postgres://')
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['DATABASE_URL'],
          message: 'Production DATABASE_URL must be a PostgreSQL connection URL',
        });
      }
    }
  });

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error(
    'Invalid environment configuration:',
    parsed.error.flatten().fieldErrors
  );
  throw new Error('Invalid backend environment configuration');
}

export const env = {
  ...parsed.data,
  corsOriginList: parsed.data.CORS_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
} as const;
