import { dbPing } from '../utils/db'

const helpers = {
  memberOnly() {
    return 'a local member, not the auto-imported server util'
  },
}

export default defineEventHandler(() => {
  return { msg: formatServer(), db: dbPing(), member: helpers.memberOnly(), app: appOnlyUtil() }
})
