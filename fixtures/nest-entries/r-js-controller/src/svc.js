import { Controller, Get } from '@nestjs/common';

@Controller('cats')
export class CatsController {
  constructor(svc) { this.svc = svc; }

  @Get()
  findAll() { return []; }

  helper() { return 1; }
}
