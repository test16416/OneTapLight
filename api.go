package main

import (
	"encoding/json"
	"io"
	"net/http"
)

type connectReq struct {
	Conf      string `json:"conf"`
	Front     string `json:"front"`
	Mode      string `json:"mode"`      // direct / chain
	DNS       string `json:"dns"`       // DNS64 选择键，空=自动双 DNS64
	DNSOn     *bool  `json:"dnsOn"`     // DNS64 开关，默认关：true=开，nil/false=用配置原 DNS
	Reconnect bool   `json:"reconnect"` // 已连接时切换设置触发的自动重连
}

func apiParse(w http.ResponseWriter, r *http.Request) {
	var req connectReq
	json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req)
	cfg, err := parseConf(req.Conf)
	if err != nil {
		writeJSON(w, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, map[string]any{"ok": true, "platform": cfg.Platform,
		"endpoint": cfg.Endpoint})
}

func apiConnect(w http.ResponseWriter, r *http.Request) {
	var req connectReq
	json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req)
	cfg, err := parseConf(req.Conf)
	if err != nil {
		writeJSON(w, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	front := ""
	if req.Mode == "chain" {
		front, err = normalizeFront(req.Front)
		if err != nil {
			writeJSON(w, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		if front == "" {
			writeJSON(w, map[string]any{"ok": false,
				"error": "二跳模式要先粘贴一条支持 UDP 的前置节点"})
			return
		}
	}
	writeJSON(w, map[string]any{"ok": true})
	go connect(cfg, front, req.Mode, resolveDNS(req.DNS, req.DNSOn != nil && *req.DNSOn, cfg.DNS), req.Reconnect)
}
