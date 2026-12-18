package service

import (
	"time"

	"github.com/google/uuid"
)

// Private health photos on visits and vaccine records (PRD §6.12 HRC-000 (2),
// RFC §21.6).

// HealthFile is a stored photo as the client sees it: a signed URL that
// expires, never the stored path.
type HealthFile struct {
	ID        uuid.UUID `json:"id"`
	URL       string    `json:"url"`
	ExpiresAt time.Time `json:"expires_at"`
}
