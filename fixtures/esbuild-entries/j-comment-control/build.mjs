import * as esbuild from 'esbuild';
// entryPoints: ['src/admin.js']
await esbuild.build({ entryPoints: ['src/index.js'], outdir: 'dist' });
