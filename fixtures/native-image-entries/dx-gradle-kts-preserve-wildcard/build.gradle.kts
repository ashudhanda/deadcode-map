plugins { java; id("org.graalvm.buildtools.native") }
graalvmNative { binaries { named("main") { buildArgs.addAll("-H:Preserve=package=com.example.*") } } }
