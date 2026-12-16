import {
  addComponent,
  addComponentsDir,
  addImports,
  addPlugin,
  addServerImportsDir,
  createResolver,
  defineNuxtModule,
} from '@nuxt/kit'

export default defineNuxtModule({
  setup(_options, _nuxt) {
    const { resolve } = createResolver(import.meta.url)
    addPlugin(resolve('./runtime/plugin'))
    addImports({
      name: 'usePkgThing',
      from: resolve('./runtime/composables/usePkgThing'),
    })
    addImports({
      name: 'usePkgUnused',
      from: resolve('./runtime/composables/usePkgUnused'),
    })
    addComponent({
      name: 'PkgCard',
      filePath: resolve('./runtime/components/PkgCard.vue'),
    })
    addComponentsDir({
      path: resolve('./runtime/components'),
    })
    addServerImportsDir(resolve('./runtime/server/utils'))
  },
})
