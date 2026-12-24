-- +goose Up
-- Caregivers who claimed an invite with their phone were saved without a
-- name, so the timeline, team list and shifts showed their phone number.
-- The claim now stores the name the owner typed on the invite; this gives
-- the same name to accounts that claimed before the fix. Accounts that
-- already have a name keep it. With several claimed invites, the latest wins.
UPDATE users u
SET full_name = inv.invitee_name, updated_at = now()
FROM (
    SELECT DISTINCT ON (consumed_by) consumed_by, btrim(invitee_name) AS invitee_name
    FROM invitations
    WHERE consumed_by IS NOT NULL AND btrim(invitee_name) <> ''
    ORDER BY consumed_by, consumed_at DESC
) inv
WHERE u.id = inv.consumed_by
  AND (u.full_name IS NULL OR btrim(u.full_name) = '');

-- +goose Down
-- Nothing to undo: which names were filled in here is not recorded, and
-- clearing them would bring the phone numbers back.
SELECT 1;
