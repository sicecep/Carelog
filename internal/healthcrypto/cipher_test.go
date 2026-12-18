package healthcrypto_test

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/healthcrypto"
)

func rawKey(t *testing.T) string {
	t.Helper()
	b := make([]byte, 32)
	_, err := rand.Read(b)
	require.NoError(t, err)
	return base64.StdEncoding.EncodeToString(b)
}

func cipherFor(t *testing.T, raw string) *healthcrypto.Cipher {
	t.Helper()
	keys, err := healthcrypto.ParseKeys(raw)
	require.NoError(t, err)
	c, err := healthcrypto.New(keys)
	require.NoError(t, err)
	return c
}

func TestSealOpen_RoundTrip(t *testing.T) {
	c := cipherFor(t, "k1:"+rawKey(t))
	plain := []byte(`{"allergies":[{"name":"Penisilin"}]}`)

	a, err := c.Seal(plain, "health_cards:r1")
	require.NoError(t, err)
	b, err := c.Seal(plain, "health_cards:r1")
	require.NoError(t, err)
	require.NotEqual(t, a, b, "a random nonce makes every seal different")
	require.False(t, bytes.Contains(a, []byte("Penisilin")))

	got, err := c.Open(a, "health_cards:r1")
	require.NoError(t, err)
	require.Equal(t, plain, got)
}

func TestOpen_RejectsTampering(t *testing.T) {
	c := cipherFor(t, "k1:"+rawKey(t))
	sealed, err := c.Seal([]byte("secret"), "health_cards:r1")
	require.NoError(t, err)

	flipped := append([]byte(nil), sealed...)
	flipped[len(flipped)-1] ^= 1
	other := cipherFor(t, "k9:"+rawKey(t))

	cases := map[string]struct {
		c    *healthcrypto.Cipher
		data []byte
		aad  string
	}{
		"other row":   {c, sealed, "health_cards:r2"},
		"flipped bit": {c, flipped, "health_cards:r1"},
		"unknown key": {other, sealed, "health_cards:r1"},
		"empty":       {c, nil, "health_cards:r1"},
		"one byte":    {c, []byte{9}, "health_cards:r1"},
		"key id only": {c, sealed[:3], "health_cards:r1"},
		"no tag":      {c, sealed[:len(sealed)-17], "health_cards:r1"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := tc.c.Open(tc.data, tc.aad)
			require.ErrorIs(t, err, healthcrypto.ErrCannotDecrypt)
			require.Equal(t, healthcrypto.ErrCannotDecrypt.Error(), err.Error(), "no detail in the error")
		})
	}
}

func TestRotation_OldDataStillOpens(t *testing.T) {
	k1 := "k1:" + rawKey(t)
	old, err := cipherFor(t, k1).Seal([]byte("lama"), "a")
	require.NoError(t, err)

	rotated := cipherFor(t, "k2:"+rawKey(t)+","+k1)
	got, err := rotated.Open(old, "a")
	require.NoError(t, err)
	require.Equal(t, "lama", string(got))

	fresh, err := rotated.Seal([]byte("baru"), "a")
	require.NoError(t, err)
	require.Equal(t, byte(2), fresh[0])
	require.Equal(t, "k2", string(fresh[1:3]), "new data uses the first key")
}

func TestParseKeys_Rejects(t *testing.T) {
	good := rawKey(t)
	short := base64.StdEncoding.EncodeToString([]byte("too short"))
	cases := map[string]string{
		"empty":         "",
		"blank":         "  ",
		"no colon":      good,
		"bad base64":    "k1:%%%",
		"short key":     "k1:" + short,
		"duplicate id":  "k1:" + good + ",k1:" + rawKey(t),
		"empty id":      ":" + good,
		"long id":       strings.Repeat("k", 33) + ":" + good,
		"empty element": "k1:" + good + ",",
	}
	for name, raw := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := healthcrypto.ParseKeys(raw)
			require.Error(t, err)
			require.NotContains(t, err.Error(), good, "never echo key material")
			require.NotContains(t, err.Error(), short)
		})
	}
}

func TestParseKeys_TrimsSpaces(t *testing.T) {
	keys, err := healthcrypto.ParseKeys(fmt.Sprintf(" k2:%s , k1:%s ", rawKey(t), rawKey(t)))
	require.NoError(t, err)
	require.Len(t, keys, 2)
	require.Equal(t, "k2", keys[0].ID)
}
