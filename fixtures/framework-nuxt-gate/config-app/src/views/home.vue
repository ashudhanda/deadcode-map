<script setup lang="ts">
import { aliasHelper } from 'lib/alias-helper'

const label = aliasHelper()
</script>

<template>
  <p>{{ label }}</p>
</template>
