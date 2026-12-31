import * as esbuild from 'esbuild';
await esbuild.build({ entryPoints: ['src/admin.js'], bundle: true, outfile: 'dist/out.js' });
