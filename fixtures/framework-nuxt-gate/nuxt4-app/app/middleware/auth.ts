import { checkAuth } from '../lib/auth-check'
import { explicitOnly } from '#imports'

export default defineNuxtRouteMiddleware(() => {
  if (!checkAuth()) return navigateTo('/login')
  return explicitOnly()
})

export function deadMiddlewareHelper() {
  return 'planted dead export inside a gated file: KEEP by design'
}
