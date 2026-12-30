import { Controller, Get } from '@nestjs/common';

@Controller('cats')
export class CatsController {
  constructor(private svc: any) {}

  @Get()
  findAll() { return []; }

  helper() { return 1; }
}
