package main

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// 点亮城市同意状态存程序数据目录文件，不用浏览器 localStorage：
// 面板是 127.0.0.1 随机端口，localStorage 按端口隔离，每次启动都是新源，
// 旧记录读不到/串话，默认勾选不可靠。文件不存在=默认开启，
// 只有用户主动取消才写 off 并记住。
// v2 文件名：v0.1.4 及以前的旧记录一律忽略，升级后首次打开恢复默认勾选，
// 只有在新版里主动取消才会写入 v2 记录。GET 只读不写，绝不误写 off。
var consentFile = func() string { return filepath.Join(appDir(), "lightcity-consent-v2.txt") }

func loadConsent() bool {
	data, err := os.ReadFile(consentFile())
	if err != nil {
		return true // 首次打开默认开启
	}
	return strings.TrimSpace(string(data)) != "off"
}

func saveConsent(on bool) {
	os.MkdirAll(appDir(), 0o755)
	v := "on"
	if !on {
		v = "off"
	}
	os.WriteFile(consentFile(), []byte(v), 0o644)
}

func apiConsent(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var req struct {
			On bool `json:"on"`
		}
		json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&req)
		saveConsent(req.On)
	}
	writeJSON(w, map[string]any{"ok": true, "on": loadConsent()})
}
