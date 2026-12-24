-- +goose Up
-- The phone the owner typed on the invite, normalized (E.164). The claim
-- page shows it masked and the claim uses it when the caregiver does not
-- type another, so they are not asked for it twice. Wiped when the invite
-- is claimed or revoked: it is only needed until then.
ALTER TABLE invitations ADD COLUMN invitee_phone TEXT;

-- +goose Down
ALTER TABLE invitations DROP COLUMN IF EXISTS invitee_phone;
