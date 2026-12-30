import { Injectable, NestInterceptor } from '@nestjs/common';

@Injectable()
export class MyInterceptor implements NestInterceptor {
  intercept(ctx: any, next: any) { return next.handle(); }
}
