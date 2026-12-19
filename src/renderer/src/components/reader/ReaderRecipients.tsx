import { useRef, useState } from "react"
import { CaretDown } from "@phosphor-icons/react"
import { ScrollArea } from "@/components/ui/scroll-area"
import type { Message } from "@/lib/message"
import {
  fillSelfContact,
  parseContact,
  summarizeContacts,
  type Contact
} from "@/lib/reader"
import { cn } from "@/lib/utils"

function ContactSection({ label, contacts }: { label: string; contacts: Contact[] }) {
  const listRef = useRef<HTMLDivElement>(null)
  return (
    <section className="mt-2.5 first:mt-0">
      <div className="mb-1 flex items-baseline gap-1.5">
        <span className="text-mac-subheadline font-medium text-muted-foreground">{label}</span>
        <span className="text-mac-subheadline tabular-nums text-muted-foreground/70">{contacts.length}</span>
      </div>
      <ScrollArea className="max-h-[260px]" viewportRef={listRef}>
        {/* 每行只放一位收件人：姓名与地址同一行，长文本各自省略（title 里给完整值） */}
        <div className="flex flex-col gap-0.5 pb-0.5">
          {contacts.map((contact, index) => (
            <div
              key={`${contact.full}-${index}`}
              title={contact.full}
              className="flex min-w-0 items-baseline gap-2 py-0.5"
            >
              {contact.name ? (
                <>
                  {/* 姓名保持完整、不省略；地址带尖括号，只有超长地址会在括号内省略 */}
                  <span className="shrink-0 whitespace-nowrap text-mac-subheadline leading-[1.4] text-foreground/90">
                    {contact.name}
                  </span>
                  <span className="flex min-w-0 flex-1 items-baseline text-mac-subheadline leading-[1.4] text-muted-foreground">
                    <span className="shrink-0">&lt;</span>
                    <span className="truncate">{contact.address}</span>
                    <span className="shrink-0">&gt;</span>
                  </span>
                </>
              ) : (
                <span className="flex min-w-0 items-baseline text-mac-subheadline leading-[1.4] text-foreground/90">
                  <span className="shrink-0">&lt;</span>
                  <span className="truncate">{contact.address}</span>
                  <span className="shrink-0">&gt;</span>
                </span>
              )}
            </div>
          ))}
        </div>
      </ScrollArea>
    </section>
  )
}

export function ReaderRecipients({
  message,
  ownName,
  ownEmail
}: {
  message: Message
  ownName?: string
  ownEmail?: string
}) {
  const [open, setOpen] = useState(false)
  const to = message.to.map(parseContact).map((contact) => fillSelfContact(contact, ownName, ownEmail))
  const cc = message.cc.map(parseContact).map((contact) => fillSelfContact(contact, ownName, ownEmail))
  const summary = summarizeContacts(to, "发给") + (cc.length > 0 ? ` · 抄送 ${cc.length} 人` : "")

  return (
    <div className="mt-2 text-mac-callout text-muted-foreground">
      <button
        onClick={() => setOpen((value) => !value)}
        className="flex max-w-full items-center gap-1 rounded transition-colors hover:text-foreground"
        aria-expanded={open}
      >
        <span className="truncate">{summary}</span>
        <CaretDown className={cn("size-3 shrink-0 transition-transform", open && "rotate-180")} />
      </button>
      {open ? (
        <div className="mt-1.5 rounded-lg bg-muted/50 px-2.5 py-2">
          <div className="flex items-baseline gap-1.5">
            <span className="shrink-0 text-mac-subheadline font-medium text-muted-foreground">发件人</span>
            <span className="min-w-0 truncate text-mac-subheadline text-foreground/90">
              {message.fromName || message.fromEmail}
            </span>
            <span className="min-w-0 truncate text-mac-subheadline text-muted-foreground">
              &lt;{message.fromEmail}&gt;
            </span>
          </div>
          <ContactSection label="收件人" contacts={to} />
          {cc.length > 0 ? <ContactSection label="抄送" contacts={cc} /> : null}
        </div>
      ) : null}
    </div>
  )
}
