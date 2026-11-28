/**
 * Formats in-memory companion session duration into warm Chinese copy.
 * Examples:
 *   42    -> "已陪伴你 42 秒"
 *   125   -> "已陪伴你 2 分钟"
 *   6120  -> "已陪伴你 1 小时 42 分钟"
 */
export function formatCompanionDuration(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  if (secs < 60) {
    return `已陪伴你 ${secs} 秒`;
  }

  const totalMinutes = Math.floor(secs / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (hours <= 0) {
    return `已陪伴你 ${minutes} 分钟`;
  }
  if (minutes === 0) {
    return `已陪伴你 ${hours} 小时`;
  }
  return `已陪伴你 ${hours} 小时 ${minutes} 分钟`;
}
