import { createApp } from './app.js';
import { config } from './config/env.js';
import { db } from './lib/db.js';
import { logger } from './lib/logger.js';
import { startLoginHistoryJob } from './modules/auth/loginHistory.js';
import { startReminderJob } from './modules/notifications/reminders.js';

const server = createApp().listen(config.PORT, () => {
  logger.info(`RupAI backend listening on http://localhost:${config.PORT}`);
  // RP1-201: document expiry reminders, every hour.
  if (config.NODE_ENV !== 'test') startReminderJob();
  // RP1-308: expired sessions and old login history, every hour.
  if (config.NODE_ENV !== 'test') startLoginHistoryJob();
});

function shutdown(signal: string) {
  logger.info(`${signal} received, shutting down`);
  server.close(() => {
    void db.$disconnect().finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
