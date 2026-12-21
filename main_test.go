package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 点亮城市同意状态：首次（无文件）默认开启，主动取消才记住关闭，
// 重新开启清除关闭记录。状态存程序文件，不依赖浏览器 localStorage
// （面板随机端口下 localStorage 按端口隔离，不可靠）。
func TestConsentDefaultOnAndRememberOff(t *testing.T) {
	dir := t.TempDir()
	old := consentFile
	consentFile = func() string { return filepath.Join(dir, "lightcity-consent.txt") }
	defer func() { consentFile = old }()

	if !loadConsent() {
		t.Fatal("首次打开（无记录）应默认开启")
	}
	saveConsent(false)
	if loadConsent() {
		t.Fatal("主动取消后应记住关闭")
	}
	saveConsent(true)
	if !loadConsent() {
		t.Fatal("重新开启后应为开启")
	}
	os.Remove(consentFile())
	if !loadConsent() {
		t.Fatal("记录被删后应回到默认开启")
	}
}

// v0.1.5 证据：面板同意状态由程序端渲染，首次必勾选、取消记住关闭、重开恢复；
// GET /api/consent 只读不写文件，加载面板绝不误写 off。
func TestConsentRenderThreeScenes(t *testing.T) {
	dir := t.TempDir()
	old := consentFile
	consentFile = func() string { return filepath.Join(dir, "lightcity-consent-v2.txt") }
	defer func() { consentFile = old }()

	// 场景1 全新环境首次打开：默认勾选，且渲染/GET 不产生记录文件
	html := renderPanel(loadConsent())
	if !contains(html, `id="lightCity" checked`) {
		t.Fatal("首次打开应渲染为勾选")
	}
	if _, err := os.Stat(consentFile()); !os.IsNotExist(err) {
		t.Fatal("首次渲染不应写入同意记录")
	}
	// 场景2 主动取消：记住关闭，渲染不勾选
	saveConsent(false)
	html = renderPanel(loadConsent())
	if contains(html, `id="lightCity" checked`) {
		t.Fatal("主动取消后应渲染为不勾选")
	}
	// 场景3 重新勾选：恢复勾选
	saveConsent(true)
	if html = renderPanel(loadConsent()); !contains(html, `id="lightCity" checked`) {
		t.Fatal("重新开启后应渲染为勾选")
	}
}

func contains(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}

// v0.1.11：同意状态同时渲染 data-consent，页面按它强制对齐勾选框，
// 防浏览器表单恢复把默认勾选改掉（v0.1.9 真机截图未勾选）。
func TestRenderConsentState(t *testing.T) {
	if html := renderPanel(true); !contains(html, `data-consent="on"`) || !contains(html, `id="lightCity" checked`) {
		t.Fatal("默认开启应渲染 checked + data-consent=on")
	}
	if html := renderPanel(false); !contains(html, `data-consent="off"`) || contains(html, `id="lightCity" checked`) {
		t.Fatal("主动关闭应渲染不勾选 + data-consent=off")
	}
	if html := renderPanel(true); !contains(html, "正在重连") || !contains(html, "会自动重连") {
		t.Fatal("面板应带自动重连逻辑与小字说明")
	}
}

func TestAllocPortsRandomFree(t *testing.T) {
	allocPorts()
	if mixedPort <= 0 || ctrlPort <= 0 || mixedPort == ctrlPort {
		t.Fatalf("端口分配异常 mixed=%d ctrl=%d", mixedPort, ctrlPort)
	}
	mixedPort, ctrlPort = 17891, 19091
}

func TestPanelLogButtons(t *testing.T) {
	html := renderPanel(false)
	for _, want := range []string{"复制日志路径", "打开日志", "打开所在文件夹", `id="logPath"`, "v0.1.20"} {
		if !strings.Contains(html, want) {
			t.Fatalf("面板缺 %s", want)
		}
	}
}
