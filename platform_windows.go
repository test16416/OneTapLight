//go:build windows

package main

import (
	"os/exec"
	"strings"
	"sync"
	"syscall"
)

func applyHidden(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
}

const sysProxyKey = `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings`

var (
	sysProxyMu      sync.Mutex
	sysProxySaved   bool
	sysProxyWasOn   bool
	sysProxyOldAddr string
)

func regQuery(name string) string {
	cmd := exec.Command("reg", "query", sysProxyKey, "/v", name)
	applyHidden(cmd)
	out, err := cmd.Output()
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 3 && fields[0] == name {
			return strings.Join(fields[2:], " ")
		}
	}
	return ""
}

func regSet(name, typ, val string) {
	cmd := exec.Command("reg", "add", sysProxyKey, "/v", name, "/t", typ, "/d", val, "/f")
	applyHidden(cmd)
	cmd.Run()
}

func sysProxyRefresh() {
	for _, opt := range []string{"39", "37"} {
		cmd := exec.Command("rundll32", "wininet.dll,InternetSetOptionW", "0", opt, "0", "0")
		applyHidden(cmd)
		cmd.Run()
	}
}

// sysProxyTakeover 接管系统代理，保存原值以便恢复。
func sysProxyTakeover(addr string) {
	sysProxyMu.Lock()
	defer sysProxyMu.Unlock()
	if !sysProxySaved {
		sysProxyWasOn = regQuery("ProxyEnable") == "0x1"
		sysProxyOldAddr = regQuery("ProxyServer")
		sysProxySaved = true
	}
	regSet("ProxyServer", "REG_SZ", addr)
	regSet("ProxyEnable", "REG_DWORD", "1")
	sysProxyRefresh()
}

// sysProxyRestore 恢复原系统代理设置。
func sysProxyRestore() {
	sysProxyMu.Lock()
	defer sysProxyMu.Unlock()
	if !sysProxySaved {
		return
	}
	if sysProxyWasOn && sysProxyOldAddr != "" {
		regSet("ProxyServer", "REG_SZ", sysProxyOldAddr)
		regSet("ProxyEnable", "REG_DWORD", "1")
	} else {
		regSet("ProxyEnable", "REG_DWORD", "0")
		regSet("ProxyServer", "REG_SZ", "")
	}
	sysProxySaved = false
	sysProxyRefresh()
}

// sysProxyCleanupStale 启动时清理上次异常退出残留的、指向本程序端口的代理。
func sysProxyCleanupStale() {
	sysProxyMu.Lock()
	defer sysProxyMu.Unlock()
	if sysProxySaved {
		return
	}
	if regQuery("ProxyServer") == "127.0.0.1:17891" && regQuery("ProxyEnable") == "0x1" {
		regSet("ProxyEnable", "REG_DWORD", "0")
		regSet("ProxyServer", "REG_SZ", "")
		sysProxyRefresh()
	}
}

func openBrowser(url string) {
	cmd := exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	applyHidden(cmd)
	cmd.Start()
}
