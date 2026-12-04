-- Update seeded doctors' specializations to their specific clinical roles.
BEGIN;

UPDATE doctors
SET specialization = 'General physician & pathologist', updated_at = now()
WHERE slug = 'shankar';

UPDATE doctors
SET specialization = 'Obstetrician & gynaecologist', updated_at = now()
WHERE slug = 'mahima';

COMMIT;
