export function parseTailnetToken(
  body: string,
  now: number,
): { value: string; expires: number } | null {
  if (body.includes("\\")) return null;
  for (const field of ["scope", "access_token", "token_type", "expires_in"]) {
    if ((body.match(new RegExp(`"${field}"\\s*:`, "g"))?.length ?? 0) > 1) return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const fields = parsed as Record<string, unknown>;
  if (
    typeof fields.access_token !== "string" ||
    !fields.access_token ||
    /\s/.test(fields.access_token) ||
    typeof fields.token_type !== "string" ||
    fields.token_type.toLowerCase() !== "bearer" ||
    typeof fields.expires_in !== "number" ||
    !Number.isFinite(fields.expires_in) ||
    fields.expires_in <= 0 ||
    (Object.hasOwn(fields, "scope") && fields.scope !== "devices:core:read")
  )
    return null;
  const expires = now + fields.expires_in * 1000;
  return Number.isSafeInteger(expires) ? { value: fields.access_token, expires } : null;
}
