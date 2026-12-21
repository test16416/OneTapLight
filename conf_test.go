package main

import (
	"strings"
	"testing"
)

const fakeGetIP = `[Interface]
PrivateKey = fakePrivateKeyAAAAAAAAAAAAAAAAAAAAAAAAAAA=
Address = 2001:db8:1:2::2/64
DNS = 1.1.1.1
MTU = 1280

[Peer]
PublicKey = fakePublicKeyBBBBBBBBBBBBBBBBBBBBBBBBBBBB=
AllowedIPs = 0.0.0.0/0, ::/0
Endpoint = tw-example.getip.online:38047
PersistentKeepalive = 25
`

const fakeRoute64 = `[Interface]
PrivateKey = fakePrivateKeyCCCCCCCCCCCCCCCCCCCCCCCCCCC=
Address = 10.0.0.2/32, fd00::2/128

[Peer]
PublicKey = fakePublicKeyDDDDDDDDDDDDDDDDDDDDDDDDDDDD=
PresharedKey = fakePresharedEEEEEEEEEEEEEEEEEEEEEEEEEE=
Endpoint = jp1.route64.org:51820
# ping 10.0.0.1 to keep alive
ping = 10.0.0.1
Ping=fd00::1
ping6 fd00::1
PostUp = ping -c 1 10.0.0.1
`

func TestParseGetIP(t *testing.T) {
	cfg, err := parseConf(fakeGetIP)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Platform != "GetIP" || cfg.Host != "tw-example.getip.online" || cfg.Port != 38047 {
		t.Fatalf("识别错误: %+v", cfg)
	}
}

func TestParseRoute64PingStripped(t *testing.T) {
	cfg, err := parseConf(fakeRoute64)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Platform != "Route64" || cfg.PresharedKey == "" {
		t.Fatalf("识别错误: %+v", cfg)
	}
	if strings.Contains(strings.ToLower(stripPingLines(fakeRoute64)), "ping") {
		t.Fatal("ping 行没删干净")
	}
}

func TestParseMissing(t *testing.T) {
	_, err := parseConf("[Interface]\nPrivateKey = x\n")
	if err == nil || !strings.Contains(err.Error(), "还缺") {
		t.Fatalf("应报缺字段: %v", err)
	}
}

func TestParseIPv6Endpoint(t *testing.T) {
	conf := strings.Replace(fakeGetIP, "tw-example.getip.online:38047", "[2001:db8::1]:51820", 1)
	cfg, err := parseConf(conf)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Host != "2001:db8::1" || cfg.Port != 51820 || cfg.Platform != "WireGuard" {
		t.Fatalf("IPv6 endpoint 解析错误: %+v", cfg)
	}
}

func TestBuildYAMLDirect(t *testing.T) {
	cfg, _ := parseConf(fakeGetIP)
	y := buildYAML(cfg, "", "s3cret", nil)
	for _, want := range []string{
		"mixed-port: 17891", "mode: global", "ipv6: true",
		"enhanced-mode: redir-host", dns64Primary, dns64Secondary,
		"type: wireguard", "mtu: 1280", "remote-dns-resolve: true",
		"external-controller: 127.0.0.1:19091", "MATCH,出口",
		"ipv6: 2001:db8:1:2::2",
	} {
		if !strings.Contains(y, want) {
			t.Fatalf("yaml 缺 %q\n%s", want, y)
		}
	}
	if strings.Contains(y, "dialer-proxy") {
		t.Fatal("直连版不该有 dialer-proxy")
	}
}

func TestBuildYAMLChain(t *testing.T) {
	cfg, _ := parseConf(fakeRoute64)
	front, err := normalizeFront("- name: \"香港hy2\"\n  type: hysteria2\n  server: 1.2.3.4\n  port: 443\n  password: \"x\"\n  sni: a.example.com\n  skip-cert-verify: true\n- name: 第二条应忽略\n  type: ss\n")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(front, "第二条") || !strings.Contains(front, "name: 前置节点") ||
		!strings.Contains(front, "udp: true") {
		t.Fatalf("前置整理错误:\n%s", front)
	}
	y := buildYAML(cfg, front, "s", resolveDNS64("trex"))
	for _, want := range []string{"dialer-proxy: 前置节点", "preshared-key:", "ip: 10.0.0.2"} {
		if !strings.Contains(y, want) {
			t.Fatalf("二跳 yaml 缺 %q\n%s", want, y)
		}
	}
}

func TestNormalizeFrontNested(t *testing.T) {
	front, err := normalizeFront("proxies:\n  - name: 节点A\n    type: ss\n    server: 5.6.7.8\n    port: 8388\n    cipher: aes-256-gcm\n    password: \"123456\"\n    udp: true\n")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(front, "udp: true") != 1 || !strings.Contains(front, "name: 前置节点") {
		t.Fatalf("嵌套前置整理错误:\n%s", front)
	}
}

func TestDNS64Options(t *testing.T) {
	if got := resolveDNS64(""); len(got) != 2 || got[0] != dns64Primary {
		t.Fatalf("空选择应为自动双 DNS64: %v", got)
	}
	if got := resolveDNS64("不存在的键"); len(got) != 2 {
		t.Fatalf("未知键应回退自动: %v", got)
	}
	for key, want := range map[string]string{
		"ztvi": "2602:fc59:b0:9e::64", "level66": "2001:67c:2960::64",
		"level66b": "2001:67c:2960::6464", "trex": "2001:67c:2b0::4",
		"nat64nl": "2a00:1098:2b::1", "nat64uk": "2a00:1098:2c::1",
		"nat64hel": "2a01:4f9:c010:3f02::1", "nat64ash": "2a01:4ff:f0:9876::1",
		"go6lab": "2001:67c:27e4::64",
	} {
		got := resolveDNS64(key)
		if len(got) != 1 || got[0] != want {
			t.Fatalf("%s 应为 [%s]，实际 %v", key, want, got)
		}
	}
	cfg, _ := parseConf(fakeGetIP)
	y := buildYAML(cfg, "", "s", resolveDNS64("level66b"))
	if !strings.Contains(y, "2001:67c:2960::6464") || strings.Contains(y, dns64Primary) {
		t.Fatalf("切换 DNS 后 yaml 应只含所选 DNS64\n%s", y)
	}
}

// DNS64 开关：开=所选 DNS64，关=配置原 DNS，原配置无 DNS 回退 1.1.1.1。
func TestDNSSwitch(t *testing.T) {
	cfg, err := parseConf("[Interface]\nPrivateKey = k\nAddress = fd00::2/64\nDNS = 2001:4860:4860::8888, 2001:4860:4860::8844\n[Peer]\nPublicKey = p\nEndpoint = tw.example.com:38047\n")
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.DNS) != 2 {
		t.Fatalf("应解析出原 DNS 两条: %v", cfg.DNS)
	}
	if got := resolveDNS("auto", true, cfg.DNS); len(got) != 2 || got[0] != dns64Primary {
		t.Fatalf("开关开应为自动双 DNS64: %v", got)
	}
	if got := resolveDNS("trex", true, cfg.DNS); len(got) != 1 || got[0] != "2001:67c:2b0::4" {
		t.Fatalf("开关开选芬兰应为单个 DNS64: %v", got)
	}
	if got := resolveDNS("auto", false, cfg.DNS); len(got) != 2 || got[0] != "2001:4860:4860::8888" {
		t.Fatalf("开关关应用配置原 DNS: %v", got)
	}
	if got := resolveDNS("auto", false, nil); len(got) != 1 || got[0] != "1.1.1.1" {
		t.Fatalf("开关关且无原 DNS 应回退 1.1.1.1: %v", got)
	}
	y := buildYAML(cfg, "", "s", resolveDNS("auto", false, cfg.DNS))
	if !strings.Contains(y, "2001:4860:4860::8888") || strings.Contains(y, dns64Primary) {
		t.Fatalf("开关关的 yaml 应只含原 DNS\n%s", y)
	}
}

// v0.1.15 Route64 真机形态：Endpoint 是纯 IP，靠注释/地址段识别平台与地区。
func TestParseRoute64IPEndpoint(t *testing.T) {
	conf := "# Route64 Singapore r2-sin-sg\n[Interface]\nPrivateKey = fakePrivateKeyCCCCCCCCCCCCCCCCCCCCCCCCCCC=\nAddress = 2a11:6c7:abcd::2/64\n\n[Peer]\nPublicKey = fakePublicKeyDDDDDDDDDDDDDDDDDDDDDDDDDDDD=\nEndpoint = 203.0.113.9:21760\n"
	cfg, err := parseConf(conf)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Platform != "Route64" || cfg.Region != "新加坡" {
		t.Fatalf("IP endpoint 应识别 Route64 新加坡: %+v", cfg)
	}
	// 无注释、仅地址段特征
	conf2 := "[Interface]\nPrivateKey = k\nAddress = 2a11:6c7:abcd::2/64\n[Peer]\nPublicKey = p\nEndpoint = 203.0.113.9:21760\n"
	cfg2, err := parseConf(conf2)
	if err != nil {
		t.Fatal(err)
	}
	if cfg2.Platform != "Route64" || cfg2.Region != "" {
		t.Fatalf("地址段应识别 Route64 且地区为空: %+v", cfg2)
	}
	// 域名 endpoint 带地区码
	conf3 := "[Interface]\nPrivateKey = k\nAddress = fd00::2/64\n[Peer]\nPublicKey = p\nEndpoint = r1-tyo-jp.route64.org:51820\n"
	cfg3, err := parseConf(conf3)
	if err != nil {
		t.Fatal(err)
	}
	if cfg3.Platform != "Route64" || cfg3.Region != "东京" {
		t.Fatalf("域名 endpoint 应识别 Route64 东京: %+v", cfg3)
	}
	// GetIP 城市码优先于国家码，稳定取台北
	cfg4, err := parseConf("[Interface]\nPrivateKey = k\nAddress = fd00::2/64\n[Peer]\nPublicKey = p\nEndpoint = tw-tpe-ap-1.getip.online:38047\n")
	if err != nil {
		t.Fatal(err)
	}
	if cfg4.Platform != "GetIP" || cfg4.Region != "台北" {
		t.Fatalf("GetIP 应识别台北: %+v", cfg4)
	}
}

func TestUnioHostConf(t *testing.T) {
	conf := "# Vos adresses UnioHost\n[Interface]\nPrivateKey = fakePrivateKey000000000000000000000000000000=\nAddress = 2a0c:b641:f7d:1a8::2/64, 2a0c:b641:f7c:9a00::1/128\nMTU = 1420\nPostUp = ip -6 route add unreachable 2a0c:b641:f7c:9a00::/56\nPostDown = ip -6 route del unreachable 2a0c:b641:f7c:9a00::/56\n[Peer]\nPublicKey = fakePublicKey00000000000000000000000000000000=\nEndpoint = 194.28.99.217:51170\nAllowedIPs = ::/0\nPersistentKeepalive = 25\n"
	cfg, err := parseConf(conf)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Platform != "UnioHost" || len(cfg.Address) != 2 {
		t.Fatalf("应识别 UnioHost 且保留两地址: %+v", cfg)
	}
	y := buildYAML(cfg, "", "s", nil)
	if n := strings.Count(y, "    ipv6:"); n != 1 {
		t.Fatalf("yaml 应只有一个 ipv6 键，实际 %d:\n%s", n, y)
	}
	if strings.Contains(y, "PostUp") {
		t.Fatalf("yaml 不应含 PostUp:\n%s", y)
	}
	// 无注释靠地址段识别
	cfg2, err := parseConf("[Interface]\nPrivateKey = k\nAddress = 2a0c:b641::2/64\n[Peer]\nPublicKey = p\nEndpoint = 1.2.3.4:51170\n")
	if err != nil {
		t.Fatal(err)
	}
	if cfg2.Platform != "UnioHost" {
		t.Fatalf("地址段应识别 UnioHost: %+v", cfg2)
	}
}
