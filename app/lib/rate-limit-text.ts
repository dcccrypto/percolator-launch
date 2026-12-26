// Split from errorMessages.ts, which needs the SDK for its other texts; this module imports nothing.

/** HTTP 429 / provider rate-limit wording. A bare "429" is NOT enough (base58 signatures contain digit runs). */
export function isRateLimitText(msg: string): boolean {
  if (/confirmation timeout|may still land/i.test(msg)) return false;
  return /too many requests|rate.?limits? exceeded|rate.?limited/i.test(msg) || (/\b429\b/.test(msg) && /rate.?limit/i.test(msg)) || /"code"\s*:\s*-32429\b/.test(msg);
}
