import type { MockFolder, MockMessage } from "./types"

export const accountEmail = "1036902640@qq.com"

export const mockFolders: MockFolder[] = [
  { id: "inbox", label: "收件箱", icon: "inbox", depth: 0, count: 200, account: "server" },
  { id: "drafts", label: "草稿箱", icon: "drafts", depth: 0, account: "server" },
  { id: "sent", label: "已发送", icon: "sent", depth: 0, count: 14, account: "server" },
  { id: "junk", label: "垃圾邮件", icon: "junk", depth: 0, account: "server" },
  { id: "trash", label: "已删除", icon: "trash", depth: 0, count: 3, account: "server" },
  { id: "custom-root", label: "其他文件夹", icon: "folder", depth: 0, container: true, account: "server" },
  { id: "test-1", label: "测试1", icon: "folder", depth: 1, account: "server" },
  { id: "test-2", label: "测试2", icon: "folder", depth: 1, account: "server" },
  { id: "test-3", label: "测试3", icon: "folder", depth: 1, account: "server" },
  { id: "local-inbox", label: "收件箱", icon: "inbox", depth: 0, count: 160, account: "local" },
  { id: "local-sent", label: "已发送", icon: "sent", depth: 0, account: "local" }
]

const baseMessages: MockMessage[] = [
  {
    id: "m-1",
    folderId: "inbox",
    from: "华信科技 行政部",
    address: "admin@huaxin-tech.com",
    subject: "【展示样例】收件人 30 + 抄送 30（姓名/职位/部门）",
    snippet: "这封邮件由 MailDesk 通过 IMAP APPEND 放进收件箱，只用于检查人员展示。",
    time: "11:23",
    size: "6.1 KB",
    unread: true,
    starred: false,
    attachments: 2
  },
  {
    id: "m-2",
    folderId: "inbox",
    from: "NVIDIA GTC",
    address: "gtc@nvidia.com",
    subject: "Get the news from GTC Washington, D.C.",
    snippet: "Join us for the latest announcements from NVIDIA GTC.",
    time: "凌晨 2:29",
    size: "105 KB",
    unread: false,
    starred: false,
    attachments: 0
  },
  {
    id: "m-3",
    folderId: "inbox",
    from: "Steam",
    address: "noreply@steampowered.com",
    subject: "《勇者斗恶龙怪物仙境4 枯木国的碧安卡与芙萝拉》现已在 Steam 上推出",
    snippet: "由 Enix 开发的一款项目刚刚发行！",
    time: "凌晨 1:22",
    size: "46 KB",
    unread: true,
    starred: true,
    attachments: 0
  },
  {
    id: "m-4",
    folderId: "inbox",
    from: "招商银行信用卡中心",
    address: "ccsvc@message.cmbchina.com",
    subject: "每日信用管家",
    snippet: "本期账单已出，请留意还款日。",
    time: "下午 4:16",
    size: "51 KB",
    unread: false,
    starred: false,
    attachments: 1
  },
  {
    id: "m-5",
    folderId: "inbox",
    from: "Microsoft Rewards",
    address: "rewards@microsoft.com",
    subject: "你的 Microsoft Rewards 积分即将到期",
    snippet: "别忘了在到期前兑换奖励。",
    time: "昨天",
    size: "59 KB",
    unread: false,
    starred: false,
    attachments: 0
  },
  {
    id: "m-6",
    folderId: "inbox",
    from: "Discord",
    address: "noreply@discord.com",
    subject: "Discord 政策更新",
    snippet: "我们更新了服务条款与隐私政策。",
    time: "昨天",
    size: "28 KB",
    unread: false,
    starred: false,
    attachments: 0
  },
  {
    id: "m-7",
    folderId: "inbox",
    from: "notify",
    address: "notify@qq.com",
    subject: "瑶瑶领先-您的账号即将到期",
    snippet: "请及时续费以免服务中断。",
    time: "11:23",
    size: "7 KB",
    unread: false,
    starred: false,
    attachments: 0
  },
  {
    id: "m-8",
    folderId: "inbox",
    from: "腾讯云",
    address: "cloud@tencent.com",
    subject: "【重要】【腾讯云】轻量应用服务器资源即将到期",
    snippet: "您的轻量应用服务器实例即将到期，请及时续费。",
    time: "11-27",
    size: "17 KB",
    unread: false,
    starred: false,
    attachments: 0
  }
]

const senders = [
  ["招商银行信用卡中心", "ccsvc@message.cmbchina.com"],
  ["Microsoft Rewards", "rewards@microsoft.com"],
  ["Discord", "noreply@discord.com"],
  ["Steam", "noreply@steampowered.com"],
  ["腾讯云", "cloud@tencent.com"],
  ["NVIDIA GTC", "gtc@nvidia.com"],
  ["notify", "notify@qq.com"],
  ["GitHub", "noreply@github.com"]
] as const

const subjects = [
  "每日信用管家",
  "你的 Microsoft Rewards 积分即将到期",
  "Discord 政策更新",
  "《勇者斗恶龙怪物仙境4》现已在 Steam 上推出",
  "【重要】轻量应用服务器资源即将到期",
  "Get the news from GTC Washington, D.C.",
  "瑶瑶领先 - 您的账号即将到期",
  "你在 GitHub 上有新的安全提醒"
]

const generated: MockMessage[] = Array.from({ length: 192 }, (_, index) => {
  const sender = senders[index % senders.length]
  const day = 28 - Math.floor(index / 12)
  return {
    id: `m-${index + 9}`,
    folderId: "inbox",
    from: sender[0],
    address: sender[1],
    subject: `${subjects[index % subjects.length]} · 示例 ${index + 1}`,
    snippet: "这是一封用于验证长列表、虚拟滚动与多选状态的假数据邮件。",
    time: day > 0 ? `11-${String(day).padStart(2, "0")}` : "10-31",
    size: `${12 + (index % 80)} KB`,
    unread: index % 7 === 0,
    starred: index % 11 === 0,
    attachments: index % 5 === 0 ? 1 : 0
  }
})

export const mockMessages: MockMessage[] = [...baseMessages, ...generated]
