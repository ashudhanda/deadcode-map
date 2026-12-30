import { Module } from '@nestjs/common';

@Module({ controllers: [] })
export class AppModule {
  constructor(private x: any) {}

  configure(consumer: any) {}
}
