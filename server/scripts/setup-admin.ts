// Creates the instance's first (and only) admin from the CLI, prompting for
// the password so it never lands in shell history or a process listing.
// Runs directly against the DB — no server needs to be up, and the SETUP_TOKEN
// that guards POST /auth/setup doesn't apply (see insertFirstAdmin's note).
//
//   npm run setup-admin
//   npm run setup-admin -- --email=someone@example.com --name="Some One"
//
// Equivalent to the in-app setup page, and refuses the same way once any
// account exists. E2EE keys are enrolled client-side on first browser login,
// so nothing is missing by creating the account here.
import { pool } from "../src/db.js";
import { insertFirstAdmin } from "../src/services/setup.js";

const DEFAULT_EMAIL = "riger400@gmail.com";
const DEFAULT_NAME = "Admin";
const MIN_PASSWORD = 8; // matches setupSchema

// Control codes, by number: a literal Ctrl-C or DEL in source is invisible and
// gets stripped by editors and diffs.
const CTRL_C = 3;
const BACKSPACE = 8;
const DEL = 127;

function arg(name: string): string | undefined {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

/**
 * Reads a line without echoing it. Raw mode so nothing reaches the terminal;
 * falls back to a plain read when stdin is a pipe, which keeps the script
 * scriptable (`echo pw | npm run setup-admin`) and testable.
 */
function promptSecret(label: string): Promise<string> {
  const { stdin, stdout } = process;

  if (!stdin.isTTY) {
    return new Promise((resolve, reject) => {
      let buf = "";
      stdin.setEncoding("utf8");
      stdin.on("data", (c: string) => {
        buf += c;
      });
      stdin.on("end", () => resolve(buf.split("\n")[0]!.replace(/\r$/, "")));
      stdin.on("error", reject);
    });
  }

  return new Promise((resolve, reject) => {
    stdout.write(label);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");

    let value = "";
    const cleanup = (): void => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
    };
    const onData = (chunk: string): void => {
      for (const ch of chunk) {
        const code = ch.charCodeAt(0);

        if (ch === "\r" || ch === "\n") {
          cleanup();
          stdout.write("\n");
          resolve(value);
          return;
        }
        // Raw mode swallows the default SIGINT, so handle Ctrl-C by hand.
        if (code === CTRL_C) {
          cleanup();
          stdout.write("\n");
          reject(new Error("cancelled"));
          return;
        }
        if (code === DEL || code === BACKSPACE) {
          value = value.slice(0, -1);
          continue;
        }
        if (code < 32) continue; // ignore arrows, tabs, escape sequences
        value += ch;
      }
    };

    stdin.on("data", onData);
  });
}

async function main(): Promise<void> {
  const email = arg("email") ?? DEFAULT_EMAIL;
  const displayName = arg("name") ?? DEFAULT_NAME;

  // Check before prompting: no point asking for a password we can't use.
  const existing = await pool.query("select 1 from users limit 1");
  if (existing.rowCount) {
    throw new Error(
      "this instance already has an account — setup is closed.\n" +
        "To add someone, mint an invite: npm run invite",
    );
  }

  console.log(`Creating the admin account for ${email} (${displayName}).`);
  const password = await promptSecret(`Password (min ${MIN_PASSWORD} chars): `);
  if (password.length < MIN_PASSWORD) {
    throw new Error(`password must be at least ${MIN_PASSWORD} characters`);
  }

  // Only worth confirming when a human is typing blind.
  if (process.stdin.isTTY) {
    const again = await promptSecret("Confirm password: ");
    if (again !== password) throw new Error("passwords did not match");
  }

  const user = await insertFirstAdmin({ email, password, displayName });
  console.log(`\nadmin created: ${user.email} (${user.displayName})`);
  console.log("Sign in at the app and invite everyone else from the Invites panel.");
}

main()
  .then(() => pool.end())
  .catch(async (err) => {
    await pool.end().catch(() => {});
    console.error(`\n${err.message ?? err}`);
    process.exit(1);
  });
