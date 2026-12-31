import * as esbuild from 'esbuild';
await esbuild.build({ entryPoints: ['src/admin.js'], outdir: 'dist' });
