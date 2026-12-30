import { Resolver, Query } from '@nestjs/graphql';

@Resolver()
export class CatsResolver {
  constructor(private x: any) {}

  @Query()
  cats() { return []; }

  helper() { return 1; }
}
