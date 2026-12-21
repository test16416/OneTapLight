package main

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const mihomoVersion = "v1.19.35"

// appDir 是程序数据目录：Windows 用 %APPDATA%\OneClickProto，其他系统用缓存目录。
func appDir() string {
	if runtime.GOOS == "windows" {
		if d := os.Getenv("APPDATA"); d != "" {
			return filepath.Join(d, "OneClickProto")
		}
	}
	if d, err := os.UserCacheDir(); err == nil {
		return filepath.Join(d, "OneClickProto")
	}
	return filepath.Join(os.TempDir(), "OneClickProto")
}

func kernelPath() string {
	name := "mihomo"
	if runtime.GOOS == "windows" {
		name = "mihomo.exe"
	}
	// 程序同目录有手动放的内核优先
	if exe, err := os.Executable(); err == nil {
		p := filepath.Join(filepath.Dir(exe), name)
		if st, err := os.Stat(p); err == nil && st.Size() > 1<<20 {
			return p
		}
	}
	return filepath.Join(appDir(), name)
}

// ensureKernel 确保内核存在；不存在则从 MetaCubeX/mihomo GitHub Releases 下载。
func ensureKernel(progress func(string)) error {
	kp := kernelPath()
	if st, err := os.Stat(kp); err == nil && st.Size() > 1<<20 {
		return nil
	}
	if runtime.GOOS != "windows" || runtime.GOARCH != "amd64" {
		return fmt.Errorf("当前系统请手动把 mihomo 内核放到：%s", kp)
	}
	asset := "mihomo-windows-amd64-compatible-" + mihomoVersion + ".zip"
	u := "https://github.com/MetaCubeX/mihomo/releases/download/" + mihomoVersion + "/" + asset
	progress("首次运行，正在下载连接内核（约 15MB）…")
	c := &http.Client{Timeout: 180 * time.Second}
	resp, err := c.Get(u)
	if err != nil {
		return fmt.Errorf("内核下载失败：%v。手动办法：到 github.com/MetaCubeX/mihomo/releases 下载 %s，解压出 exe 改名 mihomo.exe 放到 %s", err, asset, kp)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("内核下载失败（HTTP %d）。手动办法：到 github.com/MetaCubeX/mihomo/releases 下载 %s，解压出 exe 改名 mihomo.exe 放到 %s", resp.StatusCode, asset, kp)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 64<<20))
	if err != nil {
		return fmt.Errorf("内核下载中断：%v", err)
	}
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return fmt.Errorf("内核包解压失败：%v", err)
	}
	for _, f := range zr.File {
		if !strings.HasSuffix(strings.ToLower(f.Name), ".exe") {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		defer rc.Close()
		if err := os.MkdirAll(filepath.Dir(kp), 0o755); err != nil {
			return err
		}
		tmp := kp + ".tmp"
		out, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
		if err != nil {
			return err
		}
		if _, err := io.Copy(out, io.LimitReader(rc, 64<<20)); err != nil {
			out.Close()
			return err
		}
		out.Close()
		os.Remove(kp)
		if err := os.Rename(tmp, kp); err != nil {
			return fmt.Errorf("内核就位失败：%v（可能被杀毒软件拦截）", err)
		}
		progress("内核下载完成")
		return nil
	}
	return fmt.Errorf("内核包里没找到 exe")
}

// startKernel 启动 mihomo 子进程，返回 cmd。日志写到 appDir/kernel.log（不含私钥，配置不入日志）。
func startKernel(cfgPath string) (*exec.Cmd, error) {
	logFile, err := os.OpenFile(logPath(),
		os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return nil, err
	}
	cmd := exec.Command(kernelPath(), "-d", appDir(), "-f", cfgPath)
	applyHidden(cmd)
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	if err := cmd.Start(); err != nil {
		logFile.Close()
		return nil, fmt.Errorf("内核启动失败：%v（常见原因：杀毒软件拦截了 %s）", err, kernelPath())
	}
	go func() {
		cmd.Wait()
		logFile.Close()
	}()
	return cmd, nil
}

// logPath 内核日志路径，面板可复制/打开。
func logPath() string { return filepath.Join(appDir(), "kernel.log") }

// freePort 向系统要一个空闲端口。
func freePort() int {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0
	}
	defer ln.Close()
	return ln.Addr().(*net.TCPAddr).Port
}

// allocPorts 每次连接前分配随机空闲端口，两个端口不重复。
func allocPorts() {
	if p := freePort(); p > 0 {
		mixedPort = p
	}
	for i := 0; i < 10; i++ {
		if p := freePort(); p > 0 && p != mixedPort {
			ctrlPort = p
			return
		}
	}
}
