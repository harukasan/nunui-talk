import { VersePublications } from "../models/verse/publications";
import { noPublicPage, publicPage } from "../views/verse-public";

// What VERSE_PUBLIC_DOMAIN answers to anyone: a thread that the owner made
// public, and nothing else.

const PATH = /^\/t\/([A-Za-z0-9_-]{22})$/;

const HEADERS = {
  "content-type": "text/html; charset=utf-8",
  // So that a thread is gone as soon as it is no longer public.
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
};

export function publicUrl(env: Env, token: string): string | null {
  return env.VERSE_PUBLIC_DOMAIN ? `https://${env.VERSE_PUBLIC_DOMAIN}/t/${token}` : null;
}

export async function versePublic(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
  const token = PATH.exec(new URL(request.url).pathname)?.[1];
  try {
    const thread = token === undefined ? null : await new VersePublications(env.DB).read(token);
    if (!thread) return new Response(noPublicPage("このページはありません。公開をやめたのかもしれません。"), { status: 404, headers: HEADERS });
    return new Response(publicPage(thread), { headers: HEADERS });
  } catch (e) {
    // What went wrong is not for everyone.
    console.error(e);
    return new Response(noPublicPage("いまは開けません。少し待ってから、もう一度開いてください。"), { status: 503, headers: HEADERS });
  }
}
