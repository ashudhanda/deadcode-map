<script setup lang="ts">
import LiveComp from './components/LiveComp.vue'
import { liveHelper, deadImport } from './lib/helpers'

const label = liveHelper()
</script>

<template>
  <main>{{ label }}<LiveComp /></main>
</template>
