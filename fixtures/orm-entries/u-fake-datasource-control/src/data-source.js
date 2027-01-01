class DataSource { constructor(o) { this.o = o; } }
export const AppDataSource = new DataSource({
  type: 'postgres', entities: ['src/entities/*.js'] });
