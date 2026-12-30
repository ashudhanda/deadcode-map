import { Injectable, PipeTransform } from '@nestjs/common';

@Injectable()
export class MyPipe implements PipeTransform {
  constructor(private x: any) {}

  transform(value: any) { return value; }

  helper() { return 1; }
}
