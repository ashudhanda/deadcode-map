import { Injectable } from '@angular/core';
import { widgetUtil } from './internal-util';

@Injectable({ providedIn: 'root' })
export class WidgetService { label() { return widgetUtil(); } }
