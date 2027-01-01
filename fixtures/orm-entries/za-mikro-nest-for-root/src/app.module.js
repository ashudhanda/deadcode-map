import { MikroOrmModule } from '@mikro-orm/nestjs';
export const AppModule = MikroOrmModule.forRoot({
  entitiesTs: ['./src/entities'] });
