import { Catch, ExceptionFilter } from '@nestjs/common';

@Catch()
export class MyFilter implements ExceptionFilter {
  constructor(private x: any) {}

  catch(exception: any, host: any) {}
}
