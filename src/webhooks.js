import { createHmac, timingSafeEqual } from "node:crypto";

export const sign = (raw, secret) => createHmac("sha256", secret).update(raw).digest("hex");

/** Returns the parsed event, or throws with a reason. */
export function verify(raw, signature, secret, { toleranceSec = 300, now = Date.now() } = {}) {
  if (!signature) throw new Error("missing X-Concierge-Signature header");
  const a = Buffer.from(sign(raw, secret), "hex");
  const b = Buffer.from(String(signature).trim().toLowerCase(), "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new Error("signature mismatch");
  const event = JSON.parse(Buffer.from(raw).toString("utf8"));
  if (toleranceSec > 0) {
    const ts = Date.parse(event?.timestamp);
    if (Number.isNaN(ts) || Math.abs(now - ts) > toleranceSec * 1000) throw new Error("timestamp missing or outside tolerance");
  }
  return event;
}
