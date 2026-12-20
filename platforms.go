package main

// platforms 六个免费平台数据（按纯小白好用程度排序），面板卡片由这里渲染，改平台只改这一处。
type platform struct {
	Rank int
	Name string
	Desc string
	Why  string
	URL  string
}

var platforms = []platform{
	{1, "GetIP", "台湾节点，每月 100GB，最多 5 条，3 个月免费续期。影音限速 5Mbps。", "已实测直连成功，台湾近，每月100GB，纯小白首选", "https://getip.online"},
	{2, "Route64", "日本/美国/欧洲多国，不计量流量，设计 200M，免费 1 条。", "不限量、设计200M、多国可选，已实测直连成功", "https://route64.org"},
	{3, "Proton VPN Free", "免费含日本/新加坡，不能选国家，无限流量，双栈不用改 DNS。", "双栈不用改DNS最省事，但不能选国家", "https://protonvpn.com/free-vpn/pc"},
	{4, "UnioHost", "法国欧洲出口，免费 /56 网段，200M，注册即开。", "无绑卡注册即开，但法国远、延迟高", "https://uniohost.net/en/ipv6-gratuit/"},
	{5, "6Project", "香港/东京/新加坡等 16 个节点，人工审核 1-24 小时。", "有香港节点，但要等审核，申请前先确认收费", "https://6project.org/request-ipv6"},
	{6, "tahio", "挪威奥斯陆，免费 50M，每账号 2 条。标准端口 51820，直连不利。", "挪威远、标准端口直连不利，垫底备用", "https://tb.tahio.eu/"},
}
