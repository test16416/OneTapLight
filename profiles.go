package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

// 多个配置文件：列表只存本机，AES-GCM 加密落盘（密钥文件同目录 0600），
// 不上传任何服务器。列表接口只返回名称/平台/端点，绝不返回私钥；
// 只有点选某个配置时才把全文回给本机面板（127.0.0.1）填入输入框。
type profile struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Platform string `json:"platform"`
	Endpoint string `json:"endpoint"`
	Conf     string `json:"conf"`
}

type profileStore struct {
	Profiles   []profile `json:"profiles"`
	SelectedID string    `json:"selectedId"`
}

var profilesMu sync.Mutex

// 测试可替换目录
var profilesDir = func() string { return appDir() }

func profilesPath() string { return filepath.Join(profilesDir(), "profiles.enc") }
func profilesKeyPath() string {
	return filepath.Join(profilesDir(), "profiles.key")
}

func loadOrCreateKey() ([]byte, error) {
	if data, err := os.ReadFile(profilesKeyPath()); err == nil && len(data) == 32 {
		return data, nil
	}
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	os.MkdirAll(profilesDir(), 0o755)
	if err := os.WriteFile(profilesKeyPath(), key, 0o600); err != nil {
		return nil, err
	}
	return key, nil
}

func encryptProfiles(plain []byte) ([]byte, error) {
	key, err := loadOrCreateKey()
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return gcm.Seal(nonce, nonce, plain, nil), nil
}

func decryptProfiles(data []byte) ([]byte, error) {
	key, err := loadOrCreateKey()
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	if len(data) < gcm.NonceSize() {
		return nil, io.ErrUnexpectedEOF
	}
	return gcm.Open(nil, data[:gcm.NonceSize()], data[gcm.NonceSize():], nil)
}

func loadProfiles() profileStore {
	data, err := os.ReadFile(profilesPath())
	if err != nil {
		return profileStore{}
	}
	plain, err := decryptProfiles(data)
	if err != nil {
		return profileStore{}
	}
	var s profileStore
	if json.Unmarshal(plain, &s) != nil {
		return profileStore{}
	}
	if fixLegacyProfileNames(&s) {
		saveProfiles(s)
	}
	return s
}

// fixLegacyProfileNames 旧版通用名「WireGuard · …」按新识别逻辑重算，
// 如 Route64 · 新加坡 / Route64 · 1，不用用户删了重粘。用户改过的名字不动。
func fixLegacyProfileNames(s *profileStore) bool {
	changed := false
	for i := range s.Profiles {
		p := &s.Profiles[i]
		if !strings.HasPrefix(p.Name, "WireGuard") {
			continue
		}
		cfg, err := parseConf(p.Conf)
		if err != nil || cfg.Platform == "" || cfg.Platform == "WireGuard" {
			continue
		}
		p.Platform = cfg.Platform
		p.Endpoint = cfg.Endpoint
		if cfg.Region != "" {
			name := defaultProfileName(cfg.Platform, cfg.Region)
			base, n := name, 2
			for nameTakenExcept(s, name, p.ID) {
				name = base + " " + strconv.Itoa(n)
				n++
			}
			p.Name = name
		} else {
			for n := 1; ; n++ {
				name := cfg.Platform + " · " + strconv.Itoa(n)
				if !nameTakenExcept(s, name, p.ID) {
					p.Name = name
					break
				}
			}
		}
		changed = true
	}
	return changed
}

func nameTakenExcept(s *profileStore, name, exceptID string) bool {
	for _, p := range s.Profiles {
		if p.ID != exceptID && p.Name == name {
			return true
		}
	}
	return false
}

// clearProfiles 清空全部配置：删加密存储和密钥文件。
func clearProfiles() profileStore {
	profilesMu.Lock()
	defer profilesMu.Unlock()
	os.Remove(profilesPath())
	os.Remove(profilesKeyPath())
	return profileStore{}
}

func saveProfiles(s profileStore) error {
	plain, err := json.Marshal(s)
	if err != nil {
		return err
	}
	enc, err := encryptProfiles(plain)
	if err != nil {
		return err
	}
	os.MkdirAll(profilesDir(), 0o755)
	return os.WriteFile(profilesPath(), enc, 0o600)
}

// profileID 用配置内容哈希去重：同一份配置重复粘贴不重复加。
func profileID(conf string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(conf)))
	return hex.EncodeToString(sum[:8])
}

// defaultProfileName 按平台+地区命名；地区提取不到时只给平台名，
// 由 addProfile 补序号（如「Route64 · 1」），不用 WireGuard 通用名+长 IP。
func defaultProfileName(platform, region string) string {
	if region != "" {
		return platform + " · " + region
	}
	return platform
}

func addProfile(conf string) (profileStore, profile, error) {
	s, p, _, err := addProfileEx(conf)
	return s, p, err
}

// addProfileEx 每次粘贴/拖入都新增一条，同平台同名自动编号不覆盖旧配置；
// 完全相同配置重复粘贴不重复加，existed=true 让面板明确提示「已存在」。
func addProfileEx(conf string) (profileStore, profile, bool, error) {
	cfg, err := parseConf(conf)
	if err != nil {
		return profileStore{}, profile{}, false, err
	}
	profilesMu.Lock()
	defer profilesMu.Unlock()
	s := loadProfiles()
	id := profileID(conf)
	for _, p := range s.Profiles {
		if p.ID == id {
			s.SelectedID = id
			saveProfiles(s)
			return s, p, true, nil
		}
	}
	p := profile{
		ID: id, Name: defaultProfileName(cfg.Platform, cfg.Region),
		Platform: cfg.Platform, Endpoint: cfg.Endpoint,
		Conf: strings.TrimSpace(conf),
	}
	if cfg.Region == "" {
		// 没地区：平台名+序号，如 Route64 · 1、Route64 · 2
		for n := 1; ; n++ {
			p.Name = cfg.Platform + " · " + strconv.Itoa(n)
			if !nameTaken(s, p.Name) {
				break
			}
		}
	} else {
		// 同名自动加序号，避免列表里分不清
		base, n := p.Name, 2
		for nameTaken(s, p.Name) {
			p.Name = base + " " + strconv.Itoa(n)
			n++
		}
	}
	s.Profiles = append(s.Profiles, p)
	s.SelectedID = id
	if err := saveProfiles(s); err != nil {
		return s, p, false, err
	}
	return s, p, false, nil
}

func nameTaken(s profileStore, name string) bool {
	for _, p := range s.Profiles {
		if p.Name == name {
			return true
		}
	}
	return false
}

func deleteProfile(id string) profileStore {
	profilesMu.Lock()
	defer profilesMu.Unlock()
	s := loadProfiles()
	out := s.Profiles[:0]
	for _, p := range s.Profiles {
		if p.ID != id {
			out = append(out, p)
		}
	}
	s.Profiles = out
	if s.SelectedID == id {
		s.SelectedID = ""
		if len(s.Profiles) > 0 {
			s.SelectedID = s.Profiles[len(s.Profiles)-1].ID
		}
	}
	saveProfiles(s)
	return s
}

func renameProfile(id, name string) profileStore {
	profilesMu.Lock()
	defer profilesMu.Unlock()
	s := loadProfiles()
	name = strings.TrimSpace(name)
	if name == "" {
		return s
	}
	if len([]rune(name)) > 40 {
		name = string([]rune(name)[:40])
	}
	for i := range s.Profiles {
		if s.Profiles[i].ID == id {
			s.Profiles[i].Name = name
		}
	}
	saveProfiles(s)
	return s
}

func selectProfile(id string) (profileStore, *profile) {
	profilesMu.Lock()
	defer profilesMu.Unlock()
	s := loadProfiles()
	for i := range s.Profiles {
		if s.Profiles[i].ID == id {
			s.SelectedID = id
			saveProfiles(s)
			return s, &s.Profiles[i]
		}
	}
	return s, nil
}

// profileListJSON 列表只给元数据，不带 conf/私钥。
func profileListJSON(s profileStore) map[string]any {
	list := make([]map[string]any, 0, len(s.Profiles))
	for _, p := range s.Profiles {
		list = append(list, map[string]any{
			"id": p.ID, "name": p.Name, "platform": p.Platform,
			"endpoint": p.Endpoint, "selected": p.ID == s.SelectedID,
		})
	}
	return map[string]any{"ok": true, "profiles": list, "selectedId": s.SelectedID}
}

func apiProfiles(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var req struct {
			Conf string `json:"conf"`
		}
		json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req)
		s, p, existed, err := addProfileEx(req.Conf)
		if err != nil {
			writeJSON(w, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		out := profileListJSON(s)
		out["added"] = !existed
		out["existed"] = existed
		out["profileName"] = p.Name
		if existed {
			out["message"] = "这份配置已存在，已选中「" + p.Name + "」，没有重复添加"
		} else {
			out["message"] = "已加入列表：「" + p.Name + "」"
		}
		writeJSON(w, out)
		return
	}
	profilesMu.Lock()
	s := loadProfiles()
	profilesMu.Unlock()
	writeJSON(w, profileListJSON(s))
}

func apiProfileSelect(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID string `json:"id"`
	}
	json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&req)
	s, p := selectProfile(req.ID)
	if p == nil {
		writeJSON(w, map[string]any{"ok": false, "error": "这个配置不存在了"})
		return
	}
	out := profileListJSON(s)
	out["conf"] = p.Conf // 只回给本机面板填输入框
	writeJSON(w, out)
}

func apiProfileDelete(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID string `json:"id"`
	}
	json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&req)
	writeJSON(w, profileListJSON(deleteProfile(req.ID)))
}

func apiProfileRename(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&req)
	writeJSON(w, profileListJSON(renameProfile(req.ID, req.Name)))
}

func apiProfileClear(w http.ResponseWriter, r *http.Request) {
	disconnect() // 先断开当前连接、恢复系统代理，再清空
	writeJSON(w, profileListJSON(clearProfiles()))
}
