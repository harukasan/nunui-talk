export type AuthResult = { ok: true; deviceId: string | null } | { ok: false };

// Checks the client certificate that Cloudflare verified at the edge.
// The certificate fingerprint identifies each device.
export function verifyClientCert(request: Request, env: Env): AuthResult {
  if (env.REQUIRE_MTLS !== "true") return { ok: true, deviceId: null };
  const tls = request.cf?.tlsClientAuth as
    | { certVerified?: string; certRevoked?: string; certFingerprintSHA256?: string }
    | undefined;
  if (tls?.certVerified !== "SUCCESS") return { ok: false };
  // A revoked certificate still has certVerified "SUCCESS", so check it separately.
  if (tls.certRevoked === "1") return { ok: false };
  return { ok: true, deviceId: tls.certFingerprintSHA256 ?? null };
}
