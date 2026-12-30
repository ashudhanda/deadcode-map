import { Processor, Process } from '@nestjs/bull';

@Processor('audio')
export class AudioProcessor {
  constructor(private x: any) {}

  @Process()
  handle(job: any) {}
}
