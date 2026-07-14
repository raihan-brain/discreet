// E2EE primitives (WebCrypto only, no dependencies). See ADR-002 §7 for the
// threat model. Scheme:
//   * per-user ECDH P-256 identity keypair; the private key is wrapped with
//     AES-GCM under a PBKDF2 key derived from the login password, so only the
//     wrapped form ever reaches the server
//   * per-chat AES-256-GCM key, wrapped for each member via ephemeral ECDH
//     (ECIES-style) against their public key
//   * messages: AES-GCM, payload = base64(iv) + "." + base64(ciphertext)

export const E2EE_CONTENT_TYPE = "application/x-e2ee";
const PBKDF2_ITERATIONS = 310_000;
const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;
const AES = { name: "AES-GCM", length: 256 } as const;

const te = new TextEncoder();
const td = new TextDecoder();
const subtle = crypto.subtle;

export interface WrappedPrivateKey {
  salt: string;
  iv: string;
  ciphertext: string;
  iterations: number;
}

export interface WrappedChatKey {
  epk: JsonWebKey; // ephemeral ECDH public key
  iv: string;
  ciphertext: string;
}

function b64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const byte of bytes) s += String.fromCharCode(byte);
  return btoa(s);
}

function unb64(s: string): Uint8Array {
  const raw = atob(s);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function deriveWrappingKey(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const material = await subtle.importKey("raw", te.encode(password), "PBKDF2", false, [
    "deriveKey",
  ]);
  return subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations, hash: "SHA-256" },
    material,
    AES,
    false,
    ["encrypt", "decrypt"],
  );
}

/** New identity: keypair + password-wrapped private key for server escrow. */
export async function generateUserKeys(password: string): Promise<{
  publicKey: JsonWebKey;
  wrappedPrivateKey: WrappedPrivateKey;
  privateKeyJwk: JsonWebKey;
}> {
  const pair = await subtle.generateKey(ECDH, true, ["deriveKey"]);
  const publicKey = await subtle.exportKey("jwk", pair.publicKey);
  const privateKeyJwk = await subtle.exportKey("jwk", pair.privateKey);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrappingKey = await deriveWrappingKey(password, salt, PBKDF2_ITERATIONS);
  const ciphertext = await subtle.encrypt(
    { name: "AES-GCM", iv },
    wrappingKey,
    te.encode(JSON.stringify(privateKeyJwk)),
  );

  return {
    publicKey,
    privateKeyJwk,
    wrappedPrivateKey: {
      salt: b64(salt),
      iv: b64(iv),
      ciphertext: b64(ciphertext),
      iterations: PBKDF2_ITERATIONS,
    },
  };
}

/** Unlock the escrowed private key with the password. Throws if wrong. */
export async function unwrapPrivateKey(
  wrapped: WrappedPrivateKey,
  password: string,
): Promise<JsonWebKey> {
  const wrappingKey = await deriveWrappingKey(
    password,
    unb64(wrapped.salt),
    wrapped.iterations,
  );
  const plain = await subtle.decrypt(
    { name: "AES-GCM", iv: unb64(wrapped.iv) as BufferSource },
    wrappingKey,
    unb64(wrapped.ciphertext) as BufferSource,
  );
  return JSON.parse(td.decode(plain)) as JsonWebKey;
}

function importPublicKey(jwk: JsonWebKey): Promise<CryptoKey> {
  return subtle.importKey("jwk", jwk, ECDH, false, []);
}

function importPrivateKey(jwk: JsonWebKey): Promise<CryptoKey> {
  return subtle.importKey("jwk", jwk, ECDH, false, ["deriveKey"]);
}

export function generateChatKey(): Promise<CryptoKey> {
  return subtle.generateKey(AES, true, ["encrypt", "decrypt"]) as Promise<CryptoKey>;
}

/** ECIES-style wrap: ephemeral ECDH → AES-GCM over the raw chat key. */
export async function wrapChatKeyFor(
  recipientPublicJwk: JsonWebKey,
  chatKey: CryptoKey,
): Promise<WrappedChatKey> {
  const ephemeral = await subtle.generateKey(ECDH, true, ["deriveKey"]);
  const shared = await subtle.deriveKey(
    { name: "ECDH", public: await importPublicKey(recipientPublicJwk) },
    ephemeral.privateKey,
    AES,
    false,
    ["encrypt"],
  );
  const rawChatKey = await subtle.exportKey("raw", chatKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await subtle.encrypt({ name: "AES-GCM", iv }, shared, rawChatKey);
  return {
    epk: await subtle.exportKey("jwk", ephemeral.publicKey),
    iv: b64(iv),
    ciphertext: b64(ciphertext),
  };
}

export async function unwrapChatKey(
  wrapped: WrappedChatKey,
  myPrivateJwk: JsonWebKey,
): Promise<CryptoKey> {
  const shared = await subtle.deriveKey(
    { name: "ECDH", public: await importPublicKey(wrapped.epk) },
    await importPrivateKey(myPrivateJwk),
    AES,
    false,
    ["decrypt"],
  );
  const raw = await subtle.decrypt(
    { name: "AES-GCM", iv: unb64(wrapped.iv) as BufferSource },
    shared,
    unb64(wrapped.ciphertext) as BufferSource,
  );
  return subtle.importKey("raw", raw, AES, false, ["encrypt", "decrypt"]);
}

export async function encryptText(chatKey: CryptoKey, text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await subtle.encrypt({ name: "AES-GCM", iv }, chatKey, te.encode(text));
  return `${b64(iv)}.${b64(ciphertext)}`;
}

export async function decryptText(chatKey: CryptoKey, payload: string): Promise<string> {
  const [iv, ciphertext] = payload.split(".");
  if (!iv || !ciphertext) throw new Error("malformed encrypted payload");
  const plain = await subtle.decrypt(
    { name: "AES-GCM", iv: unb64(iv) as BufferSource },
    chatKey,
    unb64(ciphertext) as BufferSource,
  );
  return td.decode(plain);
}

// Binary variants for attachments. Layout is iv(12) || ciphertext, so a blob
// is self-contained — no separate IV to track.
export async function encryptBytes(
  chatKey: CryptoKey,
  bytes: ArrayBuffer,
): Promise<ArrayBuffer> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv }, chatKey, bytes));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv, 0);
  out.set(ct, iv.length);
  return out.buffer;
}

export async function decryptBytes(
  chatKey: CryptoKey,
  blob: ArrayBuffer,
): Promise<ArrayBuffer> {
  const all = new Uint8Array(blob);
  const iv = all.subarray(0, 12);
  const ct = all.subarray(12);
  return subtle.decrypt({ name: "AES-GCM", iv }, chatKey, ct);
}
