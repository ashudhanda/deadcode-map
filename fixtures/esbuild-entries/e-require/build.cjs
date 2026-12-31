const esbuild = require('esbuild');
esbuild.buildSync({ entryPoints: ['src/admin.js'], outfile: 'dist/out.js' });
