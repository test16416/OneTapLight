package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"
)

type state struct {
	mu        sync.Mutex
	connected bool
	mode      string // direct / chain
	platform  string
	message   string
	latencyMs int // -1 未知
	exitIP    string
	exitLoc   string
	kernel    *exec.Cmd
	secret    string
}

var st = &state{latencyMs: -1, message: "未连接"}

func (s *state) setMsg(m string) {
	s.mu.Lock()
	s.message = m
	s.mu.Unlock()
}

func main() {
	os.MkdirAll(appDir(), 0o755)
	sysProxyCleanupStale()
	b := make([]byte, 16)
	rand.Read(b)
	st.secret = hex.EncodeToString(b)

	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, renderPanel(loadConsent()))
	})
	mux.HandleFunc("/api/parse", apiParse)
	mux.HandleFunc("/api/connect", apiConnect)
	mux.HandleFunc("/api/disconnect", func(w http.ResponseWriter, r *http.Request) {
		disconnect()
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("/api/exit", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{"ok": true})
		go func() {
			time.Sleep(300 * time.Millisecond)
			disconnect()
			os.Exit(0)
		}()
	})
	mux.HandleFunc("/api/consent", apiConsent)
	mux.HandleFunc("/api/profiles", apiProfiles)
	mux.HandleFunc("/api/profiles/select", apiProfileSelect)
	mux.HandleFunc("/api/profiles/delete", apiProfileDelete)
	mux.HandleFunc("/api/profiles/rename", apiProfileRename)
	mux.HandleFunc("/api/profiles/clear", apiProfileClear)
	mux.HandleFunc("/api/geo", apiGeo)
	mux.HandleFunc("/api/openlog", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("dir") == "1" {
			openLogDir()
		} else {
			openLogFile()
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	// 启动时（未连接）先读城市/运营商并缓存，连接后不再读，避免读到出口城市
	go loadGeoOnce()
	mux.HandleFunc("/api/status", func(w http.ResponseWriter, r *http.Request) {
		st.mu.Lock()
		defer st.mu.Unlock()
		writeJSON(w, map[string]any{
			"connected": st.connected, "mode": st.mode, "platform": st.platform,
			"message": st.message, "latencyMs": st.latencyMs,
			"exitIP": st.exitIP, "exitLoc": st.exitLoc, "logPath": logPath(),
		})
	})

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return
	}
	addr := "http://" + ln.Addr().String() + "/"
	go func() {
		time.Sleep(400 * time.Millisecond)
		openBrowser(addr)
	}()
	http.Serve(ln, mux)
}

// renderPanel 把同意状态由程序端直接渲染进 HTML，不靠页面加载后异步同步：
// 异步 fetch 同步曾与浏览器表单状态恢复竞态，真机出现默认勾选被改掉。
// 首次（无记录）loadConsent()=true，渲染出来就是勾选；主动取消写 off 后渲染不勾选。
func renderPanel(consentOn bool) string {
	checked, display, state := "", "none", "off"
	if consentOn {
		checked, display, state = "checked", "block", "on"
	}
	s := strings.Replace(panelHTML, "__CONSENT_CHECKED__", checked, 1)
	s = strings.Replace(s, "__CONSENT_STATE__", state, 1)
	return strings.Replace(s, "__CONSENT_DISPLAY__", display, 1)
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(v)
}
