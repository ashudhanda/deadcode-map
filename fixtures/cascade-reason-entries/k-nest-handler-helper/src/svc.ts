import { Controller, Get } from '@nestjs/common';
@Controller('c')
export class C {
  @Get()
  findAll() { return this.helper(); }
  helper() { return 1; }
}
