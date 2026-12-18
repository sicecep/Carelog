// Package healthcrypto seals health details with AES-256-GCM before they are
// stored (RFC §21.4). It uses only the standard library.
//
// Sealed layout: 1-byte key-ID length | key ID | 12-byte nonce | GCM output.
// The key ID lets old rows open after the active key rotates.
package healthcrypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
)

const (
	keySize    = 32
	maxIDLen   = 32
	nonceSize  = 12
	listSep    = ","
	idKeySep   = ":"
	idLenBytes = 1
)

// ErrCannotDecrypt is the only error Open returns. It carries no detail so a
// caller can never leak why a row failed to open.
var ErrCannotDecrypt = errors.New("healthcrypto: cannot decrypt")

// Key is one named AES-256 key.
type Key struct {
	ID  string
	Raw []byte
}

// ParseKeys reads "k2:base64,k1:base64". The first key is the active one.
// Errors name the position of a bad entry but never its contents.
func ParseKeys(raw string) ([]Key, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, errors.New("no keys given")
	}
	parts := strings.Split(raw, listSep)
	keys := make([]Key, 0, len(parts))
	seen := make(map[string]bool, len(parts))
	for i, part := range parts {
		pos := i + 1
		id, encoded, ok := strings.Cut(strings.TrimSpace(part), idKeySep)
		if !ok {
			return nil, fmt.Errorf("key %d: want id:base64", pos)
		}
		if id == "" || len(id) > maxIDLen {
			return nil, fmt.Errorf("key %d: id must be 1-%d characters", pos, maxIDLen)
		}
		if seen[id] {
			return nil, fmt.Errorf("key %d: duplicate id", pos)
		}
		seen[id] = true
		b, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil {
			return nil, fmt.Errorf("key %d: not valid base64", pos)
		}
		if len(b) != keySize {
			return nil, fmt.Errorf("key %d: must decode to %d bytes", pos, keySize)
		}
		keys = append(keys, Key{ID: id, Raw: b})
	}
	return keys, nil
}

// Cipher seals with the first key and opens with any key it knows.
type Cipher struct {
	activeID string
	aeads    map[string]cipher.AEAD
}

// New builds a Cipher from parsed keys.
func New(keys []Key) (*Cipher, error) {
	if len(keys) == 0 {
		return nil, errors.New("healthcrypto: no keys")
	}
	c := &Cipher{activeID: keys[0].ID, aeads: make(map[string]cipher.AEAD, len(keys))}
	for _, k := range keys {
		block, err := aes.NewCipher(k.Raw)
		if err != nil {
			return nil, fmt.Errorf("healthcrypto: key %q: %w", k.ID, err)
		}
		aead, err := cipher.NewGCM(block)
		if err != nil {
			return nil, fmt.Errorf("healthcrypto: key %q: %w", k.ID, err)
		}
		c.aeads[k.ID] = aead
	}
	return c, nil
}

// Seal encrypts plaintext bound to aad, e.g. "health_cards:<recipientID>",
// so a sealed value copied to another row does not open.
func (c *Cipher) Seal(plaintext []byte, aad string) ([]byte, error) {
	header := make([]byte, 0, idLenBytes+len(c.activeID)+nonceSize)
	header = append(header, byte(len(c.activeID)))
	header = append(header, c.activeID...)
	nonce := make([]byte, nonceSize)
	if _, err := rand.Read(nonce); err != nil {
		return nil, fmt.Errorf("healthcrypto: nonce: %w", err)
	}
	header = append(header, nonce...)
	return c.aeads[c.activeID].Seal(header, nonce, plaintext, []byte(aad)), nil
}

// Open reverses Seal. Any failure returns ErrCannotDecrypt.
func (c *Cipher) Open(sealed []byte, aad string) ([]byte, error) {
	if len(sealed) < idLenBytes {
		return nil, ErrCannotDecrypt
	}
	idLen := int(sealed[0])
	rest := sealed[idLenBytes:]
	if idLen == 0 || len(rest) < idLen+nonceSize {
		return nil, ErrCannotDecrypt
	}
	aead, ok := c.aeads[string(rest[:idLen])]
	if !ok {
		return nil, ErrCannotDecrypt
	}
	nonce := rest[idLen : idLen+nonceSize]
	plain, err := aead.Open(nil, nonce, rest[idLen+nonceSize:], []byte(aad))
	if err != nil {
		return nil, ErrCannotDecrypt
	}
	return plain, nil
}
