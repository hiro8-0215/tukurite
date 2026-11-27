-- Upgrade transfers for atomic multi-recipient Solana Devnet batch distributions and demo rounds.
ALTER TABLE public.transfers ALTER COLUMN amount TYPE bigint;
ALTER TABLE public.transfers ADD COLUMN IF NOT EXISTS batch_id text;
ALTER TABLE public.transfers ADD COLUMN IF NOT EXISTS round integer NOT NULL DEFAULT 1;
DROP INDEX IF EXISTS public.transfer_signature;
CREATE UNIQUE INDEX IF NOT EXISTS transfer_signature_author ON public.transfers(signature, author) WHERE signature IS NOT NULL;
CREATE INDEX IF NOT EXISTS transfers_batch_id ON public.transfers(batch_id) WHERE batch_id IS NOT NULL;
