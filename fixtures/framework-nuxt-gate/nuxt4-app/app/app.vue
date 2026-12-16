<script setup lang="ts">
const counter = useCounter()
const flag = useFlag()
const theme = useTheme()
const nested = useNested()
const extra = useExtra()
</script>

<template>
  <div>
    <my-button />
    <LazyBaseCard />
    <StatBadge />
    <p>{{ counter.count }} {{ flag }} {{ theme }} {{ nested }} {{ extra }} {{ formatPrice(5) }}</p>
    <NuxtPage />
  </div>
</template>
