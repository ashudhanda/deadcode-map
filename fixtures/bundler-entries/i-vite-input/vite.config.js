import { resolve } from 'path';
export default { build: { rollupOptions: { input: { admin: resolve(__dirname, 'src/admin.js') } } } };
