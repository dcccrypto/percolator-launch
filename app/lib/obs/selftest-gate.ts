/** Gate for /api/obs-selftest: closed unless OBS_SELFTEST_TOKEN is set and x-obs-token equals it. */
export function selftestAllowed(headerToken: string | null, envToken: string | undefined): boolean {
  return !!envToken && envToken.length > 0 && headerToken === envToken;
}
