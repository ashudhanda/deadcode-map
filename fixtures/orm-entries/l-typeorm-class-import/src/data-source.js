import { DataSource } from 'typeorm';
import { User } from './entities/user.js';
export const AppDataSource = new DataSource({
  type: 'postgres', entities: [User] });
