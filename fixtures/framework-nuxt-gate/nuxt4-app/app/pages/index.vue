<script setup lang="ts">
import { pageHelper, unusedPageImport } from '../lib/page-helper'
import { aliasUtil } from '~/lib/alias-util'

definePageMeta({ middleware: 'auth' })
const label = pageHelper()
const alias = aliasUtil()
</script>

<template>
  <h1>{{ label }} {{ alias }}</h1>
</template>
