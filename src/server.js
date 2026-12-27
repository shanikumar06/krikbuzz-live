import { config } from './config.js';
import { createApp } from './app.js';

const app = await createApp(config);
app.server.listen(config.port, () => {
  console.log(`Krikbuzz Live on http://localhost:${config.port}`);
  console.log(`database: ${config.databaseUrl ? 'postgres' : 'embedded (PGlite)'} | redis: ${config.redisUrl ? 'on' : 'off'} | LLM: ${config.llm.apiKey ? config.llm.provider : 'off (rule-based fallbacks)'}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await app.close();
    process.exit(0);
  });
}
