import { describe, expect, it } from "vitest";
import { verifyAccessToken } from "../src/access";

const ENV = { ACCESS_TEAM_DOMAIN: "nui.cloudflareaccess.com", ACCESS_AUD: "the-aud" };
const NOW = 1_800_000_000;

function base64url(bytes: Uint8Array | string): string {
  const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  return btoa(String.fromCharCode(...data)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function signer() {
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) };
  const pair = (await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = { ...((await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey), kid: "k1" };
  const sign = async (claims: object, header: object = { alg: "RS256", kid: "k1" }) => {
    const body = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
    const signature = await crypto.subtle.sign(algorithm, pair.privateKey, new TextEncoder().encode(body));
    return `${body}.${base64url(new Uint8Array(signature))}`;
  };
  return { jwk, sign };
}

const CLAIMS = { aud: ["the-aud"], iss: "https://nui.cloudflareaccess.com", exp: NOW + 60, nbf: NOW - 60 };

describe("verifyAccessToken", () => {
  it("accepts a token of the application", async () => {
    const { jwk, sign } = await signer();
    expect(await verifyAccessToken(await sign(CLAIMS), ENV, [jwk], NOW)).toBe(true);
  });

  it("rejects a token for another application", async () => {
    const { jwk, sign } = await signer();
    expect(await verifyAccessToken(await sign({ ...CLAIMS, aud: ["other"] }), ENV, [jwk], NOW)).toBe(false);
  });

  it("rejects a token of another team", async () => {
    const { jwk, sign } = await signer();
    const token = await sign({ ...CLAIMS, iss: "https://evil.cloudflareaccess.com" });
    expect(await verifyAccessToken(token, ENV, [jwk], NOW)).toBe(false);
  });

  it("rejects an expired token", async () => {
    const { jwk, sign } = await signer();
    expect(await verifyAccessToken(await sign({ ...CLAIMS, exp: NOW - 1 }), ENV, [jwk], NOW)).toBe(false);
  });

  it("rejects a token signed by another key", async () => {
    const { jwk } = await signer();
    const other = await signer();
    expect(await verifyAccessToken(await other.sign(CLAIMS), ENV, [jwk], NOW)).toBe(false);
  });

  it("rejects a token whose claims were changed", async () => {
    const { jwk, sign } = await signer();
    const [header, , signature] = (await sign(CLAIMS)).split(".");
    const forged = `${header}.${base64url(JSON.stringify({ ...CLAIMS, aud: ["the-aud", "x"] }))}.${signature}`;
    expect(await verifyAccessToken(forged, ENV, [jwk], NOW)).toBe(false);
  });

  it("rejects a signature that is not base64url", async () => {
    const { jwk, sign } = await signer();
    const [header, payload] = (await sign(CLAIMS)).split(".");
    expect(await verifyAccessToken(`${header}.${payload}.!!!`, ENV, [jwk], NOW)).toBe(false);
  });

  it("rejects an unsigned token", async () => {
    const { jwk, sign } = await signer();
    expect(await verifyAccessToken(await sign(CLAIMS, { alg: "none", kid: "k1" }), ENV, [jwk], NOW)).toBe(false);
    expect(await verifyAccessToken("garbage", ENV, [jwk], NOW)).toBe(false);
  });
});
