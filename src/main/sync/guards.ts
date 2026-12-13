/**
 * 删除守卫：服务端 UID 列表不可信时（空列表、缺失过半、扫描不完整）拒绝批量删除。
 *
 * 背景：QQ 等服务器偶发返回不完整列表；如果直接按「本地有、服务器没有」删行，
 * 一次网络抖动就会清掉整箱邮件。守卫只做决策，不碰数据库。
 */

export type GuardReason = "incomplete" | "empty" | "mass"

export interface DeleteGuardInput {
  /** 当前 UID 体系下本地存活的邮件数（不含归档） */
  known: number
  /** 本地有、服务端本次没返回的数量 */
  missing: number
  /** 本次服务端实际返回的 UID 数 */
  serverCount: number
  /** 扫描是否完整结束（FETCH 中断/超时为 false） */
  observedComplete: boolean
}

export type DeleteGuardResult = { allowed: true } | { allowed: false; reason: GuardReason }

/** 少于这个数量不做「缺失过半」判断：小文件夹批量删除是正常操作。 */
export const MASS_ABSENCE_MIN = 20

export function guardDeletion(input: DeleteGuardInput): DeleteGuardResult {
  if (!input.observedComplete) return { allowed: false, reason: "incomplete" }
  if (input.known >= MASS_ABSENCE_MIN && input.serverCount === 0) {
    return { allowed: false, reason: "empty" }
  }
  if (input.known >= MASS_ABSENCE_MIN && input.missing > input.known / 2) {
    return { allowed: false, reason: "mass" }
  }
  return { allowed: true }
}
