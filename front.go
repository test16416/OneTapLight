package main

import (
	"fmt"
	"strings"
)

// normalizeFront 把用户粘贴的一条前置节点 yaml 整段整理成 proxies 列表项：
// 只取第一条、改名为「前置节点」、补 udp: true。返回缩进好的文本块。
func normalizeFront(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", nil
	}
	lines := strings.Split(raw, "\n")
	// 找到第一条 "- " 开头的行
	start := -1
	for i, l := range lines {
		if strings.HasPrefix(strings.TrimSpace(l), "- ") {
			start = i
			break
		}
	}
	if start < 0 {
		return "", fmt.Errorf("前置节点格式不对：请粘贴一条 Clash 节点（以 - name: 开头的那种）")
	}
	// 取到第二条 "- " 之前
	end := len(lines)
	baseIndent := len(lines[start]) - len(strings.TrimLeft(lines[start], " "))
	for i := start + 1; i < len(lines); i++ {
		t := strings.TrimSpace(lines[i])
		indent := len(lines[i]) - len(strings.TrimLeft(lines[i], " "))
		if strings.HasPrefix(t, "- ") && indent <= baseIndent {
			end = i
			break
		}
	}
	block := lines[start:end]
	// 去掉公共缩进，统一成两空格起
	minIndent := 1 << 30
	for _, l := range block {
		if strings.TrimSpace(l) == "" {
			continue
		}
		ind := len(l) - len(strings.TrimLeft(l, " "))
		if ind < minIndent {
			minIndent = ind
		}
	}
	var out []string
	hasUDP := false
	renamed := false
	for _, l := range block {
		if strings.TrimSpace(l) == "" {
			continue
		}
		s := l[minIndent:]
		t := strings.TrimSpace(s)
		if strings.HasPrefix(t, "udp:") {
			hasUDP = true
		}
		if !renamed && (strings.Contains(t, "name:")) {
			// 保留 "- " 前缀（如果是第一行）
			prefix := ""
			if strings.HasPrefix(s, "- ") {
				prefix = "- "
			}
			s = prefix + "name: " + frontName
			renamed = true
		}
		out = append(out, "  "+s)
	}
	if !renamed {
		// 第一行不是 name，插入改名行
		out = append([]string{"  - name: " + frontName}, out...)
		// 原第一行去掉 "- " 前缀避免两条
		if len(out) > 1 {
			out[1] = "    " + strings.TrimPrefix(strings.TrimSpace(out[1]), "- ")
		}
	}
	if !hasUDP {
		out = append(out, "    udp: true")
	}
	return strings.Join(out, "\n"), nil
}
