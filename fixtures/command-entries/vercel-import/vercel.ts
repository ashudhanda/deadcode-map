import { shared, INSTALL } from './shared/config';
export const config = {
  ...shared,
  installCommand: INSTALL,
  devCommand: 'node local-dev.js',
};
