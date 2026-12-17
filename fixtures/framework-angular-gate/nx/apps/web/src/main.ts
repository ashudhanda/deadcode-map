import { bootstrapApplication } from '@angular/platform-browser';
import { AppComponent } from './app/app.component';
import { environment } from './environments/environment';

if (environment.production) { console.log('prod'); }
bootstrapApplication(AppComponent).catch((err) => console.error(err));
