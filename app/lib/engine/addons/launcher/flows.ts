/** after such an error the transaction may still be on its way (lib/tx.ts says so in these words); any other error means step 1 was refused or never sent */
export const mayStillLand = (e: unknown): boolean => /may still land|did not say whether|confirmation timeout/i.test(e instanceof Error ? e.message : String(e));
