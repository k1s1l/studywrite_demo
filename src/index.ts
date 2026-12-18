import fs from 'node:fs/promises';
import { loadConfig } from './config';
import { HandwritingService } from './handwriting/HandwritingService';
import { logger } from './logger';
import { createApp } from './server';

async function main(): Promise<void> {
  const config = loadConfig();
  await fs.mkdir(config.dataDir, { recursive: true });
  const hw = new HandwritingService(config.dataDir, config.keepDays);
  const server = createApp(hw).listen(config.port, () => logger.info(`Сайт: http://localhost:${config.port}`));

  const purge = () =>
    void hw
      .purgeStale()
      .then((n) => n && logger.info(`Видалено почерків без використання: ${n}`))
      .catch((err) => logger.error({ err }, 'purgeStale'));
  purge();
  setInterval(purge, 24 * 3_600_000).unref();

  const shutdown = (signal: string) => {
    logger.info(`${signal}: зупиняюсь…`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.fatal({ err }, 'не вдалося запустити');
  process.exit(1);
});
