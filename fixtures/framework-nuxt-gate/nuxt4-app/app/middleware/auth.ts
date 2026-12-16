import { checkAuth } from '../lib/auth-check'

export default defineNuxtRouteMiddleware(() => {
  if (!checkAuth()) return navigateTo('/login')
})

export function deadMiddlewareHelper() {
  return 'planted dead export inside a gated file: KEEP by design'
}
