import { createHash, randomUUID } from "node:crypto";
import type { Context } from "@netlify/functions";

const OWNER_COOKIE = "moneymind_owner";
const OWNER_COOKIE_MAX_AGE = 60 * 60 * 24 * 400;
const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function getOwnerHash(req: Request, context: Context) {
  const existing = context.cookies.get(OWNER_COOKIE);
  const token = existing && UUID_PATTERN.test(existing) ? existing : randomUUID();
  context.cookies.set({
    name: OWNER_COOKIE,
    value: token,
    path: "/",
    httpOnly: true,
    secure: new URL(req.url).protocol === "https:",
    sameSite: "Lax",
    maxAge: OWNER_COOKIE_MAX_AGE,
  });
  return createHash("sha256").update(token).digest("hex");
}
