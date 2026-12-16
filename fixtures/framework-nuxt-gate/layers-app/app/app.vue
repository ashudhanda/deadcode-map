<script setup lang="ts">
import { themeUtil } from '#layers/theme/utils/theme-util'

const theme = useTheme()
const formatted = formatTheme(' theme ')
const aliased = useModAlias()
const modDir = useModDir()
const pkg = usePkgThing()
const noCfg = useNoconfig()
const t = themeUtil()
</script>

<template>
  <div>
    <ThemeCard />
    <SharedBadge />
    <ModWidget />
    <ModCard />
    <PkgCard />
    <PkgDirCard />
  </div>
</template>
