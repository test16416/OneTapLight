package main

import (
	"fmt"
	"strings"
)

// buildYAML 按已验证规则生成 Clash/Mihomo 配置。
// front 为 normalizeFront 的输出，空字符串表示直连。
func buildYAML(cfg *WGConfig, front string, secret string, dns64 []string) string {
	if len(dns64) == 0 {
		dns64 = resolveDNS64("auto")
	}
	var b strings.Builder
	fmt.Fprintf(&b, "mixed-port: %d\n", mixedPort)
	b.WriteString("allow-lan: false\n")
	b.WriteString("mode: global\n")
	b.WriteString("ipv6: true\n")
	b.WriteString("log-level: warning\n")
	fmt.Fprintf(&b, "external-controller: 127.0.0.1:%d\n", ctrlPort)
	fmt.Fprintf(&b, "secret: %q\n", secret)
	b.WriteString("dns:\n")
	b.WriteString("  enable: true\n")
	b.WriteString("  ipv6: true\n")
	b.WriteString("  enhanced-mode: redir-host\n")
	b.WriteString("  nameserver:\n")
	for _, d := range dns64 {
		fmt.Fprintf(&b, "    - %s\n", d)
	}
	b.WriteString("proxies:\n")
	if front != "" {
		b.WriteString(front + "\n")
	}
	fmt.Fprintf(&b, "  - name: %s\n", exitName)
	b.WriteString("    type: wireguard\n")
	fmt.Fprintf(&b, "    server: %s\n", cfg.Host)
	fmt.Fprintf(&b, "    port: %d\n", cfg.Port)
	// Address 可能带两个 IPv6（UnioHost /64+/128），Mihomo 只收一个，
	// 重复写 ipv6: 键会让内核起不来；每类只取第一个
	seenV4, seenV6 := false, false
	for _, a := range cfg.Address {
		ip := strings.Split(a, "/")[0]
		if strings.Contains(ip, ":") {
			if !seenV6 {
				fmt.Fprintf(&b, "    ipv6: %s\n", ip)
				seenV6 = true
			}
		} else if !seenV4 {
			fmt.Fprintf(&b, "    ip: %s\n", ip)
			seenV4 = true
		}
	}
	fmt.Fprintf(&b, "    private-key: %s\n", cfg.PrivateKey)
	fmt.Fprintf(&b, "    public-key: %s\n", cfg.PublicKey)
	if cfg.PresharedKey != "" {
		fmt.Fprintf(&b, "    preshared-key: %s\n", cfg.PresharedKey)
	}
	b.WriteString("    allowed-ips: ['0.0.0.0/0', '::/0']\n")
	b.WriteString("    udp: true\n")
	b.WriteString("    mtu: 1280\n")
	b.WriteString("    persistent-keepalive: 25\n")
	b.WriteString("    remote-dns-resolve: true\n")
	b.WriteString("    dns:\n")
	for _, d := range dns64 {
		fmt.Fprintf(&b, "      - %s\n", d)
	}
	if front != "" {
		fmt.Fprintf(&b, "    dialer-proxy: %s\n", frontName)
	}
	b.WriteString("rules:\n")
	fmt.Fprintf(&b, "  - MATCH,%s\n", exitName)
	return b.String()
}
