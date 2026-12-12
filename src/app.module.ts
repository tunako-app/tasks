import { join } from 'node:path';
import { Module } from '@nestjs/common';
import { TunakoModule } from '@tunako/nest';
import { TaskCards } from './cards';
import { TasksModule } from './tasks.module';

@Module({
  imports: [
    TunakoModule.forRoot({
      app: 'tasks',
      migrationsDir: join(__dirname, '..', 'migrations'),
      cards: TaskCards,
    }),
    TasksModule,
  ],
})
export class AppModule {}
