import { z } from 'zod';

const envSchema = z.object({
  DISCORD_TOKEN: z.string().min(1, 'DISCORD_TOKEN is required'),
  DISCORD_CLIENT_ID: z.string().min(1, 'DISCORD_CLIENT_ID is required'),
  DISCORD_GUILD_ID: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  DATABASE_URL: z.string().url('DATABASE_URL must be a valid connection URL'),
  HENRIK_API_KEY: z.string().min(1, 'HENRIK_API_KEY is required'),
  HEALTH_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
});

export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | null = null;

export function parseEnv(raw: NodeJS.ProcessEnv = process.env): AppEnv {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }
  return result.data;
}

export function getEnv(): AppEnv {
  if (!cachedEnv) {
    if (process.env['NODE_ENV'] !== 'test' && typeof process.loadEnvFile === 'function') {
      try {
        process.loadEnvFile();
      } catch {
        // .env is optional when environment variables are injected (e.g. Docker)
      }
    }
    cachedEnv = parseEnv(process.env);
  }
  return cachedEnv;
}
