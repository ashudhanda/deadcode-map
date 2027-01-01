import type { DataSourceOptions } from 'typeorm';
export const options: DataSourceOptions = {
  type: 'postgres', entities: ['src/entities/*.js'] };
