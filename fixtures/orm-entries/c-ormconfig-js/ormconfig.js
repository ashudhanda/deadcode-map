module.exports = { type: 'postgres',
  entities: ['src/entities/*.js'],
  migrations: ['db/migrate-data/*.js'],
  subscribers: ['src/subscribers/*.js'] };
