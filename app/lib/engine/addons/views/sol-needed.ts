/** The SOL a wallet must hold before a press that makes an account: what lib/tx.ts asks for before it opens the wallet, said upwards. */
import { RENT_PER_BYTE } from "@/lib/rent";
import { SOL_FLOOR_LAMPORTS } from "@/lib/sol-floor";
import { solUp } from "../token-launch/cost";

/** an account's rent is counted over its bytes and these */
const EMPTY_ACCOUNT = 128;
/** for the network fee of the one transaction */
const FEE_ROOM_LAMPORTS = 100_000;
export const rentSays = (bytes: number, perByte = RENT_PER_BYTE): string => solUp((bytes + EMPTY_ACCOUNT) * perByte);
export const holdSays = (bytes: number, perByte = RENT_PER_BYTE): string => solUp((bytes + EMPTY_ACCOUNT) * perByte + SOL_FLOOR_LAMPORTS + FEE_ROOM_LAMPORTS);
