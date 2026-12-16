<script setup lang="ts">
const counter = useCounter()
const flag = useFlag()
const theme = useTheme()
const nested = useNested()
</script>

<template>
  <div>
    <my-button />
    <LazyBaseCard />
    <StatBadge />
    <p>{{ counter.count }} {{ flag }} {{ theme }} {{ nested }} {{ formatPrice(5) }}</p>
    <NuxtPage />
  </div>
</template>
