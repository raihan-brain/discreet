import { buildApp } from "./app.js";
import { config } from "./config.js";
import { pool } from "./db.js";
import { migrate } from "./migrate.js";
import { hub } from "./ws/hub.js";
import { startPubSub } from "./ws/pubsub.js";

async function main(): Promise<void> {
  await migrate();

  const app = await buildApp();
  const stopPubSub = await startPubSub((e) => hub.deliver(e.recipients, e.event));
  const stopHeartbeat = hub.startHeartbeat();

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "shutting down");
    stopHeartbeat();
    await app.close();
    await stopPubSub();
    await pool.end();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ port: config.port, host: config.host });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
