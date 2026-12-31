import * as esbuild from 'esbuild';
await esbuild.build({ entryPoints: ['src/admin'], outdir: 'dist' });
