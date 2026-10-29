// Checks the token that Cloudflare Access adds to the requests it let in, so
// that the dashboard cannot be opened around Access. Only `pnpm run dev` sets
// REQUIRE_ACCESS to false; any other value keeps the check.
export async function verifyAccess(request: Request, env: Env): Promise<boolean> {
  if (env.REQUIRE_ACCESS === "false") return true;
  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token || !env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return false;
  try {
    const keys = await accessKeys(env.ACCESS_TEAM_DOMAIN, tokenKid(token));
    return await verifyAccessToken(token, env, keys);
  } catch (e) {
    // A broken token or keys that cannot be fetched only close the dashboard.
    console.warn({ access: e instanceof Error ? e.message : String(e) });
    return false;
  }
}

function tokenKid(token: string): string | undefined {
  try {
    return JSON.parse(new TextDecoder().decode(base64url(token.split(".")[0]))).kid;
  } catch {
    return undefined;
  }
}

type Jwk = JsonWebKey & { kid?: string };

// Whether the JWT is signed by one of the keys, for ACCESS_AUD, and not expired.
export async function verifyAccessToken(
  token: string,
  env: Pick<Env, "ACCESS_TEAM_DOMAIN" | "ACCESS_AUD">,
  keys: Jwk[],
  now = Date.now() / 1000,
): Promise<boolean> {
  const [header, payload, signature] = token.split(".");
  if (!header || !payload || !signature) return false;
  let head: { alg?: string; kid?: string };
  let claims: { aud?: string | string[]; iss?: string; exp?: number; nbf?: number };
  try {
    head = JSON.parse(new TextDecoder().decode(base64url(header)));
    claims = JSON.parse(new TextDecoder().decode(base64url(payload)));
  } catch {
    return false;
  }
  const jwk = keys.find((key) => key.kid === head.kid);
  if (head.alg !== "RS256" || !jwk) return false;
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  try {
    const key = await crypto.subtle.importKey("jwk", jwk, algorithm, false, ["verify"]);
    const data = new TextEncoder().encode(`${header}.${payload}`);
    if (!(await crypto.subtle.verify(algorithm, key, base64url(signature), data))) return false;
  } catch {
    return false;
  }
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  return (
    audiences.includes(env.ACCESS_AUD) &&
    claims.iss === `https://${env.ACCESS_TEAM_DOMAIN}` &&
    typeof claims.exp === "number" &&
    claims.exp > now &&
    (claims.nbf === undefined || claims.nbf <= now + 60)
  );
}

function base64url(text: string): Uint8Array<ArrayBuffer> {
  const base64 = text.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
}

// The signing keys of the team, kept for an hour. Access rotates them, so a
// token signed by a key not kept fetches them again, at most once a minute.
let cached: { domain: string; keys: Jwk[]; at: number } | null = null;

async function accessKeys(domain: string, kid: string | undefined): Promise<Jwk[]> {
  if (cached?.domain === domain) {
    const age = Date.now() - cached.at;
    const known = cached.keys.some((key) => key.kid === kid);
    if (age < 60_000 || (known && age < 3600_000)) return cached.keys;
  }
  const response = await fetch(`https://${domain}/cdn-cgi/access/certs`);
  if (!response.ok) throw new Error(`Access keys: ${response.status}`);
  const { keys } = (await response.json()) as { keys: Jwk[] };
  cached = { domain, keys, at: Date.now() };
  return keys;
}
