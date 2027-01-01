import { ReflectMetadataProvider } from '@mikro-orm/core';
export default {
  entitiesTs: ['./src/entities'],
  metadataProvider: ReflectMetadataProvider,
};
