-- Google Drive copies: allow drive_uploads.status = 'removed'.
--
-- Payment receipts are now copied to Drive only once the payment is confirmed.
-- When a receipt is rejected and already has a Drive copy (made under the old
-- "copy on upload" rule), the Drive file is moved to the trash and its queue
-- row is marked 'removed' so the worker never retries it (lib/drive/purge.ts,
-- removeRejectedReceiptCopies). The row is kept as a record of what happened;
-- last_error holds the note "Moved to Drive trash … (Drive file <id>)".
--
-- Additive: only the CHECK constraint on status is widened. Existing rows are
-- untouched. Apply with the Supabase connector after the operator approves it.

ALTER TABLE public.drive_uploads DROP CONSTRAINT IF EXISTS drive_uploads_status_check;

ALTER TABLE public.drive_uploads
  ADD CONSTRAINT drive_uploads_status_check
  CHECK (status IN ('pending', 'done', 'failed', 'removed'));
