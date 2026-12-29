/**
 * Server-only symmetric sealing for credentials that must survive between
 * requests without being readable by the browser.
 *
 * AES-256-GCM with the caller's identity bound as additional authenticated
 * data, so a sealed blob copied to another account fails to open.
 */

const KEY_BYTES = 32;
const IV_BYTES = 12;

export class SealError extends Error {}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function parseSealKey(raw: string | undefined): Uint8Array<ArrayBuffer> | null {
  if (!raw) return null;
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = fromBase64Url(raw.trim());
  } catch {
    return null;
  }
  return bytes.length === KEY_BYTES ? bytes : null;
}

async function keyMaterial(key: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", key, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

/** Returns a URL-safe token: base64url(iv).base64url(ciphertext). */
export async function sealSecret(
  plaintext: string,
  key: Uint8Array<ArrayBuffer>,
  context: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(IV_BYTES)));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(context) },
    await keyMaterial(key),
    new TextEncoder().encode(plaintext),
  );
  return `${toBase64Url(iv)}.${toBase64Url(new Uint8Array(cipher))}`;
}

/** Throws SealError for anything malformed, tampered with, or bound to another context. */
export async function openSecret(
  sealed: string,
  key: Uint8Array<ArrayBuffer>,
  context: string,
): Promise<string> {
  const [ivPart, dataPart] = sealed.split(".");
  if (!ivPart || !dataPart) throw new SealError("The sealed value is malformed.");
  try {
    const iv = fromBase64Url(ivPart);
    if (iv.length !== IV_BYTES) throw new SealError("The sealed value has an invalid nonce.");
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(context) },
      await keyMaterial(key),
      fromBase64Url(dataPart),
    );
    return new TextDecoder().decode(plain);
  } catch (error) {
    if (error instanceof SealError) throw error;
    throw new SealError("The sealed value could not be opened for this identity.");
  }
}
