import { Controller, Get, UseGuards, HttpCode } from '@nestjs/common';

@Controller('cats')
@UseGuards()
export class CatsController {
  @Get()
  @HttpCode(200)
  findAll() { return []; }
}
