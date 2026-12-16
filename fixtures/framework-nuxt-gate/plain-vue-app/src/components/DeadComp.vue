<script setup lang="ts">
import { deadOnlyHelper } from '../lib/dead-only'

const label = deadOnlyHelper()
</script>

<template>
  <aside>{{ label }}</aside>
</template>
