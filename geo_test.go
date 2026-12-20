package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestParseGeoData(t *testing.T) {
	cases := []struct {
		name, json, city, isp string
		ok                    bool
	}{
		{"ip.sb", `{"city":"Guangzhou","isp":"China Telecom","organization":"Chinanet"}`, "广州", "电信", true},
		{"ipwho.is", `{"city":"深圳市","connection":{"isp":"China Unicom","org":"CHINA169-BACKBONE"}}`, "深圳", "联通", true},
		{"ipapi.co", `{"city":"Shanghai","org":"AS9808 China Mobile"}`, "上海", "移动", true},
		{"中文运营商", `{"city":"广州","isp":"中国电信"}`, "广州", "电信", true},
		{"只有城市", `{"city":"北京"}`, "北京", "", true},
		{"地址冒充运营商", `{"city":"Beijing","organization":"No.31,Jin-rong Street"}`, "北京", "", true},
		{"地址+真运营商", `{"city":"Beijing","organization":"No.31,Jin-rong Street","org":"AS4134 CHINANET-BACKBONE"}`, "北京", "电信", true},
		{"空", `{}`, "", "", false},
		{"坏JSON", `not json`, "", "", false},
	}
	for _, c := range cases {
		info, ok := parseGeoData([]byte(c.json))
		if ok != c.ok || info.City != c.city || info.ISP != c.isp {
			t.Errorf("%s: got %+v ok=%v, want city=%q isp=%q ok=%v",
				c.name, info, ok, c.city, c.isp, c.ok)
		}
	}
}

// mock 接口：第一家挂、第二家好，应自动换备用；全挂返回失败不编。
func TestFetchGeoFallback(t *testing.T) {
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(500)
	}))
	defer bad.Close()
	good := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"city":"广州","isp":"电信"}`))
	}))
	defer good.Close()

	old := geoEndpoints
	defer func() { geoEndpoints = old }()

	geoEndpoints = []string{bad.URL, good.URL}
	info := fetchGeo()
	if !info.OK || info.City != "广州" || info.ISP != "电信" {
		t.Fatalf("备用接口应读到广州电信，got %+v", info)
	}

	geoEndpoints = []string{bad.URL}
	if info := fetchGeo(); info.OK {
		t.Fatalf("全失败应返回失败，got %+v", info)
	}
}

// 已连接且无缓存时不读（出口 IP 已变，不能用节点城市覆盖）；
// 未连接读到后缓存，连接后仍返回缓存值。
func TestLoadGeoOnceConnectedGuard(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"city":"广州","isp":"电信"}`))
	}))
	defer srv.Close()
	old := geoEndpoints
	geoEndpoints = []string{srv.URL}
	defer func() { geoEndpoints = old }()
	reset := func() { geoMu.Lock(); geoCache, geoLoaded = geoInfo{}, false; geoMu.Unlock() }
	defer reset()
	reset()

	st.mu.Lock()
	st.connected = true
	st.mu.Unlock()
	if info := loadGeoOnce(); info.OK {
		t.Fatalf("已连接无缓存不应读取，got %+v", info)
	}

	st.mu.Lock()
	st.connected = false
	st.mu.Unlock()
	if info := loadGeoOnce(); !info.OK || info.City != "广州" {
		t.Fatalf("未连接应读到广州，got %+v", info)
	}

	st.mu.Lock()
	st.connected = true
	st.mu.Unlock()
	defer func() { st.mu.Lock(); st.connected = false; st.mu.Unlock() }()
	if info := loadGeoOnce(); !info.OK || info.City != "广州" {
		t.Fatalf("连接后应返回缓存的广州，got %+v", info)
	}
}

// 投票：两家广州一家北京，取广州且可靠；运营商只有一家给，标不可靠。
func TestVoteGeo(t *testing.T) {
	info := voteGeo([]geoInfo{
		{City: "北京", OK: true},
		{City: "广州", ISP: "电信", OK: true},
		{City: "广州", OK: true},
	})
	if info.City != "广州" || !info.CitySure {
		t.Fatalf("多数城市应为广州且可靠，got %+v", info)
	}
	if info.ISP != "电信" || info.ISPSure {
		t.Fatalf("单源运营商应标不可靠，got %+v", info)
	}
	// 一对一平票：不可靠，提示核对
	info = voteGeo([]geoInfo{{City: "北京", ISP: "电信", OK: true}, {City: "广州", ISP: "电信", OK: true}})
	if info.CitySure || !info.ISPSure {
		t.Fatalf("平票城市不可靠、一致运营商可靠，got %+v", info)
	}
	if voteGeo(nil).OK {
		t.Fatal("无结果应失败")
	}
	note := geoNote(geoInfo{City: "北京", OK: true})
	if note == "" || !strings.Contains(note, "运营商没读到，请手填") {
		t.Fatalf("运营商空应明说手填，got %q", note)
	}
}
