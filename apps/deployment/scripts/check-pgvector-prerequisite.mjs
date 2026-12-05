import { MikroORM } from '@mikro-orm/core';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';

let orm;

try {
  orm = await MikroORM.init({
    clientUrl: process.env.DATABASE_URL,
    driver: PostgreSqlDriver,
    entities: [],
    discovery: { warnWhenNoEntities: false },
    debug: false,
  });

  const [{ available, installed }] = await orm.em.execute(`
    select
      exists(select 1 from pg_available_extensions where name = 'vector') as available,
      exists(select 1 from pg_extension where extname = 'vector') as installed
  `);

  if (!available) throw new Error('pgvector is unavailable on the service database server');
  if (!installed) {
    const em = orm.em.fork();
    await em.begin();
    try {
      await em.execute('create extension if not exists vector');
    }
    finally {
      await em.rollback();
    }
  }

  process.stdout.write('Service database pgvector prerequisite is ready.\n');
}
catch {
  process.stderr.write('Service database is not ready for the pgvector migration. Install pgvector and grant the migration role permission to create the extension.\n');
  process.exitCode = 1;
}
finally {
  if (orm) {
    try {
      await orm.close(true);
    }
    catch {
      process.exitCode = 1;
    }
  }
}
