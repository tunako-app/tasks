import { Body, Controller, Get, Headers, Post, Put, Query } from '@nestjs/common';
import { type AuthUser, CurrentUser } from '@tunako/nest';
import { Access } from '../access';
import { langOf } from '../i18n';
import { HandoverService } from '../lifecycle/handover.service';
import { TodoService } from '../todo.service';
import { asBody, bad, str } from '../util';
import { SettingsService } from './settings.service';

@Controller()
export class AdminController {
  constructor(
    private readonly settings: SettingsService,
    private readonly handovers: HandoverService,
    private readonly todo: TodoService,
    private readonly access: Access,
  ) {}

  @Get('config')
  config(@CurrentUser() user: AuthUser) {
    return this.settings.config(this.access.lens(user));
  }

  @Get('todo')
  todoList(
    @CurrentUser() user: AuthUser,
    @Headers('accept-language') lang?: string,
    @Query('limit') limit?: string,
  ) {
    const n = Math.min(100, Math.max(1, Number(limit ?? 20) || 20));
    return this.todo.list(user, langOf(lang), n);
  }

  @Get('admin/settings')
  async getSettings(@CurrentUser() user: AuthUser) {
    this.settings.requireAdmin(this.access.lens(user));
    return this.settings.get();
  }

  @Put('admin/settings')
  putSettings(@CurrentUser() user: AuthUser, @Body() body: unknown, @Query('dryRun') dryRun?: string) {
    return this.settings.put(this.access.lens(user), body, dryRun === 'true');
  }

  @Get('admin/handovers')
  listHandovers(@CurrentUser() user: AuthUser, @Query() q: { limit?: string; cursor?: string }) {
    return this.handovers.list(this.access.lens(user), q);
  }

  @Post('admin/handovers')
  createHandover(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const b = asBody(body);
    const ids = b.taskIds;
    if (ids !== undefined && (!Array.isArray(ids) || ids.some((i) => typeof i !== 'string')))
      bad('taskIds is a list of ids');
    return this.handovers.create(this.access.lens(user), {
      fromUserId: str(b, 'fromUserId', true) as string,
      toUserId: str(b, 'toUserId', true) as string,
      taskIds: ids as string[] | undefined,
    });
  }

  @Get('admin/audit')
  audit(
    @CurrentUser() user: AuthUser,
    @Query() q: {
      type?: string;
      actorId?: string;
      from?: string;
      to?: string;
      limit?: string;
      cursor?: string;
    },
  ) {
    return this.settings.audit(this.access.lens(user), q);
  }
}
