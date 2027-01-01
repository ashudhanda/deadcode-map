import { DataSource } from 'typeorm';
export const AppDataSource = new DataSource({
  type: 'postgres', entities: [__dirname + '/entities/*.js'] });
