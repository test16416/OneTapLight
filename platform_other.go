//go:build !windows

package main

import "os/exec"

func applyHidden(cmd *exec.Cmd)    {}
func sysProxyTakeover(addr string) {}
func sysProxyRestore()             {}
func sysProxyCleanupStale()        {}
func openBrowser(url string)       { exec.Command("xdg-open", url).Start() }
