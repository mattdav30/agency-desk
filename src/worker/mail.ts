import { EmailMessage } from "cloudflare:email";
import type { Env } from "./index";

/** True when email alerts have everything they need. */
export const mailReady = (env: Env) => !!(env.EMAIL && env.ALERT_EMAIL && env.ALERT_FROM);

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const clean = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

/** Sends one plain text email through Cloudflare Email Routing. Returns false when it cannot. */
export async function sendMail(env: Env, subject: string, text: string): Promise<boolean> {
  if (!mailReady(env)) return false;
  const from = clean(env.ALERT_FROM!), to = clean(env.ALERT_EMAIL!);
  const raw = [
    `From: Agency Desk <${from}>`,
    `To: ${to}`,
    `Subject: =?UTF-8?B?${b64(clean(subject))}?=`,
    `Message-ID: <${crypto.randomUUID()}@${from.split("@")[1] ?? "agency-desk"}>`,
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64(text).replace(/(.{76})/g, "$1\r\n"),
  ].join("\r\n");
  try {
    await env.EMAIL!.send(new EmailMessage(from, to, raw));
    return true;
  } catch (e) {
    console.error("email", (e as Error).message);
    return false;
  }
}
