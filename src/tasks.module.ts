import { Module } from '@nestjs/common';
import { Access } from './access';
import { AdminController } from './admin/admin.controller';
import { SettingsService } from './admin/settings.service';
import { Clock } from './clock';
import { Emit } from './emit';
import { Jobs } from './jobs';
import { InboundConsumers } from './lifecycle/consumers';
import { HandoverService } from './lifecycle/handover.service';
import { LifecycleService } from './lifecycle/lifecycle.service';
import { Peers } from './peers';
import { ProjectLinks } from './projects/links.service';
import { ProjectParts } from './projects/parts.service';
import { ProjectsController } from './projects/projects.controller';
import { ProjectsService } from './projects/projects.service';
import { CommentsService } from './tasks/comments.service';
import { TaskParts } from './tasks/parts.service';
import { QuickAddService } from './tasks/quickadd.service';
import { SearchService } from './tasks/search.service';
import { TasksController } from './tasks/tasks.controller';
import { TasksService } from './tasks/tasks.service';
import { TemplatesController } from './templates/templates.controller';
import { TemplatesService } from './templates/templates.service';
import { TodoService } from './todo.service';
import { Urns } from './urns';
import { ViewsController } from './views/views.controller';
import { ViewsService } from './views/views.service';

@Module({
  controllers: [AdminController, ProjectsController, TasksController, TemplatesController, ViewsController],
  providers: [
    Clock,
    Urns,
    Peers,
    Access,
    Emit,
    SettingsService,
    TasksService,
    TaskParts,
    CommentsService,
    SearchService,
    QuickAddService,
    TemplatesService,
    ProjectLinks,
    ProjectsService,
    ProjectParts,
    ViewsService,
    HandoverService,
    LifecycleService,
    TodoService,
    InboundConsumers,
    Jobs,
  ],
  exports: [Clock, Jobs, Access, InboundConsumers],
})
export class TasksModule {}
