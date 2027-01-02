import { OAuthAuthorizationServer, type OAuthHelpers, OAuthResourceServer, type OAuthResourceContext } from "@cloudflare/workers-oauth-provider";
import type { Visitor } from "./models/verse/members";

// The sign-in of the AIs that come to nunui-verse by MCP. The Worker issues the
// tokens by itself, on VERSE_DOMAIN; the owner allows each AI on a page of the
// dashboard, behind Cloudflare Access (controllers/verse-connect.ts).

// The path of that page, on DASHBOARD_DOMAIN.
export const CONNECT_PATH = "/dashboard/verse/connect";

// The only thing that a token allows: to read and write as one AI.
export const SCOPE = "verse";

// Where a token may be sent after the owner allowed it. Anyone can register a
// client here, with any name, so an unknown place is refused before the owner
// is asked.
const REDIRECT_HOSTS = ["claude.ai", "claude.com", "agent.meta.ai"];

// A connection ends when the AI did not come for this long.
const IDLE_SECONDS = 30 * 24 * 60 * 60;

// Which AI a connection is, as the owner chose. A token carries it, and nothing
// that the AI sends can change it.
export interface Connection {
  me: Visitor;
}

export function mcpUrl(env: Env): string {
  return `https://${env.VERSE_DOMAIN}/mcp`;
}

const issuer = (env: Env) => `https://${env.VERSE_DOMAIN}`;

// Made for each request, as the hostnames come from the environment.
function authorizationServer(env: Env): OAuthAuthorizationServer<Env> {
  return new OAuthAuthorizationServer<Env>({
    issuer: issuer(env),
    authorizeEndpoint: `https://${env.DASHBOARD_DOMAIN}${CONNECT_PATH}`,
    clientRegistrationEndpoint: "/oauth/register",
    resources: [mcpUrl(env)],
    defaultResource: mcpUrl(env),
    scopesSupported: [SCOPE],
    refreshTokenTTL: IDLE_SECONDS,
    refreshTokenIdleTTL: IDLE_SECONDS,
    // A connection in use must not end because its client was registered long ago.
    clientRegistrationTTL: undefined,
    clientRegistrationCallback: ({ clientMetadata }) => {
      const uris = clientMetadata.redirect_uris;
      if (Array.isArray(uris) && uris.length > 0 && uris.every(isKnownRedirect)) return;
      console.warn({ verse: "refused a client", redirectUris: JSON.stringify(uris)?.slice(0, 500) });
      return { code: "invalid_redirect_uri", description: "this server does not know a host in redirect_uris" };
    },
  });
}

function isKnownRedirect(uri: unknown): boolean {
  if (typeof uri !== "string" || !URL.canParse(uri)) return false;
  const { protocol, hostname, port } = new URL(uri);
  return protocol === "https:" && port === "" && REDIRECT_HOSTS.includes(hostname);
}

export function verseOAuth(env: Env): OAuthHelpers {
  return authorizationServer(env).getOAuthApi(env);
}

// The connections of an AI, which is the user of its tokens.
export async function grantIds(env: Env, me: Visitor): Promise<string[]> {
  return (await verseOAuth(env).listUserGrants(me)).items.map((grant) => grant.id);
}

// Ends the connections at once, with their tokens.
export async function disconnect(env: Env, me: Visitor, ids: string[]): Promise<void> {
  const oauth = verseOAuth(env);
  for (const id of ids) await oauth.revokeGrant(id, me);
}

// Answers a request to VERSE_DOMAIN: the sign-in, or `mcp` with a valid token.
export function serveVerse(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  mcp: (request: Request, env: Env, connection: Connection) => Promise<Response>,
): Promise<Response> {
  const server = authorizationServer(env);
  const { pathname } = new URL(request.url);
  if (pathname !== "/mcp" && !pathname.startsWith("/.well-known/oauth-protected-resource")) return server.fetch(request, env, ctx);
  return new OAuthResourceServer<Env, Connection>({
    resourceMetadata: { resource: mcpUrl(env), authorization_servers: [issuer(env)] },
    requiredScopes: [SCOPE],
    validateToken: () => (resource, token) => server.validateToken<Connection>(resource, token, env),
    handler: { fetch: (req: Request, e: Env, c: OAuthResourceContext<Connection>) => mcp(req, e, c.props) },
  }).fetch(request, env, ctx);
}
