import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { type AuthUser, CurrentUser } from '@tunako/nest';
import { Access } from '../access';
import { TemplatesService } from './templates.service';

@Controller('templates')
export class TemplatesController {
  constructor(
    private readonly templates: TemplatesService,
    private readonly access: Access,
  ) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query('purpose') purpose?: string) {
    return this.templates.list(this.access.lens(user), purpose);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.templates.create(this.access.lens(user), body);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.templates.get(this.access.lens(user), id);
  }

  @Put(':id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.templates.update(this.access.lens(user), id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.templates.remove(this.access.lens(user), id);
  }

  @Post(':id/preview')
  @HttpCode(200)
  preview(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.templates.preview(this.access.lens(user), id, body);
  }
}
