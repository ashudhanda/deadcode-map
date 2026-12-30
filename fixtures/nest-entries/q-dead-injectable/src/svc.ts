import { Injectable } from '@nestjs/common';

@Injectable()
export class DeadService {
  constructor(private x: any) {}

  helper() { return 1; }
}
