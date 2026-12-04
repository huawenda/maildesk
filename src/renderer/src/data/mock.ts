import type {
  MockAttachmentRecord,
  MockAttachmentRowKind,
  MockFolder,
  MockMessage
} from "./types"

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

const pad2 = (value: number) => String(value).padStart(2, "0")
/** 固定演示数据里最上面几封跟着系统当天走，保证任何时候打开都有「今天 / 昨天」组。 */
const daysAgoAt = (daysAgo: number, hour: number, minute: number): string => {
  const now = new Date()
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, hour, minute)
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(hour)}:${pad2(minute)}:00`
}

const baseMessages: MockMessage[] = [
  {
    id: "m-1",
    folderId: "inbox",
    from: "华信科技 行政部",
    address: "admin@huaxin-tech.com",
    subject: "【展示样例】收件人 30 + 抄送 30（姓名/职位/部门）",
    snippet: "这封邮件由 MailDesk 通过 IMAP APPEND 放进收件箱，只用于检查人员展示。",
    time: "11:23",
    sentAt: daysAgoAt(0, 11, 23),
    size: "6.1 KB",
    unread: true,
    starred: false,
    attachments: [
      {
        id: "a-1",
        name: "招商银行股份有限公司信用卡中心重要提示函.pdf",
        size: "57 KB",
        kind: "pdf"
      },
      { id: "a-2", name: "账单明细.xlsx", size: "18 KB", kind: "file" }
    ]
  },
  {
    id: "m-2",
    folderId: "inbox",
    from: "NVIDIA GTC",
    address: "gtc@nvidia.com",
    subject: "Get the news from GTC Washington, D.C.",
    snippet: "Join us for the latest announcements from NVIDIA GTC.",
    time: "凌晨 2:29",
    sentAt: daysAgoAt(0, 2, 29),
    size: "105 KB",
    unread: false,
    starred: false,
    attachments: []
  },
  {
    id: "m-3",
    folderId: "inbox",
    from: "Steam",
    address: "noreply@steampowered.com",
    subject: "《勇者斗恶龙怪物仙境4 枯木国的碧安卡与芙萝拉》现已在 Steam 上推出",
    snippet: "由 Enix 开发的一款项目刚刚发行！",
    time: "凌晨 1:22",
    sentAt: daysAgoAt(0, 1, 22),
    size: "46 KB",
    unread: true,
    starred: true,
    attachments: []
  },
  {
    id: "m-4",
    folderId: "inbox",
    from: "招商银行信用卡中心",
    address: "ccsvc@message.cmbchina.com",
    subject: "每日信用管家",
    snippet: "本期账单已出，请留意还款日。",
    time: "下午 4:16",
    sentAt: daysAgoAt(1, 16, 16),
    size: "51 KB",
    unread: false,
    starred: false,
    attachments: [{ id: "a-4", name: "本期账单.pdf", size: "51 KB", kind: "pdf" }]
  },
  {
    id: "m-5",
    folderId: "inbox",
    from: "Microsoft Rewards",
    address: "rewards@microsoft.com",
    subject: "你的 Microsoft Rewards 积分即将到期",
    snippet: "别忘了在到期前兑换奖励。",
    time: "昨天",
    sentAt: daysAgoAt(1, 9, 10),
    size: "59 KB",
    unread: false,
    starred: false,
    attachments: []
  },
  {
    id: "m-6",
    folderId: "inbox",
    from: "Discord",
    address: "noreply@discord.com",
    subject: "Discord 政策更新",
    snippet: "我们更新了服务条款与隐私政策。",
    time: "12-02",
    sentAt: "2026-12-02T18:00:00",
    size: "28 KB",
    unread: false,
    starred: false,
    attachments: []
  },
  {
    id: "m-7",
    folderId: "inbox",
    from: "notify",
    address: "notify@qq.com",
    subject: "瑶瑶领先-您的账号即将到期",
    snippet: "请及时续费以免服务中断。",
    time: "11:23",
    sentAt: daysAgoAt(0, 10, 5),
    size: "7 KB",
    unread: false,
    starred: false,
    attachments: []
  },
  {
    id: "m-8",
    folderId: "inbox",
    from: "腾讯云",
    address: "cloud@tencent.com",
    subject: "【重要】【腾讯云】轻量应用服务器资源即将到期",
    snippet: "您的轻量应用服务器实例即将到期，请及时续费。",
    time: "11-27",
    sentAt: "2026-11-27T10:30:00",
    size: "17 KB",
    unread: false,
    starred: false,
    attachments: []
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
    sentAt:
      day > 0
        ? `2026-11-${String(day).padStart(2, "0")}T${String(8 + (index % 10)).padStart(2, "0")}:${String((index * 7) % 60).padStart(2, "0")}:00`
        : `2026-10-31T09:00:00`,
    size: `${12 + (index % 80)} KB`,
    unread: index % 7 === 0,
    starred: index % 11 === 0,
    attachments:
      index % 5 === 0
        ? [{ id: `a-${index + 9}`, name: `示例附件-${index + 1}.pdf`, size: "12 KB", kind: "pdf" as const }]
        : []
  }
})

export const mockMessages: MockMessage[] = [...baseMessages, ...generated].map((message) => ({
  ...message,
  bodyHtml:
    message.bodyHtml ??
    `<div style="font-family: 'Segoe UI', 'Microsoft YaHei', sans-serif; font-size: 14px; line-height: 1.7; color: #242424;">
       <p style="margin: 0 0 12px;">${message.snippet}</p>
       <p style="margin: 0 0 12px;">这是一封用于 Fluent 实验的假邮件，正文通过 iframe 渲染，保留源邮件的版式与字体。</p>
       ${
         message.id === "m-3"
           ? `<table style="border-collapse: collapse; width: 920px; margin: 16px 0;">
                <thead><tr><th style="border: 1px solid #ddd; padding: 8px; text-align: left;">项目</th><th style="border: 1px solid #ddd; padding: 8px; text-align: left;">说明</th><th style="border: 1px solid #ddd; padding: 8px; text-align: left;">金额</th></tr></thead>
                <tbody>
                  <tr><td style="border: 1px solid #ddd; padding: 8px;">宽表格测试</td><td style="border: 1px solid #ddd; padding: 8px;">用于检查默认横向溢出时阅读区是否出现滚动条，而不是压缩版式。</td><td style="border: 1px solid #ddd; padding: 8px;">1,280.00</td></tr>
                  <tr><td style="border: 1px solid #ddd; padding: 8px;">第二行</td><td style="border: 1px solid #ddd; padding: 8px;">Fluent 不参与邮件正文排版。</td><td style="border: 1px solid #ddd; padding: 8px;">42.00</td></tr>
                </tbody>
              </table>`
           : ""
       }
       <p style="margin: 16px 0 0; color: #666;">MailDesk · Fluent 前端实验 · M3</p>
     </div>`
}))

const attachmentTemplates: Array<{ name: string; kind: MockAttachmentRowKind }> = [
  { name: "招商银行股份有限公司信用卡中心重要提示函.pdf", kind: "pdf" },
  { name: "本期账单.pdf", kind: "pdf" },
  { name: "账单明细.xlsx", kind: "sheet" },
  { name: "活动海报.png", kind: "image" },
  { name: "产品截图.jpg", kind: "image" },
  { name: "项目报价单.docx", kind: "doc" },
  { name: "季度汇报.pptx", kind: "doc" },
  { name: "日志归档.zip", kind: "archive" },
  { name: "配置备份.7z", kind: "archive" },
  { name: "邮件原文.eml", kind: "file" }
]

const attachmentFolders = ["收件箱", "已发送", "已删除", "测试1", "测试2"]

export const mockAttachments: MockAttachmentRecord[] = Array.from({ length: 64 }, (_, index) => {
  const message = mockMessages[index % mockMessages.length]
  const template = attachmentTemplates[index % attachmentTemplates.length]
  const status =
    index % 7 === 0 ? "downloading" : index % 3 === 0 ? "missing" : "cached"
  return {
    id: `att-${index + 1}`,
    messageId: message.id,
    name: template.name,
    size: `${8 + ((index * 37) % 900)} KB`,
    kind: template.kind,
    subject: message.subject,
    from: message.from,
    folderLabel: attachmentFolders[index % attachmentFolders.length],
    time: `2026/11/${String(28 - (index % 24)).padStart(2, "0")} ${String(8 + (index % 10)).padStart(2, "0")}:${String((index * 7) % 60).padStart(2, "0")}`,
    status,
    progress: status === "downloading" ? 15 + ((index * 11) % 80) : undefined
  }
})
