/**
 * prog #816 (6814fad9): CloseSlab refused (or would refuse) Custom 137 CloseSlabAuxRentOpen. One calm line each.
 *
 * Two wordings, because what the user has paid differs:
 *  - BEFORE SEND (the app stopped before signing, or the pre-sign simulation refused): nothing was signed or sent.
 *  - REFUSED (seen after the batch was signed and broadcast, or from a generic error-code lookup that cannot tell
 *    which): a refused transaction still pays its network fee, and earlier transactions in the same approval
 *    (own-portfolio cleanups, the resolve step) may already have landed. Never claim "Nothing was sent" here.
 */
const WHAT =
  "this market still has extra accounts holding rent (insurance units, an Earn vault record or a creator fee payee) " +
  "that the close did not include.";

export const V22_CLOSE_AUX_RENT_COPY = `Cannot close yet: ${WHAT} Refresh and try again. Nothing was sent.`;

export const V22_CLOSE_AUX_RENT_REFUSED_COPY =
  `The close was refused: ${WHAT} If a transaction was sent, its network fee was paid, and earlier steps in the same ` +
  "approval may have gone through. Refresh and try again.";
