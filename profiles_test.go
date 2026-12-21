package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const fakeConfA = "[Interface]\nPrivateKey = fakePrivateKeyAAAAAAAAAAAAAAAAAAAAAAAAAAA=\nAddress = fd00::2/64\n\n[Peer]\nPublicKey = fakePublicKeyBBBBBBBBBBBBBBBBBBBBBBBBBBBB=\nEndpoint = tw-tpe-ap-1.getip.online:38047\n"
const fakeConfB = "[Interface]\nPrivateKey = fakePrivateKeyCCCCCCCCCCCCCCCCCCCCCCCCCCC=\nAddress = fd00::3/64\n\n[Peer]\nPublicKey = fakePublicKeyDDDDDDDDDDDDDDDDDDDDDDDDDDDD=\nEndpoint = jp1.route64.org:51820\n"

// v0.1.12 多配置：增删切换、重启持久化、加密落盘、列表不露私钥。
func TestProfilesCRUDAndPersistence(t *testing.T) {
	dir := t.TempDir()
	old := profilesDir
	profilesDir = func() string { return dir }
	defer func() { profilesDir = old }()

	s, pa, err := addProfile(fakeConfA)
	if err != nil {
		t.Fatal(err)
	}
	if len(s.Profiles) != 1 || s.SelectedID != pa.ID {
		t.Fatalf("加入后应选中新配置: %+v", s)
	}
	if !strings.Contains(pa.Name, "GetIP") {
		t.Fatalf("应按平台命名: %s", pa.Name)
	}
	// 重复粘贴同一份不重复加
	s, _, _ = addProfile(fakeConfA)
	if len(s.Profiles) != 1 {
		t.Fatal("同一配置重复加入应去重")
	}
	s, pb, err := addProfile(fakeConfB)
	if err != nil || len(s.Profiles) != 2 || s.SelectedID != pb.ID {
		t.Fatalf("第二份加入失败: %+v %v", s, err)
	}
	// 切换选中 + 重启（重新从磁盘读）记住列表和选中
	s, sel := selectProfile(pa.ID)
	if sel == nil || s.SelectedID != pa.ID {
		t.Fatal("切换选中失败")
	}
	reloaded := loadProfiles()
	if len(reloaded.Profiles) != 2 || reloaded.SelectedID != pa.ID {
		t.Fatalf("重启后应记住列表和选中: %+v", reloaded)
	}
	// 改名持久化
	renameProfile(pa.ID, "我的台湾")
	if loadProfiles().Profiles[0].Name != "我的台湾" {
		t.Fatal("改名未持久化")
	}
	// 加密落盘：文件里不能有私钥明文
	raw, err := os.ReadFile(filepath.Join(dir, "profiles.enc"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "fakePrivateKey") {
		t.Fatal("配置文件不应含私钥明文")
	}
	// 列表 JSON 不带私钥/全文
	data, _ := json.Marshal(profileListJSON(loadProfiles()))
	if strings.Contains(string(data), "fakePrivateKey") || strings.Contains(string(data), "PrivateKey") {
		t.Fatal("列表接口不应返回私钥")
	}
	// 删除单个，选中自动落到剩下的
	s = deleteProfile(pa.ID)
	if len(s.Profiles) != 1 || s.SelectedID != pb.ID {
		t.Fatalf("删除后选中应落到剩余配置: %+v", s)
	}
	s = deleteProfile(pb.ID)
	if len(s.Profiles) != 0 || s.SelectedID != "" {
		t.Fatal("删完应为空")
	}
}

// v0.1.15 没地区的 Route64 用平台名+序号命名，不用 WireGuard 通用名。
func TestProfileNameRoute64NoRegion(t *testing.T) {
	dir := t.TempDir()
	old := profilesDir
	profilesDir = func() string { return dir }
	defer func() { profilesDir = old }()

	mk := func(addr, ep string) string {
		return "[Interface]\nPrivateKey = fakePrivateKeyCCCCCCCCCCCCCCCCCCCCCCCCCCC=\nAddress = " + addr + "\n[Peer]\nPublicKey = fakePublicKeyDDDDDDDDDDDDDDDDDDDDDDDDDDDD=\nEndpoint = " + ep + "\n"
	}
	_, p1, err := addProfile(mk("2a11:6c7:abcd::2/64", "203.0.113.9:21760"))
	if err != nil {
		t.Fatal(err)
	}
	if p1.Name != "Route64 · 1" || p1.Platform != "Route64" {
		t.Fatalf("第一份应命名 Route64 · 1: %+v", p1)
	}
	_, p2, err := addProfile(mk("2a11:6c7:1234::2/64", "203.0.113.10:21760"))
	if err != nil {
		t.Fatal(err)
	}
	if p2.Name != "Route64 · 2" {
		t.Fatalf("第二份应命名 Route64 · 2: %+v", p2)
	}
	// 带地区的直接用地区名
	_, p3, err := addProfile("# Route64 Singapore\n" + mk("2a11:6c7:5678::2/64", "203.0.113.11:21760"))
	if err != nil {
		t.Fatal(err)
	}
	if p3.Name != "Route64 · 新加坡" {
		t.Fatalf("带地区应命名 Route64 · 新加坡: %+v", p3)
	}
}

// v0.1.17 旧通用名自动修正 + 清空全部。
func TestLegacyNameFixAndClear(t *testing.T) {
	dir := t.TempDir()
	old := profilesDir
	profilesDir = func() string { return dir }
	defer func() { profilesDir = old }()

	conf := "[Interface]\nPrivateKey = fakePrivateKeyCCCCCCCCCCCCCCCCCCCCCCCCCCC=\nAddress = 2a11:6c7:abcd::2/64\n[Peer]\nPublicKey = fakePublicKeyDDDDDDDDDDDDDDDDDDDDDDDDDDDD=\nEndpoint = 203.0.113.9:21760\n"
	legacy := profileStore{Profiles: []profile{{ID: profileID(conf), Name: "WireGuard · 203.0.113.9:21760", Platform: "WireGuard", Endpoint: "203.0.113.9:21760", Conf: conf}}, SelectedID: profileID(conf)}
	if err := saveProfiles(legacy); err != nil {
		t.Fatal(err)
	}
	s := loadProfiles()
	if len(s.Profiles) != 1 || s.Profiles[0].Name != "Route64 · 1" || s.Profiles[0].Platform != "Route64" {
		t.Fatalf("旧名应自动修正为 Route64 · 1: %+v", s.Profiles)
	}
	// 修正已落盘，再读不变
	if loadProfiles().Profiles[0].Name != "Route64 · 1" {
		t.Fatal("修正应持久化")
	}
	// 清空全部：列表空、加密文件和密钥都删
	s = clearProfiles()
	if len(s.Profiles) != 0 || s.SelectedID != "" {
		t.Fatalf("清空后应为空: %+v", s)
	}
	for _, f := range []string{"profiles.enc", "profiles.key"} {
		if _, err := os.Stat(filepath.Join(dir, f)); !os.IsNotExist(err) {
			t.Fatalf("清空后 %s 应删除", f)
		}
	}
	if len(loadProfiles().Profiles) != 0 {
		t.Fatal("清空后重新加载应为空")
	}
}

// v0.1.19.3 粘贴新配置列表不新增修复：同平台不同配置每次新增并编号，
// 完全相同重复粘贴明确报 existed，不覆盖旧配置；面板私钥打码代码在位。
func TestAddProfileAlwaysAddsAndReportsDuplicate(t *testing.T) {
	dir := t.TempDir()
	old := profilesDir
	profilesDir = func() string { return dir }
	defer func() { profilesDir = old }()

	mk := func(addr, ep string) string {
		return "[Interface]\nPrivateKey = fakePrivateKeyCCCCCCCCCCCCCCCCCCCCCCCCCCC=\nAddress = " + addr + "\n[Peer]\nPublicKey = fakePublicKeyDDDDDDDDDDDDDDDDDDDDDDDDDDDD=\nEndpoint = " + ep + "\n"
	}
	conf1 := mk("2a11:6c7:abcd::2/64", "203.0.113.9:21760")
	s, p1, existed, err := addProfileEx(conf1)
	if err != nil || existed || len(s.Profiles) != 1 || p1.Name != "Route64 · 1" {
		t.Fatalf("第一份应新增 Route64 · 1: %+v existed=%v %v", s.Profiles, existed, err)
	}
	// 同平台新配置（新端点）必须新增为 Route64 · 2，旧的还在
	s, p2, existed, err := addProfileEx(mk("2a11:6c7:1234::2/64", "203.0.113.10:24852"))
	if err != nil || existed || len(s.Profiles) != 2 || p2.Name != "Route64 · 2" {
		t.Fatalf("同平台新配置应新增 Route64 · 2: %+v existed=%v %v", s.Profiles, existed, err)
	}
	if s.Profiles[0].Name != "Route64 · 1" || s.SelectedID != p2.ID {
		t.Fatalf("旧配置不应被覆盖且应选中新配置: %+v", s)
	}
	// 完全相同重复粘贴：不重复加，明确 existed 并选中已有那条
	s, pd, existed, err := addProfileEx(conf1)
	if err != nil || !existed || len(s.Profiles) != 2 || pd.ID != p1.ID || s.SelectedID != p1.ID {
		t.Fatalf("重复粘贴应报 existed 且不新增: %+v existed=%v %v", s.Profiles, existed, err)
	}
	// 同地区同名也编号不覆盖
	sg := func(addr, ep string) string { return "# Route64 Singapore\n" + mk(addr, ep) }
	s, p3, _, _ := addProfileEx(sg("2a11:6c7:5678::2/64", "203.0.113.11:21760"))
	s, p4, _, _ := addProfileEx(sg("2a11:6c7:9abc::2/64", "203.0.113.12:21760"))
	if len(s.Profiles) != 4 || p3.Name != "Route64 · 新加坡" || p4.Name != "Route64 · 新加坡 2" {
		t.Fatalf("同名应编号: %s / %s 共 %d 条", p3.Name, p4.Name, len(s.Profiles))
	}
}

// v0.1.19.3 面板：私钥打码显示 + 加入列表明确反馈，防截图露私钥、静默失败。
func TestPanelMasksPrivateKeyAndReportsAdd(t *testing.T) {
	js, err := os.ReadFile("assets/panel.js")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"KEY_MASK", "maskConf", "setConfDisplay", "getConf()", "d.message", "配置没加入列表"} {
		if !strings.Contains(string(js), want) {
			t.Fatalf("panel.js 应含 %s", want)
		}
	}
	html, err := os.ReadFile("assets/panel.html")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(html), "v0.1.20") {
		t.Fatal("面板版本号应为 v0.1.20")
	}
}
