package main

import (
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

// 点亮城市自动读取：面板打开时（未连接状态）程序端直连 IP 归属接口，
// 取城市和运营商自动填入，用户可改。连接后出口 IP 会变，所以只在
// 未连接时读一次并缓存，连接状态下绝不用出口 IP 覆盖。
// 三家接口都问、投票取多数（单接口会读错城市）；全失败返回失败，面板提示手填，不编。
var geoEndpoints = []string{
	"https://api.ip.sb/geoip", // 国内可达性好，字段 city / isp / organization
	"https://ipwho.is/",       // 备用，字段 city / connection.isp
	"https://ipapi.co/json/",  // 备用，字段 city / org
}

type geoInfo struct {
	City     string
	ISP      string
	OK       bool
	CitySure bool // 多接口一致才算可靠；单源/不一致提示用户核对
	ISPSure  bool
}

var (
	geoMu     sync.Mutex
	geoCache  geoInfo
	geoLoaded bool // 已尝试读取（含失败），避免反复请求
)

// geoHTTPClient 直连不走系统代理/环境代理：读的必须是本机国内出口，
// 不是其他代理软件的出口。测试时可替换。
var geoHTTPClient = &http.Client{
	Timeout:   5 * time.Second,
	Transport: &http.Transport{Proxy: nil},
}

var asPrefixRe = regexp.MustCompile(`(?i)^AS\d+\s+`)

// normalizeISP 把接口返回的英文运营商名归一成中文短名，认不出的保留原文。
func normalizeISP(s string) string {
	s = strings.TrimSpace(asPrefixRe.ReplaceAllString(strings.TrimSpace(s), ""))
	low := strings.ToLower(s)
	switch {
	case strings.Contains(s, "电信") || strings.Contains(low, "chinanet") ||
		strings.Contains(low, "china telecom"):
		return "电信"
	case strings.Contains(s, "联通") || strings.Contains(low, "china169") ||
		strings.Contains(low, "china unicom") || strings.Contains(low, "unicom"):
		return "联通"
	case strings.Contains(s, "移动") || strings.Contains(low, "cmnet") ||
		strings.Contains(low, "china mobile"):
		return "移动"
	case strings.Contains(s, "教育网") || strings.Contains(low, "cernet"):
		return "教育网"
	case strings.Contains(s, "广电") || strings.Contains(low, "broadcasting"):
		return "广电"
	}
	if len([]rune(s)) > 30 {
		s = string([]rune(s)[:30])
	}
	return s
}

// 英文城市名转中文（常见城市），认不出的保留原文。
var cityCN = map[string]string{
	"beijing": "北京", "shanghai": "上海", "guangzhou": "广州", "shenzhen": "深圳",
	"tianjin": "天津", "chongqing": "重庆", "chengdu": "成都", "hangzhou": "杭州",
	"wuhan": "武汉", "xi'an": "西安", "xian": "西安", "nanjing": "南京", "zhengzhou": "郑州",
	"changsha": "长沙", "dongguan": "东莞", "qingdao": "青岛", "shenyang": "沈阳",
	"ningbo": "宁波", "kunming": "昆明", "dalian": "大连", "xiamen": "厦门",
	"hefei": "合肥", "foshan": "佛山", "fuzhou": "福州", "harbin": "哈尔滨",
	"jinan": "济南", "wenzhou": "温州", "changchun": "长春", "shijiazhuang": "石家庄",
	"nanchang": "南昌", "guiyang": "贵阳", "nanning": "南宁", "taiyuan": "太原",
	"suzhou": "苏州", "wuxi": "无锡", "zhuhai": "珠海", "zhongshan": "中山",
	"huizhou": "惠州", "jiangmen": "江门", "shantou": "汕头", "haikou": "海口",
	"lanzhou": "兰州", "urumqi": "乌鲁木齐", "hohhot": "呼和浩特", "yinchuan": "银川",
	"xining": "西宁", "lhasa": "拉萨", "taipei": "台北", "hong kong": "香港", "macau": "澳门",
	"changzhou": "常州", "nantong": "南通", "xuzhou": "徐州", "yangzhou": "扬州",
	"shaoxing": "绍兴", "jiaxing": "嘉兴", "jinhua": "金华", "quanzhou": "泉州",
	"yantai": "烟台", "weifang": "潍坊", "luoyang": "洛阳", "baoding": "保定",
	"tangshan": "唐山", "handan": "邯郸", "mianyang": "绵阳", "leshan": "乐山",
	"guilin": "桂林", "liuzhou": "柳州", "sanya": "三亚", "zhanjiang": "湛江",
}

func cleanCity(s string) string {
	s = strings.TrimSpace(s)
	s = strings.TrimSuffix(s, "市")
	if cn, ok := cityCN[strings.ToLower(s)]; ok {
		return cn
	}
	return s
}

// looksLikeAddress 判断字段是不是注册地址而非运营商名。
// ip.sb 对部分国内 IP 的 organization 返回街道地址（如 "No.31,Jin-rong Street"），
// 这种不能当运营商，要跳过换下一个字段/接口。
var addressRe = regexp.MustCompile(`(?i)(street|road|avenue|boulevard|district|no\.?\s*\d|\d+\s*,|jin-rong)`)

func looksLikeAddress(s string) bool {
	return addressRe.MatchString(s)
}

// parseGeoData 从接口 JSON 里取城市/运营商，兼容三家字段名。
func parseGeoData(data []byte) (geoInfo, bool) {
	var v struct {
		City         string `json:"city"`
		ISP          string `json:"isp"`
		Organization string `json:"organization"`
		Org          string `json:"org"`
		ASNOrg       string `json:"asn_organization"`
		Connection   struct {
			ISP string `json:"isp"`
			Org string `json:"org"`
		} `json:"connection"`
	}
	if json.Unmarshal(data, &v) != nil {
		return geoInfo{}, false
	}
	isp := ""
	for _, cand := range []string{v.ISP, v.Connection.ISP, v.Org, v.Connection.Org, v.ASNOrg, v.Organization} {
		cand = strings.TrimSpace(cand)
		if cand == "" || looksLikeAddress(cand) {
			continue
		}
		isp = cand
		break
	}
	city := cleanCity(v.City)
	isp = normalizeISP(isp)
	if city == "" && isp == "" {
		return geoInfo{}, false
	}
	return geoInfo{City: city, ISP: isp, OK: true}, true
}

// voteGeo 多接口投票：城市/运营商分别取多数，优先完整结果。
// 真机教训：单接口把广州读成北京、运营商空，所以三家都问、多数胜，
// 不一致/单源就标不可靠，面板提示核对，不装准。
func voteGeo(results []geoInfo) geoInfo {
	if len(results) == 0 {
		return geoInfo{}
	}
	pick := func(get func(geoInfo) string) (string, bool) {
		count := map[string]int{}
		complete := map[string]bool{}
		var order []string
		for _, r := range results {
			v := get(r)
			if v == "" {
				continue
			}
			if count[v] == 0 {
				order = append(order, v)
			}
			count[v]++
			if r.City != "" && r.ISP != "" {
				complete[v] = true
			}
		}
		best, bestN, tie := "", 0, false
		for _, v := range order {
			n := count[v]
			if complete[v] {
				n = n*10 + 1 // 同票时完整结果优先
			}
			if n > bestN {
				best, bestN, tie = v, n, false
			} else if n == bestN {
				tie = true
			}
		}
		return best, count[best] >= 2 && !tie
	}
	city, citySure := pick(func(r geoInfo) string { return r.City })
	isp, ispSure := pick(func(r geoInfo) string { return r.ISP })
	if city == "" && isp == "" {
		return geoInfo{}
	}
	return geoInfo{City: city, ISP: isp, OK: true, CitySure: citySure, ISPSure: ispSure}
}

func fetchGeo() geoInfo {
	var results []geoInfo
	for _, u := range geoEndpoints {
		resp, err := geoHTTPClient.Get(u)
		if err != nil {
			continue
		}
		data, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		resp.Body.Close()
		if resp.StatusCode != 200 {
			continue
		}
		if info, ok := parseGeoData(data); ok {
			results = append(results, info)
		}
	}
	return voteGeo(results)
}

// geoNote 面板提示：分别标注城市/运营商可靠性，读不到明说手填，不留空占位。
func geoNote(info geoInfo) string {
	city := info.City
	if city == "" {
		city = "城市没读到，请手填"
	} else if !info.CitySure {
		city += "（几家说法不一致，请核对）"
	}
	isp := info.ISP
	if isp == "" {
		isp = "运营商没读到，请手填"
	} else if !info.ISPSure {
		isp += "（请核对）"
	}
	return "已自动读取：" + city + " · " + isp + "，不对可直接改。"
}

// loadGeoOnce 未连接时读取并缓存（含失败结果）。已连接且没缓存时
// 不读（出口已变，读到的是节点城市），返回失败让面板提示手填。
func loadGeoOnce() geoInfo {
	geoMu.Lock()
	defer geoMu.Unlock()
	if geoLoaded {
		return geoCache
	}
	st.mu.Lock()
	connected := st.connected
	st.mu.Unlock()
	if connected {
		return geoInfo{}
	}
	geoCache = fetchGeo()
	geoLoaded = true
	return geoCache
}

func apiGeo(w http.ResponseWriter, r *http.Request) {
	info := loadGeoOnce()
	if !info.OK {
		writeJSON(w, map[string]any{"ok": false,
			"error": "自动读取失败，可手填"})
		return
	}
	writeJSON(w, map[string]any{"ok": true, "city": info.City, "isp": info.ISP,
		"citySure": info.CitySure, "ispSure": info.ISPSure, "note": geoNote(info)})
}
