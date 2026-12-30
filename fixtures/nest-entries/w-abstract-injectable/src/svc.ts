import { Injectable } from '@nestjs/common';

@Injectable()
export abstract class BaseService {
  constructor(private x: any) {}

  abstract run(): void;

  helper() { return 1; }
}
