export default defineEventHandler(() => {
  return serverTheme() + modServerUtil() + pkgServerUtil()
})
