/** The highest transaction version a read asks the node for: legacy, 0 and 1. A node does not give a transaction of a higher version than the one asked for (JSON-RPC error -32015). */
export const MAX_TX_VERSION = 1;
