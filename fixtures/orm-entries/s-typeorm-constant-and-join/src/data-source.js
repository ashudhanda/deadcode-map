import { DataSource } from 'typeorm';
import path from 'path';
const ENTITY_GLOB = 'entities/*.js';
export const AppDataSource = new DataSource({
  type: 'postgres',
  entities: [path.join(__dirname, ENTITY_GLOB)],
});
