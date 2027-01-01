import { TypeOrmModule } from '@nestjs/typeorm';
export const AppModule = TypeOrmModule.forRoot({
  type: 'postgres', entities: ['src/entities/*.js'] });
