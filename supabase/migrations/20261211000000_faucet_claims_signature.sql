-- RC21: the mint signature of a pending (202) faucet claim, so check-again can release exactly that claim and no other.
-- Nullable: a row without a signature is never released by check-again. The route fails closed while this column is absent.
ALTER TABLE faucet_claims ADD COLUMN IF NOT EXISTS signature TEXT;
CREATE INDEX IF NOT EXISTS idx_faucet_claims_signature ON faucet_claims(signature) WHERE signature IS NOT NULL;
