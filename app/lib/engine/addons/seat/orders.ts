/** Signed orders and seats, from the SDK (companions.poolOrders): one place to import them from. */
import { companions } from "@percolator/lean";

export const {
  SEAT_SIZE, KEYS, ORDER_SIZE, ALL, ORDER_GAP, PUSH_LIFE, OERR, MOST_SLOTS, deriveSeat, parseSeat, mayTrade, fillEvent, orderMessage, parseOrder,
  prepareSeatIxs, openSeat, seatRecord, setKey, seatWithdraw, askClose, dropClose, closeSeat, settleClose, fresh,
} = companions.poolOrders;
export type Order = companions.poolOrders.Order;
export type Pool = companions.poolOrders.Pool;
export type Seat = companions.poolOrders.Seat;
