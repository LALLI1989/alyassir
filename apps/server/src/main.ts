import { pendingMigrations } from "@alyassir/db";
import { dirname, join } from "node:path";
import { Pool } from "pg";
import { createApp } from "./app";
import { folderProblem } from "./backups/files";
import { loadConfig } from "./config";
import { markServerStarted } from "./setup/update-marker";

async function main(): Promise<void> {
  const config = loadConfig();

  // The server's account has few rights (01/01/2027): without its own folders there would be no backups, so
  // it does not start, and an update that caused it goes back to the program before.
  for (const dir of config.backup ? [config.backup.internalDir, dirname(config.backup.keyFile)] : []) {
    const problem = folderProblem(dir);
    if (problem) throw new Error(`Folder ${dir}: ${problem}`);
  }

  // Migrations run only during setup / update on the server computer (SPEC 6.3).
  // The server refuses to start on a database that is not exactly up to date.
  const pool = new Pool({ connectionString: config.databaseUrl, max: 1 });
  try {
    const pending = await pendingMigrations((sql) => pool.query(sql));
    if (pending.length) throw new Error(`Database is not up to date (pending: ${pending.join(", ")}). Run the installer update.`);
  } finally {
    await pool.end();
  }

  const app = await createApp(config);
  await app.listen(config.port, config.host);
  console.log(`Alyassir server listening on ${config.tls ? "https" : "http"}://${config.host}:${config.port}`);
  // During an update only: this new program works, so it is the one to keep (see update-marker.ts).
  try {
    if (process.env.ALYASSIR_DATA_DIR) markServerStarted(join(__dirname, "..", ".."), process.env.ALYASSIR_DATA_DIR);
  } catch (error) {
    console.error("Update marker:", error instanceof Error ? error.message : String(error));
  }
}

main().catch((error: unknown) => {
  // Print the message only: never dump env or config (may hold secrets).
  console.error("Server failed to start:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
