import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ quiet: true } as never);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  /** где лежат почерки клиентов */
  DATA_DIR: z.string().default('./data'),
  /** сколько дней хранить почерк без использования */
  KEEP_DAYS: z.coerce.number().int().min(1).default(180),
});

export interface Config {
  env: 'development' | 'test' | 'production';
  logLevel: string;
  port: number;
  dataDir: string;
  keepDays: number;
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    throw new Error('Невірні налаштування:\n' + parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n'));
  }
  const e = parsed.data;
  return { env: e.NODE_ENV, logLevel: e.LOG_LEVEL, port: e.PORT, dataDir: path.resolve(e.DATA_DIR), keepDays: e.KEEP_DAYS };
}
