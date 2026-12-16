import { dbPing } from '../utils/db'

const helpers = {
  memberOnly() {
    return 'a local member, not the auto-imported server util'
  },
}

export default defineEventHandler(() => {
  const result: ApiResult = { ok: true }
  return { msg: formatServer(), db: dbPing(), member: helpers.memberOnly(), app: appOnlyUtil(), shared: sharedFormat(), ok: result.ok }
})
