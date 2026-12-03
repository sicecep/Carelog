-- An urgent incident (high, emergency) may have a short description: it is
-- often written mid-crisis (docs/design/incident-sheet.md §2, decided
-- 2026-12-03). Low and medium keep the 20-character minimum. Mirrors
-- domain.Severity.MinDescriptionLength.

-- +goose Up
ALTER TABLE incidents
    DROP CONSTRAINT incident_description_check,
    ADD CONSTRAINT incident_description_check CHECK (
        char_length(description) <= 1000
        AND (
            char_length(description) >= 20
            OR (severity IN ('high', 'emergency') AND char_length(description) >= 5)
        )
    );

-- +goose Down
-- NOT VALID: urgent reports saved with 5–19 characters stay; new rows need 20 again.
ALTER TABLE incidents
    DROP CONSTRAINT incident_description_check,
    ADD CONSTRAINT incident_description_check
        CHECK (char_length(description) >= 20 AND char_length(description) <= 1000) NOT VALID;
