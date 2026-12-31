import * as esbuild from 'esbuild';
await esbuild.build({ entryPoints: ['src/index.js'], outfile: 'src/admin.js' });
