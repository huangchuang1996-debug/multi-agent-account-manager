// E2EE crypto for diehao web client — byte-aligned with src-tauri/src/sync_bundle.rs.
// master = PBKDF2-SHA256(passphrase, "maam-ev-master-v1:{scope}", 120000 iter, 32 bytes)
// subkey = HMAC-SHA256(master, salt); cipher = AES-256-GCM(subkey, nonce12)
// envelope = {v:1, cipher:"aes-256-gcm", salt_b64, nonce_b64, ciphertext_b64}

const PBKDF2_ITERATIONS = 120000;
const EVENT_SCOPE_DEFAULT = "diehao-self-hosted-v1";

function b64ToBytes(b64) {
  const bin = atob(b64.trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
const te = new TextEncoder();
const td = new TextDecoder();

async function deriveMasterKey(passphrase, scope = EVENT_SCOPE_DEFAULT) {
  const keyMaterial = await crypto.subtle.importKey(
    "raw", te.encode(passphrase), "PBKDF2", false, ["deriveBits"]
  );
  const salt = te.encode(`maam-ev-master-v1:${scope}`);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS },
    keyMaterial, 256
  );
  return new Uint8Array(bits);
}

async function deriveSubkey(masterBytes, saltBytes) {
  const key = await crypto.subtle.importKey(
    "raw", masterBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, saltBytes);
  return new Uint8Array(sig.slice(0, 32));
}

export async function decryptEventEnvelope(envelopeJson, passphrase, scope = EVENT_SCOPE_DEFAULT) {
  const env = typeof envelopeJson === "string" ? JSON.parse(envelopeJson.trim()) : envelopeJson;
  if (env.v !== 1 || env.cipher !== "aes-256-gcm") throw new Error("不支持的加密版本");
  const salt = b64ToBytes(env.salt_b64);
  const nonce = b64ToBytes(env.nonce_b64);
  const ct = b64ToBytes(env.ciphertext_b64);
  const master = await deriveMasterKey(passphrase, scope);
  const subkey = await deriveSubkey(master, salt);
  const aesKey = await crypto.subtle.importKey("raw", subkey, { name: "AES-GCM" }, false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, aesKey, ct);
  return JSON.parse(td.decode(plain));
}

export async function encryptEventEnvelope(value, passphrase, scope = EVENT_SCOPE_DEFAULT) {
  const master = await deriveMasterKey(passphrase, scope);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const subkey = await deriveSubkey(master, salt);
  const aesKey = await crypto.subtle.importKey("raw", subkey, { name: "AES-GCM" }, false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce }, aesKey, te.encode(JSON.stringify(value))
  ));
  return JSON.stringify({
    v: 1, cipher: "aes-256-gcm",
    salt_b64: bytesToB64(salt), nonce_b64: bytesToB64(nonce), ciphertext_b64: bytesToB64(ct),
  });
}

// blob envelope (encrypt_sync_blob_envelope): same envelope shape, deterministic sha256 of ciphertext bytes.
export async function decryptBlobEnvelope(envelopeJson, passphrase, scope = EVENT_SCOPE_DEFAULT) {
  const env = typeof envelopeJson === "string" ? JSON.parse(envelopeJson.trim()) : envelopeJson;
  const salt = b64ToBytes(env.salt_b64);
  const nonce = b64ToBytes(env.nonce_b64);
  const ct = b64ToBytes(env.ciphertext_b64);
  const master = await deriveMasterKey(passphrase, scope);
  const subkey = await deriveSubkey(master, salt);
  const aesKey = await crypto.subtle.importKey("raw", subkey, { name: "AES-GCM" }, false, ["decrypt"]);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, aesKey, ct));
}
