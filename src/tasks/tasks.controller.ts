import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { type AuthUser, CurrentUser } from '@tunako/nest';
import type { Response } from 'express';
import { Access } from '../access';
import { asBody, bad, bool, num, oneOf, str } from '../util';
import { CommentsService } from './comments.service';
import { parseCreate, parsePatch } from './input';
import { TaskParts } from './parts.service';
import { QuickAddService } from './quickadd.service';
import { SearchService } from './search.service';
import { type ListQuery, TasksService } from './tasks.service';

export const bearer = (authorization?: string): string | undefined =>
  authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : undefined;

const text = (body: unknown): string => {
  const t = str(asBody(body), 'text', true) as string;
  if (t.length > 10000) bad('text is at most 10000 characters');
  return t;
};

@Controller()
export class TasksController {
  constructor(
    private readonly tasks: TasksService,
    private readonly parts: TaskParts,
    private readonly comments: CommentsService,
    private readonly search: SearchService,
    private readonly quickAdd: QuickAddService,
    private readonly access: Access,
  ) {}

  // ---- lists ----

  @Get('my/tasks')
  mine(
    @CurrentUser() user: AuthUser,
    @Query() q: { source?: string | string[]; projectId?: string; includeWatching?: string },
  ) {
    return this.tasks.mine(this.access.lens(user), q);
  }

  @Get('tasks')
  list(@CurrentUser() user: AuthUser, @Query() q: ListQuery) {
    return this.tasks.list(this.access.lens(user), q);
  }

  @Post('tasks')
  async create(
    @CurrentUser() user: AuthUser,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
    @Headers('authorization') auth?: string,
  ) {
    const { created, task } = await this.tasks.create(
      this.access.lens(user),
      parseCreate(body),
      bearer(auth),
    );
    res.status(created ? 201 : 200);
    return task;
  }

  @Post('tasks/batch')
  async batch(@CurrentUser() user: AuthUser, @Body() body: unknown, @Headers('authorization') auth?: string) {
    const list = asBody(body).tasks;
    if (!Array.isArray(list) || list.length < 1 || list.length > 100) bad('tasks holds 1 to 100 tasks');
    const inputs = (list as unknown[]).map((t, i) => {
      try {
        return parseCreate(t);
      } catch (err) {
        if (err instanceof BadRequestException)
          bad(`tasks[${i}]: ${(err.getResponse() as { message?: string }).message}`);
        throw err;
      }
    });
    return this.tasks.createBatch(this.access.lens(user), inputs, bearer(auth));
  }

  @Post('tasks/parse')
  @HttpCode(200)
  parse(@CurrentUser() user: AuthUser, @Body() body: unknown, @Headers('authorization') auth?: string) {
    const b = asBody(body);
    const t = str(b, 'text', true) as string;
    if (t.length > 500) bad('text is at most 500 characters');
    return this.quickAdd.parse(
      this.access.lens(user),
      { text: t, timezone: str(b, 'timezone') },
      bearer(auth),
    );
  }

  // ---- one task ----

  @Get('tasks/:id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.tasks.detail(this.access.lens(user), id);
  }

  @Patch('tasks/:id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.tasks.update(this.access.lens(user), id, parsePatch(body));
  }

  @Delete('tasks/:id')
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.tasks.remove(this.access.lens(user), id);
  }

  @Post('tasks/:id/complete')
  @HttpCode(200)
  complete(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.tasks.complete(this.access.lens(user), id);
  }

  @Post('tasks/:id/reopen')
  @HttpCode(200)
  reopen(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.tasks.reopen(this.access.lens(user), id);
  }

  // ---- what hangs on a task ----

  @Put('tasks/:id/watchers/:userId')
  @HttpCode(204)
  async addWatcher(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('userId') userId: string) {
    await this.parts.addWatcher(this.access.lens(user), id, userId);
  }

  @Delete('tasks/:id/watchers/:userId')
  @HttpCode(204)
  async removeWatcher(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('userId') userId: string,
  ) {
    await this.parts.removeWatcher(this.access.lens(user), id, userId);
  }

  @Post('tasks/:id/checklist')
  addItem(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    const b = asBody(body);
    const t = str(b, 'text', true) as string;
    if (t.length > 300) bad('text is at most 300 characters');
    return this.parts.addItem(this.access.lens(user), id, t, num(b, 'position'));
  }

  @Patch('checklist-items/:id')
  patchItem(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    const b = asBody(body);
    const t = str(b, 'text');
    if (t !== undefined && (t === '' || t.length > 300)) bad('text has 1 to 300 characters');
    return this.parts.patchItem(this.access.lens(user), id, {
      text: t,
      done: bool(b, 'done'),
      position: num(b, 'position'),
    });
  }

  @Delete('checklist-items/:id')
  @HttpCode(204)
  async removeItem(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.parts.removeItem(this.access.lens(user), id);
  }

  @Post('tasks/:id/attachments')
  attach(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.parts.attach(this.access.lens(user), id, str(asBody(body), 'fileUrn', true) as string);
  }

  @Delete('tasks/:id/attachments/:attachmentId')
  @HttpCode(204)
  async detach(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('attachmentId') attachmentId: string,
  ) {
    await this.parts.detach(this.access.lens(user), id, attachmentId);
  }

  @Post('tasks/:id/links')
  addLink(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('authorization') auth?: string,
  ) {
    const b = asBody(body);
    const rel = oneOf(b, 'rel', ['related', 'source', 'document'] as const) ?? 'related';
    return this.parts.addLink(this.access.lens(user), id, str(b, 'urn', true) as string, rel, bearer(auth));
  }

  @Delete('tasks/:id/links/:linkId')
  @HttpCode(204)
  async removeLink(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('linkId') linkId: string) {
    await this.parts.removeLink(this.access.lens(user), id, linkId);
  }

  // ---- comments and activity ----

  @Get('tasks/:id/comments')
  listComments(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query() q: { limit?: string; cursor?: string },
    @Headers('authorization') auth?: string,
  ) {
    return this.comments.list(this.access.lens(user), id, q, bearer(auth));
  }

  @Post('tasks/:id/comments')
  addComment(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('authorization') auth?: string,
  ) {
    return this.comments.add(this.access.lens(user), id, text(body), bearer(auth));
  }

  @Patch('tasks/:id/comments/:commentId')
  editComment(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('commentId') commentId: string,
    @Body() body: unknown,
    @Headers('authorization') auth?: string,
  ) {
    return this.comments.edit(this.access.lens(user), id, commentId, text(body), bearer(auth));
  }

  @Delete('tasks/:id/comments/:commentId')
  @HttpCode(204)
  async deleteComment(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('commentId') commentId: string,
    @Headers('authorization') auth?: string,
  ) {
    await this.comments.remove(this.access.lens(user), id, commentId, bearer(auth));
  }

  @Get('tasks/:id/activity')
  activity(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query() q: { limit?: string; cursor?: string },
  ) {
    return this.parts.activity(this.access.lens(user), id, q);
  }

  // ---- search ----

  @Get('search')
  find(@CurrentUser() user: AuthUser, @Query() q: { q?: string; archived?: string; limit?: string }) {
    if (!q.q?.trim()) bad('q is required');
    return this.search.search(this.access.lens(user), {
      q: q.q as string,
      archived: q.archived,
      limit: q.limit,
    });
  }
}
