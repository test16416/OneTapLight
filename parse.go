package main

import (
	"fmt"
	"net"
	"strconv"
	"strings"
)

// WGConfig 是从 .conf 解析出的 WireGuard 配置。
type WGConfig struct {
	PrivateKey   string
	Address      []string
	PublicKey    string
	PresharedKey string
	DNS          []string // 配置原 DNS（DNS64 开关关闭时用）
	Endpoint     string   // host:port 原样
	Host         string
	Port         int
	Platform     string // GetIP / Route64 / WireGuard
	Region       string // 地区（台北/新加坡…），提取不到为空
}

// stripPingLines 删除配置里的 ping 相关行（Route64 配置尾部带这类行，
// 直接喂给解析器/客户端会报错）。只删明确的 ping 指令行，不动其他内容。
func stripPingLines(conf string) string {
	var out []string
	for _, line := range strings.Split(conf, "\n") {
		t := strings.TrimSpace(line)
		low := strings.ToLower(t)
		// ping= / Ping= / ping6 / 裸 ping 指令
		if strings.HasPrefix(low, "ping=") || strings.HasPrefix(low, "ping =") ||
			low == "ping" || strings.HasPrefix(low, "ping ") ||
			strings.HasPrefix(low, "ping6") {
			continue
		}
		// 注释里的 ping 指令
		if (strings.HasPrefix(t, "#") || strings.HasPrefix(t, ";")) &&
			strings.Contains(low, "ping") {
			continue
		}
		// PostUp/PostDown/PreUp/PreDown 是 Linux wg-quick 命令（UnioHost 等），
		// Windows/Mihomo 用不了，整行删掉
		if strings.HasPrefix(low, "postup") || strings.HasPrefix(low, "postdown") ||
			strings.HasPrefix(low, "preup") || strings.HasPrefix(low, "predown") {
			continue
		}
		out = append(out, line)
	}
	return strings.Join(out, "\n")
}

// 地区码表：城市码优先于国家码（如 tw-tpe 取台北、r2-sin-sg 取新加坡）。
var cityCodes = map[string]string{
	"tpe": "台北", "sin": "新加坡", "tyo": "东京", "hkg": "香港",
	"fra": "法兰克福", "ams": "阿姆斯特丹", "lon": "伦敦", "hel": "赫尔辛基",
	"arn": "斯德哥尔摩", "osl": "奥斯陆", "par": "巴黎", "syd": "悉尼",
	"yyz": "多伦多", "zrh": "苏黎世", "lis": "里斯本", "mxp": "米兰",
	"jnb": "约翰内斯堡", "akl": "奥克兰", "los": "拉各斯",
}
var countryCodes = map[string]string{
	"tw": "台湾", "sg": "新加坡", "jp": "日本", "hk": "香港",
	"us": "美国", "de": "德国", "nl": "荷兰", "uk": "英国", "gb": "英国",
	"fi": "芬兰", "se": "瑞典", "no": "挪威", "fr": "法国",
	"au": "澳大利亚", "ca": "加拿大", "ch": "瑞士", "pt": "葡萄牙",
	"it": "意大利", "za": "南非", "nz": "新西兰", "ng": "尼日利亚",
}
var regionNames = map[string]string{
	"singapore": "新加坡", "tokyo": "东京", "taipei": "台北",
	"hong kong": "香港", "frankfurt": "法兰克福", "amsterdam": "阿姆斯特丹",
	"london": "伦敦", "helsinki": "赫尔辛基", "stockholm": "斯德哥尔摩",
	"oslo": "奥斯陆", "paris": "巴黎", "sydney": "悉尼",
	"新加坡": "新加坡", "东京": "东京", "台北": "台北", "台湾": "台湾",
	"香港": "香港", "日本": "日本", "德国": "德国", "荷兰": "荷兰",
	"英国": "英国", "芬兰": "芬兰", "瑞典": "瑞典", "挪威": "挪威",
	"法国": "法国", "美国": "美国",
}

// extractRegion 从端点域名和配置注释里提取地区，提取不到返回空。
// 只看域名与注释，不扫全文，避免密钥里的随机字母误判。
func extractRegion(host, raw string) string {
	var comments []string
	for _, line := range strings.Split(raw, "\n") {
		t := strings.TrimSpace(line)
		if strings.HasPrefix(t, "#") || strings.HasPrefix(t, ";") {
			comments = append(comments, t)
		}
	}
	texts := append([]string{host}, comments...)
	for _, table := range []map[string]string{cityCodes, countryCodes} {
		for _, text := range texts {
			tokens := strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
				return !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9')
			})
			for _, tok := range tokens {
				tok = strings.Trim(tok, "0123456789")
				if name, ok := table[tok]; ok {
					return name
				}
			}
		}
	}
	joined := strings.ToLower(strings.Join(texts, " "))
	for kw, name := range regionNames {
		if strings.Contains(joined, kw) {
			return name
		}
	}
	return ""
}

// detectPlatformRegion 识别平台与地区。Route64 的 Endpoint 常是纯 IP，
// 域名里没有 route64 字样，要靠配置注释/地址段特征识别：
// 注释含 route64、或隧道地址在 Route64 的 2a11:6c7::/32 段内。
func detectPlatformRegion(raw, host string, addresses []string) (string, string) {
	h := strings.ToLower(host)
	platform := "WireGuard"
	switch {
	case strings.Contains(h, "getip.online"):
		platform = "GetIP"
	case strings.Contains(h, "route64") || strings.Contains(strings.ToLower(raw), "route64"):
		platform = "Route64"
	case strings.Contains(strings.ToLower(raw), "uniohost"):
		platform = "UnioHost"
	default:
		for _, a := range addresses {
			la := strings.ToLower(strings.TrimSpace(a))
			if strings.HasPrefix(la, "2a11:6c7:") {
				platform = "Route64"
				break
			}
			if strings.HasPrefix(la, "2a0c:b641:") {
				platform = "UnioHost"
				break
			}
		}
	}
	return platform, extractRegion(host, raw)
}

// parseConf 解析 .conf 全文。缺字段返回中文错误，说明还缺什么。
func parseConf(raw string) (*WGConfig, error) {
	conf := stripPingLines(raw)
	cfg := &WGConfig{}
	section := ""
	for _, line := range strings.Split(conf, "\n") {
		t := strings.TrimSpace(line)
		if t == "" || strings.HasPrefix(t, "#") || strings.HasPrefix(t, ";") {
			continue
		}
		if strings.HasPrefix(t, "[") && strings.HasSuffix(t, "]") {
			section = strings.ToLower(strings.Trim(t, "[]"))
			continue
		}
		k, v, ok := strings.Cut(t, "=")
		if !ok {
			continue
		}
		k = strings.ToLower(strings.TrimSpace(k))
		v = strings.TrimSpace(v)
		switch section {
		case "interface":
			switch k {
			case "privatekey":
				cfg.PrivateKey = v
			case "dns":
				for _, a := range strings.Split(v, ",") {
					a = strings.TrimSpace(a)
					if a != "" {
						cfg.DNS = append(cfg.DNS, a)
					}
				}
			case "address":
				for _, a := range strings.Split(v, ",") {
					a = strings.TrimSpace(a)
					if a != "" {
						cfg.Address = append(cfg.Address, a)
					}
				}
			}
		case "peer":
			switch k {
			case "publickey":
				cfg.PublicKey = v
			case "presharedkey":
				cfg.PresharedKey = v
			case "endpoint":
				cfg.Endpoint = v
			}
		}
	}
	var missing []string
	if cfg.PrivateKey == "" {
		missing = append(missing, "PrivateKey")
	}
	if len(cfg.Address) == 0 {
		missing = append(missing, "Address")
	}
	if cfg.PublicKey == "" {
		missing = append(missing, "PublicKey")
	}
	if cfg.Endpoint == "" {
		missing = append(missing, "Endpoint")
	}
	if len(missing) > 0 {
		return nil, fmt.Errorf("配置不完整，还缺：%s（请粘贴 .conf 全文）", strings.Join(missing, "、"))
	}
	host, portStr, err := net.SplitHostPort(cfg.Endpoint)
	if err != nil {
		return nil, fmt.Errorf("Endpoint 格式不对（%s），应为 域名:端口", cfg.Endpoint)
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port <= 0 || port > 65535 {
		return nil, fmt.Errorf("Endpoint 端口不对：%s", portStr)
	}
	cfg.Host = host
	cfg.Port = port
	cfg.Platform, cfg.Region = detectPlatformRegion(raw, host, cfg.Address)
	return cfg, nil
}
