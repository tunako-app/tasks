import {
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
} from '@nestjs/common';
import { type AuthUser, CurrentUser } from '@tunako/nest';
import { Access } from '../access';
import { bearer } from '../tasks/tasks.controller';
import { ProjectParts } from './parts.service';
import { ProjectsService } from './projects.service';

@Controller()
export class ProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly parts: ProjectParts,
    private readonly access: Access,
  ) {}

  @Get('projects')
  list(
    @CurrentUser() user: AuthUser,
    @Query() q: { status?: string; kind?: string; q?: string; limit?: string; cursor?: string },
  ) {
    return this.projects.list(this.access.lens(user), q);
  }

  @Post('projects')
  create(@CurrentUser() user: AuthUser, @Body() body: unknown, @Headers('authorization') auth?: string) {
    return this.projects.create(this.access.lens(user), body, bearer(auth));
  }

  @Get('projects/:id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.projects.get(this.access.lens(user), id);
  }

  @Patch('projects/:id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.projects.update(this.access.lens(user), id, body);
  }

  @Delete('projects/:id')
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.projects.remove(this.access.lens(user), id);
  }

  @Post('projects/:id/archive')
  @HttpCode(200)
  archive(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.projects.archive(this.access.lens(user), id);
  }

  @Delete('projects/:id/archive')
  unarchive(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.projects.unarchive(this.access.lens(user), id);
  }

  @Post('projects/:id/duplicate')
  duplicate(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.projects.duplicate(this.access.lens(user), id, body ?? {});
  }

  @Get('projects/:id/members')
  members(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.parts.members(this.access.lens(user), id);
  }

  @Put('projects/:id/members')
  setMembers(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.parts.setMembers(this.access.lens(user), id, body);
  }

  @Get('projects/:id/sections')
  sections(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.parts.sections(this.access.lens(user), id);
  }

  @Post('projects/:id/sections')
  createSection(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.parts.createSection(this.access.lens(user), id, body);
  }

  @Patch('sections/:id')
  updateSection(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.parts.updateSection(this.access.lens(user), id, body);
  }

  @Delete('sections/:id')
  @HttpCode(204)
  async deleteSection(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('moveTo') moveTo?: string,
  ) {
    await this.parts.deleteSection(this.access.lens(user), id, moveTo);
  }

  @Get('projects/:id/labels')
  labels(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.parts.labels(this.access.lens(user), id);
  }

  @Post('projects/:id/labels')
  createLabel(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.parts.createLabel(this.access.lens(user), id, body);
  }

  @Patch('labels/:id')
  updateLabel(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.parts.updateLabel(this.access.lens(user), id, body);
  }

  @Delete('labels/:id')
  @HttpCode(204)
  async deleteLabel(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.parts.deleteLabel(this.access.lens(user), id);
  }
}
