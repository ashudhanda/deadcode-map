import * as esbuild from 'esbuild';
await esbuild.build({ absWorkingDir: 'src', entryPoints: ['admin.js'], outdir: '../dist' });
