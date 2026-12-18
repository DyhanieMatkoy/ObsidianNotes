import { reactive } from 'vue'
export const activity = reactive({ count: 0 })
export async function withActivity(action) {
  activity.count++
  try { return await action() } finally { activity.count-- }
}
