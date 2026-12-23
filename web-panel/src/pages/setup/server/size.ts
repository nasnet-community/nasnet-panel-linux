import { formatBytes } from "@/lib/utils"

/** "48.4 GB", isolated: Persian text would put the unit before the number. */
export const size = (bytes: number) => `\u2066${formatBytes(bytes, 1)}\u2069`
