-- +goose Up
-- Invite flow v2 (docs/design/invite-and-edit.md §1 step 2): an invitation
-- names the recipients the caregiver will look after, and claiming it assigns
-- them. invitations.recipient_id held at most one and was never applied on
-- claim; it is copied here and left in place (append-only migrations).
CREATE TABLE invitation_recipients (
    invitation_id UUID NOT NULL REFERENCES invitations(id) ON DELETE CASCADE,
    recipient_id  UUID NOT NULL REFERENCES care_recipients(id) ON DELETE CASCADE,
    PRIMARY KEY (invitation_id, recipient_id)
);

CREATE INDEX idx_invitation_recipients_recipient ON invitation_recipients(recipient_id);

INSERT INTO invitation_recipients (invitation_id, recipient_id)
SELECT id, recipient_id FROM invitations WHERE recipient_id IS NOT NULL;

-- +goose Down
DROP TABLE IF EXISTS invitation_recipients;
