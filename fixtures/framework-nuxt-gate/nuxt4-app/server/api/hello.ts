import { dbPing } from '../utils/db'

export default defineEventHandler(() => {
  return { msg: formatServer(), db: dbPing() }
})
