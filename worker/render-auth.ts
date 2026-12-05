import { assert } from "./core";
const issuer = "https://token.actions.githubusercontent.com";
const workflow =
  "Ba6list/Highlight_Editer/.github/workflows/archive.yml@refs/heads/main";
let cached: { expires: number; keys: JsonWebKey[] } | undefined;
const decode = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
    c.charCodeAt(0),
  );
export async function rendererIdentity(req: Request, audience: string) {
  const token = req.headers.get("authorization")?.replace(/^Bearer /, "") || "";
  assert(token.length < 16000, 401, "認証できません");
  const parts = token.split(".");
  assert(parts.length === 3, 401, "認証できません");
  let header: any, claims: any;
  try {
    header = JSON.parse(new TextDecoder().decode(decode(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(decode(parts[1])));
  } catch {
    assert(false, 401, "認証できません");
  }
  const t = Date.now() / 1000;
  assert(
    header.alg === "RS256" &&
      typeof header.kid === "string" &&
      claims.iss === issuer &&
      claims.aud === audience &&
      claims.repository_id === "1418551920" &&
      claims.repository === "Ba6list/Highlight_Editer" &&
      claims.ref === "refs/heads/main" &&
      claims.workflow_ref === workflow &&
      ["schedule", "workflow_dispatch"].includes(claims.event_name) &&
      claims.runner_environment === "github-hosted" &&
      typeof claims.exp === "number" &&
      claims.exp > t &&
      typeof claims.iat === "number" &&
      claims.iat <= t + 30 &&
      t - claims.iat < 900,
    401,
    "指定された動画作成ワークフローのみ接続できます",
  );
  if (
    !cached ||
    cached.expires < Date.now() ||
    !cached.keys.some((k: any) => k.kid === header.kid)
  ) {
    const r = await fetch(issuer + "/.well-known/jwks", {
      signal: AbortSignal.timeout(10000),
    });
    assert(r.ok, 503, "認証元を確認できません");
    const data = (await r.json()) as { keys: JsonWebKey[] };
    cached = { keys: data.keys, expires: Date.now() + 3600000 };
  }
  const key = cached.keys.find((k: any) => k.kid === header.kid);
  assert(key, 401, "認証キーが見つかりません");
  const publicKey = await crypto.subtle.importKey(
    "jwk",
    key,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  assert(
    await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      publicKey,
      decode(parts[2]),
      new TextEncoder().encode(parts[0] + "." + parts[1]),
    ),
    401,
    "認証できません",
  );
}
export async function tokenHash(token: string) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)),
    ),
  )
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
