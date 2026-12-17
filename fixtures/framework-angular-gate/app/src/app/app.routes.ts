export const routes = [
  { path: 'lazy', loadComponent: () => import('./lazy.component').then((m) => m.LazyComponent) },
];
