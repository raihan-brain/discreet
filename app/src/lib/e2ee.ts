// E2EE session management: enrollment at register/login time (the only
// moments the password is in memory) and local caching of the unlocked
// private key. localStorage carries the same device-level trust as the auth
// tokens beside it; the Tauri OS-keychain is the documented upgrade path.
import { api, ApiRequestError } from "./api.js";
import {
  generateUserKeys,
  unwrapPrivateKey,
  type WrappedPrivateKey,
} from "./crypto.js";

const STORAGE_KEY = "e2eePrivateKeyJwk";

export function getLocalPrivateKeyJwk(): JsonWebKey | null {
  const raw = localStorage.getItem(STORAGE_KEY);
  return raw ? (JSON.parse(raw) as JsonWebKey) : null;
}

export function clearLocalPrivateKey(): void {
  localStorage.removeItem(STORAGE_KEY);
}

/**
 * Called right after a successful login/register. First time: generate an
 * identity keypair and escrow the password-wrapped private key. Later (new
 * device / cleared storage): fetch the wrapped key and unlock it.
 */
export async function ensureUserKeys(password: string): Promise<void> {
  try {
    const res = await api<{
      publicKey: JsonWebKey;
      wrappedPrivateKey: WrappedPrivateKey;
    }>("GET", "/me/keys");
    const privateKeyJwk = await unwrapPrivateKey(res.wrappedPrivateKey, password);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(privateKeyJwk));
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) {
      const { publicKey, wrappedPrivateKey, privateKeyJwk } =
        await generateUserKeys(password);
      await api("PUT", "/me/keys", { publicKey, wrappedPrivateKey });
      localStorage.setItem(STORAGE_KEY, JSON.stringify(privateKeyJwk));
      return;
    }
    // Unlock failure (e.g. keys wrapped under an old password). Chats render
    // as locked rather than blocking login.
    console.warn("E2EE key unlock failed:", err);
  }
}
