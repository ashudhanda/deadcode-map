import {
  addComponent,
  addComponentsDir,
  addImports,
  addImportsDir,
  addPlugin,
  addRouteMiddleware,
  addServerHandler,
  addServerImportsDir,
  createResolver,
  defineNuxtModule,
} from '@nuxt/kit'

export default defineNuxtModule({
  setup(_options, _nuxt) {
    const resolver = createResolver(import.meta.url)
    addPlugin(resolver.resolve('./runtime/plugin'))
    addServerHandler({
      route: '/api/_my-mod/hello',
      handler: resolver.resolve('./runtime/server/api/mod-hello'),
    })
    addRouteMiddleware({
      name: 'mod-auth',
      path: resolver.resolve('./runtime/middleware/mod-auth'),
      global: true,
    })
    addImports({
      name: 'useModThing',
      as: 'useModAlias',
      from: resolver.resolve('./runtime/composables/useModThing'),
    })
    addImportsDir(resolver.resolve('./runtime/composables'))
    addComponent({
      name: 'ModWidget',
      filePath: resolver.resolve('./runtime/components/ModWidget.vue'),
    })
    addComponentsDir({
      path: resolver.resolve('./runtime/widgets'),
    })
    addServerImportsDir(resolver.resolve('./runtime/server/utils'))
    // addPlugin(resolver.resolve('./runtime/comment-only'))
  },
})
