// formerDeviceId is the fingerprint, the id of the nui before the CN was.
export type AuthResult = { ok: true; deviceId: string | null; formerDeviceId?: string } | { ok: false };

// Checks the client certificate that Cloudflare verified at the edge.
// The certificate's common name (CN, the name given to
// tools/make-client-csr.sh) identifies each nui, so that a new certificate
// made with the same name keeps the nui's skills and records. A certificate
// without a CN is known by its fingerprint.
export function verifyClientCert(request: Request, env: Env): AuthResult {
  if (env.REQUIRE_MTLS !== "true") return { ok: true, deviceId: null };
  const tls = request.cf?.tlsClientAuth as
    | {
        certVerified?: string;
        certRevoked?: string;
        certFingerprintSHA256?: string;
        certSubjectDNRFC2253?: string;
      }
    | undefined;
  if (tls?.certVerified !== "SUCCESS") return { ok: false };
  // A revoked certificate still has certVerified "SUCCESS", so check it separately.
  if (tls.certRevoked === "1") return { ok: false };
  const fingerprint = tls.certFingerprintSHA256 ?? null;
  const name = commonName(tls.certSubjectDNRFC2253);
  if (name === null) return { ok: true, deviceId: fingerprint };
  return { ok: true, deviceId: name, ...(fingerprint ? { formerDeviceId: fingerprint } : {}) };
}

// The CN of a distinguished name in RFC 2253 form, such as
// "CN=nunui-1,O=Example", with its escapes undone. Null if there is none.
// The name is split into its attributes first, so that an escaped "," or "+"
// in another value does not start one.
export function commonName(dn: string | undefined): string | null {
  if (!dn) return null;
  for (const attribute of attributes(dn)) {
    const equals = attribute.indexOf("=");
    if (equals < 0 || attribute.slice(0, equals).trim().toUpperCase() !== "CN") continue;
    const name = unescapeValue(attribute.slice(equals + 1)).trim();
    return name === "" ? null : name;
  }
  return null;
}

// The attributes of a distinguished name, split at the "," and "+" that are
// not escaped, with their escapes kept.
function attributes(dn: string): string[] {
  const found: string[] = [];
  let start = 0;
  for (let i = 0; i < dn.length; i++) {
    if (dn[i] === "\\") {
      i++;
    } else if (dn[i] === "," || dn[i] === "+") {
      found.push(dn.slice(start, i));
      start = i + 1;
    }
  }
  found.push(dn.slice(start));
  return found;
}

// Undoes the escapes of a value: "\," and the like, and "\2C" (a byte in hex,
// which may be part of a character in UTF-8).
function unescapeValue(value: string): string {
  const encoder = new TextEncoder();
  const bytes: number[] = [];
  let last = 0;
  for (const match of value.matchAll(/\\(?:([0-9a-fA-F]{2})|(.))/gsu)) {
    bytes.push(...encoder.encode(value.slice(last, match.index)));
    if (match[1] !== undefined) bytes.push(Number.parseInt(match[1], 16));
    else bytes.push(...encoder.encode(match[2]));
    last = match.index + match[0].length;
  }
  bytes.push(...encoder.encode(value.slice(last)));
  return new TextDecoder().decode(new Uint8Array(bytes));
}
