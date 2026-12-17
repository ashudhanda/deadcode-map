import { Component } from '@angular/core';
import { LiveService } from './live.service';

@Component({ selector: 'app-root', standalone: true, template: '<p>hi</p>' })
export class AppComponent {
  constructor(private live: LiveService) {}
  title = this.live.name();
}
