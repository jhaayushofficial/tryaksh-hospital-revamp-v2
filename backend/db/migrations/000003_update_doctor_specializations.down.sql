-- Revert seeded doctors' specializations back to General Medicine.
BEGIN;

UPDATE doctors
SET specialization = 'General Medicine', updated_at = now()
WHERE slug IN ('shankar', 'mahima');

COMMIT;
