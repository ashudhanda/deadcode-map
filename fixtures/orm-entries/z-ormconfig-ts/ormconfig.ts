import { DataSource } from 'typeorm';
export const AppDataSource = new DataSource({
  type: 'postgres', entities: ['src/entities/*.js'] });
