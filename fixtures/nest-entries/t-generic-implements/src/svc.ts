import { PipeTransform } from '@nestjs/common';

export class MyPipe implements PipeTransform<string, number> {
  constructor(private x: any) {}

  transform(value: string) { return value.length; }
}
