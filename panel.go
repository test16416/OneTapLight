package main

import (
	_ "embed"
	"html"
	"strconv"
	"strings"
)

// 面板拆三份：assets/panel.html 结构、panel.css 样式、panel.js 逻辑，
// 平台卡片数据在 platforms.go。改哪块只打开哪块。

//go:embed assets/panel.html
var panelTemplate string

//go:embed assets/panel.css
var panelCSS string

//go:embed assets/panel.js
var panelJS string

func renderPlatforms() string {
	var b strings.Builder
	for _, p := range platforms {
		b.WriteString(`<div class="plat"><span class="rank">第` + strconv.Itoa(p.Rank) + `名</span><br><b>` + html.EscapeString(p.Name) + `</b><p>` +
			html.EscapeString(p.Desc) + `</p><p class="why">排序理由：` + html.EscapeString(p.Why) + `</p><a href="` + html.EscapeString(p.URL) +
			`" target="_blank">打开官网 →</a></div>` + "\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

var panelHTML = strings.NewReplacer(
	"__PANEL_CSS__", panelCSS,
	"__PANEL_JS__", panelJS,
	"__PLATFORMS__", renderPlatforms(),
).Replace(panelTemplate)
