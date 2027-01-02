package httpapi

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/2892862085/SwiftTally-app/backend/internal/service"
)

func TestAgentInstallDownloads(t *testing.T) {
	db := registrationDB(t)
	t.Setenv("ST_PUBLIC_URL", "https://example.com")
	t.Setenv("ST_SETTINGS_KEY", strings.Repeat("x", 48))
	s := NewServer(service.NewLedger(db), service.NewAuth(db), db, false)
	h := s.Handler(true)
	owner := newPlannerClient(t, h, "agent-install")
	const path = "/api/v1/me/agents"

	for _, reason := range []string{"expired", "revoked"} {
		t.Run(reason, func(t *testing.T) {
			body := fmt.Sprintf(`{"name":%q,"book":%q,"tools":["books_list"],"hours":1}`, reason, owner.session.DefaultBookID)
			start := time.Now()
			w := owner.request("POST", path, body, -1, "")
			var file struct {
				ID, URL, Token, SHA256 string
				Expires                time.Time
			}
			if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &file) != nil ||
				file.ID == "" || !strings.HasPrefix(file.URL, "https://example.com/api/v1/install/") {
				t.Fatal("invalid install response", w.Code)
			}
			if !strings.Contains(w.Header().Get("Cache-Control"), "no-store") || !strings.HasPrefix(file.Token, "st_") {
				t.Error("creation must return the connection key without caching it")
			}
			if file.Expires.Before(start.Add(5*time.Minute)) || file.Expires.After(time.Now().Add(5*time.Minute)) {
				t.Fatal("install deadline is not five minutes from creation")
			}
			list := owner.request("GET", path, "", -1, "")
			raw := list.Body.String()
			if list.Code != 200 || !strings.Contains(raw, file.ID) || strings.Contains(raw, file.URL) ||
				strings.Contains(raw, `"token"`) || (file.Token != "" && strings.Contains(raw, file.Token)) {
				t.Fatal("connection list should identify the connection without its credentials")
			}

			// The installer does not have the owner's session cookie.
			download := func(want int) {
				t.Helper()
				out := httptest.NewRecorder()
				h.ServeHTTP(out, httptest.NewRequest("GET", file.URL, nil))
				if out.Code != want || !strings.Contains(out.Header().Get("Cache-Control"), "no-store") {
					t.Fatalf("install download: got %d, want %d with no-store", out.Code, want)
				}
				if want == 200 && (fmt.Sprintf("%x", sha256.Sum256(out.Body.Bytes())) != file.SHA256 ||
					!strings.Contains(out.Body.String(), file.Token)) {
					t.Fatal("download does not match the issued key and digest")
				}
			}
			download(200)
			download(200)
			var deadline time.Time
			err := db.QueryRow("SELECT expires_at FROM agent_documents WHERE connection_id=$1", file.ID).Scan(&deadline)
			if err != nil || deadline.Sub(file.Expires).Abs() > time.Microsecond {
				t.Fatal("downloading must not change the deadline", err)
			}
			if reason == "expired" {
				if _, err := db.Exec("UPDATE agent_documents SET expires_at=now() WHERE connection_id=$1", file.ID); err != nil {
					t.Fatal(err)
				}
				r := httptest.NewRequest("POST", "/mcp", nil)
				r.Header.Set("Authorization", "Bearer "+file.Token)
				if _, err := s.authorizeMCP(r); err != nil {
					t.Fatal("expiring the file should not expire the connection")
				}
			} else if revoke := owner.request("DELETE", path+"/"+file.ID, "", -1, ""); revoke.Code != 200 {
				t.Fatal("revoke failed", revoke.Code)
			}
			download(404)
		})
	}
}
