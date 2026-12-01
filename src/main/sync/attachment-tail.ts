/**
 * 个别 Exchange/网关在最后一段数据发完后不结束 FETCH 响应，imapflow 会一直等。
 * 这里判断「数据已经收全、只是流没结束」是否成立：
 *
 * - `total` 必须已知（附件大小），否则无法确认完整性；
 * - 已收字节不能超过 `total`：超过说明 total 估小了，可能还有数据，别提前收尾；
 * - 允许 total 略大于已收字节（≤4）：BODYSTRUCTURE 的解码尺寸是估算值，
 *   base64 的 padding 与取整会差 1–2 字节；
 * - 必须真的安静了一段时间，排除窗口之间的正常等待。
 *
 * 只有成立时才主动 end 流；否则继续等 watchdog 判定 stalled 后重试。
 */
export function shouldFinalizeCompletePayload(
  lastBytes: number,
  total: number | null,
  idleMs: number
): boolean {
  if (total === null || total <= 0) return false
  const remaining = total - lastBytes
  return remaining >= 0 && remaining <= 4 && idleMs > 5_000
}
