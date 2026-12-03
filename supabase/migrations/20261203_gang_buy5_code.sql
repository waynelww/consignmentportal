-- Standing "Buy 5 Free 1" member coupon (personal Shopify BXGY code,
-- customer-locked, unlimited uses). Granted once per member after their
-- first verified order — lazily on wallet view for existing members.
ALTER TABLE public.gang_members ADD COLUMN IF NOT EXISTS buy5_code TEXT;
ALTER TABLE public.gang_members ADD COLUMN IF NOT EXISTS buy5_granted_at TIMESTAMPTZ;
