package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// connectMu 串行化连接/重连：快速连续切换设置时后一次等前一次收尾，
// 不会出现两个内核抢端口。断开/退出不走这把锁，任何状态可用。
var connectMu sync.Mutex

func connect(cfg *WGConfig, front, mode string, dns64 []string, reconnect bool) {
	connectMu.Lock()
	defer connectMu.Unlock()
	fail := func(msg string) {
		if reconnect {
			st.setMsg("重连失败：" + msg + "（配置还在，点「一键连接」重试）")
		} else {
			st.setMsg(msg)
		}
	}
	disconnect()
	killStaleKernel()
	allocPorts()
	if reconnect {
		st.setMsg("正在重连…")
	}
	st.mu.Lock()
	st.platform = cfg.Platform
	st.mode = mode
	st.latencyMs = -1
	st.exitIP, st.exitLoc = "", ""
	st.mu.Unlock()

	if err := ensureKernel(st.setMsg); err != nil {
		fail(err.Error())
		return
	}
	if !reconnect {
		st.setMsg("正在连接…")
	}
	yamlText := buildYAML(cfg, front, st.secret, dns64)
	cfgPath := filepath.Join(appDir(), "config.yaml")
	if err := os.WriteFile(cfgPath, []byte(yamlText), 0o600); err != nil {
		fail("写配置失败：" + err.Error())
		return
	}
	cmd, err := startKernel(cfgPath)
	if err != nil {
		fail(err.Error())
		return
	}
	st.mu.Lock()
	st.kernel = cmd
	st.mu.Unlock()

	// 等控制接口起来
	if !waitCtrl(15 * time.Second) {
		fail("内核没起来，点下方「打开日志」看原因")
		disconnect()
		return
	}
	// global 模式选中出口
	ctrlReq("PUT", "/proxies/GLOBAL", map[string]any{"name": exitName})
	sysProxyTakeover(fmt.Sprintf("127.0.0.1:%d", mixedPort))
	st.mu.Lock()
	st.connected = true
	st.mu.Unlock()
	st.setMsg("已连接，正在测延迟和出口…")
	refreshStatus()
}

func disconnect() {
	st.mu.Lock()
	cmd := st.kernel
	st.kernel = nil
	was := st.connected
	st.connected = false
	st.latencyMs = -1
	st.exitIP, st.exitLoc = "", ""
	st.mu.Unlock()
	if cmd != nil && cmd.Process != nil {
		cmd.Process.Kill()
		// 等进程真退出再返回，防端口还没释放下一次就抢
		done := make(chan struct{})
		go func() { cmd.Wait(); close(done) }()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
		}
	}
	sysProxyRestore()
	if was {
		st.setMsg("已断开")
	}
	// 配置含私钥，断开即删
	os.Remove(filepath.Join(appDir(), "config.yaml"))
}

func ctrlReq(method, path string, body any) (int, []byte, error) {
	var rdr io.Reader
	if body != nil {
		data, _ := json.Marshal(body)
		rdr = bytes.NewReader(data)
	}
	req, err := http.NewRequest(method,
		fmt.Sprintf("http://127.0.0.1:%d%s", ctrlPort, path), rdr)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Authorization", "Bearer "+st.secret)
	req.Header.Set("Content-Type", "application/json")
	c := &http.Client{Timeout: 8 * time.Second}
	resp, err := c.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	return resp.StatusCode, data, nil
}

func waitCtrl(timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if code, _, err := ctrlReq("GET", "/version", nil); err == nil && code == 200 {
			return true
		}
		time.Sleep(300 * time.Millisecond)
	}
	return false
}

// refreshStatus 测延迟 + 查出口，失败显示未知，不编数字。
func refreshStatus() {
	// 延迟
	path := "/proxies/" + url.PathEscape(exitName) +
		"/delay?timeout=6000&url=" + url.QueryEscape("https://www.gstatic.com/generate_204")
	if code, data, err := ctrlReq("GET", path, nil); err == nil && code == 200 {
		var v struct {
			Delay int `json:"delay"`
		}
		if json.Unmarshal(data, &v) == nil && v.Delay > 0 {
			st.mu.Lock()
			st.latencyMs = v.Delay
			st.mu.Unlock()
		}
	}
	// 出口 IP（经本地代理）
	proxyURL, _ := url.Parse(fmt.Sprintf("http://127.0.0.1:%d", mixedPort))
	c := &http.Client{
		Timeout:   10 * time.Second,
		Transport: &http.Transport{Proxy: http.ProxyURL(proxyURL)},
	}
	for _, u := range []string{"https://ipapi.co/json/", "https://api.ip.sb/geoip"} {
		resp, err := c.Get(u)
		if err != nil {
			continue
		}
		data, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		resp.Body.Close()
		var v struct {
			IP          string `json:"ip"`
			CountryName string `json:"country_name"`
			Country     string `json:"country"`
			City        string `json:"city"`
		}
		if json.Unmarshal(data, &v) == nil && v.IP != "" {
			loc := v.CountryName
			if loc == "" {
				loc = v.Country
			}
			if v.City != "" {
				loc += " · " + v.City
			}
			st.mu.Lock()
			st.exitIP = v.IP
			st.exitLoc = loc
			st.mu.Unlock()
			break
		}
	}
	st.mu.Lock()
	connected := st.connected
	st.mu.Unlock()
	if connected {
		st.setMsg("已连接")
	}
}
