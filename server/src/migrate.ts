import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { pool } from "./db.js";

// Applies migrations/*.sql in filename order, tracking applied ones in
// schema_migrations. Runs at server boot and standalone via `npm run migrate`.
export async function migrate(dir = path.resolve(process.cwd(), "migrations")) {
  await pool.query(
    `create table if not exists schema_migrations (
       name text primary key,
       applied_at timestamptz not null default now()
     )`,
  );

  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const applied = new Set(
    (await pool.query<{ name: string }>("select name from schema_migrations"))
      .rows.map((r) => r.name),
  );

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(path.join(dir, file), "utf8");
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(sql);
      await client.query("insert into schema_migrations (name) values ($1)", [file]);
      await client.query("commit");
      console.log(`migrated: ${file}`);
    } catch (err) {
      await client.query("rollback").catch(() => {});
      throw new Error(`migration ${file} failed`, { cause: err });
    } finally {
      client.release();
    }
  }
}

// Standalone entry: `npm run migrate`
if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  migrate()
    .then(() => pool.end())
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
