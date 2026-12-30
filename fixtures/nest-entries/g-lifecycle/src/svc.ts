import { Injectable } from '@nestjs/common';

@Injectable()
export class MyService {
  onModuleInit() {}

  onApplicationShutdown(signal: string) {}

  helper() { return 1; }
}
