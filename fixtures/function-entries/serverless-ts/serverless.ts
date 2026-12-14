import type { AWS } from '@serverless/typescript';
const helloHandler = 'src/hello.handler';
const config: AWS = {
  service: 'fixture-ts',
  provider: { name: 'aws', runtime: 'nodejs20.x' },
  custom: { handler: 'src/customonly.handler' },
  functions: {
    hello: { handler: helloHandler },
    other: { handler: 'src/other.handler' },
  },
};
export default config;
