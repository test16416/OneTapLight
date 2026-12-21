package main

const (
	dns64Primary   = "2602:fc59:b0:9e::64"
	dns64Secondary = "2001:67c:2960::64"
	exitName       = "出口"
	frontName      = "前置节点"
)

// mixedPort/ctrlPort 每次连接前随机分配空闲端口，防旧内核/其他程序占用固定端口。
var mixedPort = 17891
var ctrlPort = 19091

// dns64Options 面板可选的 DNS64。auto 为双 DNS64（默认），
// 其余为单个 DNS64，X 打不开时手动切换。
var dns64Options = map[string][]string{
	"auto":     {dns64Primary, dns64Secondary},
	"ztvi":     {"2602:fc59:b0:9e::64"},
	"level66":  {"2001:67c:2960::64"},
	"level66b": {"2001:67c:2960::6464"},
	"trex":     {"2001:67c:2b0::4"},
	"nat64nl":  {"2a00:1098:2b::1"},       // nat64.net 阿姆斯特丹（荷兰）
	"nat64uk":  {"2a00:1098:2c::1"},       // nat64.net 伦敦（英国）
	"nat64hel": {"2a01:4f9:c010:3f02::1"}, // nat64.net 赫尔辛基（芬兰）
	"nat64ash": {"2a01:4ff:f0:9876::1"},   // nat64.net 阿什本（美国）
	"go6lab":   {"2001:67c:27e4::64"},     // go6lab 斯洛文尼亚
}

// resolveDNS64 按面板选择返回 DNS64 列表，未知/空值回退自动双 DNS64。
func resolveDNS64(key string) []string {
	if v, ok := dns64Options[key]; ok {
		return v
	}
	return dns64Options["auto"]
}

// resolveDNS 按 DNS64 开关决定实际 DNS：开关开=所选 DNS64（默认自动双），
// 开关关=配置原 DNS；原配置没写 DNS 时回退 1.1.1.1，避免生成空 nameserver。
func resolveDNS(key string, dns64On bool, orig []string) []string {
	if dns64On {
		return resolveDNS64(key)
	}
	if len(orig) > 0 {
		return orig
	}
	return []string{"1.1.1.1"}
}
