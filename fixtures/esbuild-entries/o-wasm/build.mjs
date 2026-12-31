import * as esbuild from 'esbuild-wasm';
await esbuild.build({ entryPoints: ['src/admin.js'], outdir: 'dist' });
