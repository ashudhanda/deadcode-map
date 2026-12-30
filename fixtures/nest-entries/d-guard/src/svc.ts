import { Injectable, CanActivate } from '@nestjs/common';

@Injectable()
export class MyGuard implements CanActivate {
  canActivate(ctx: any) { return true; }
}
