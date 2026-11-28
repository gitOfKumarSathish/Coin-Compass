import { generate } from "otplib";

/** Produce a valid current TOTP code for a base32 secret (matches the server's otplib). */
export async function totpCode(secret: string): Promise<string> {
  return generate({ secret });
}

/** Generate the next step's code; server verification allows one step of drift. */
export async function nextTotpCode(secret: string): Promise<string> {
  const nextStepEpoch = (Math.floor(Date.now() / 30_000) + 1) * 30;
  return generate({ secret, epoch: nextStepEpoch });
}
