import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { Db, Outbox } from '@tunako/nest';
import { Access, Effects, type Lens, type Member } from '../access';
import { UUID } from '../model';
import { Urns } from '../urns';
import { asBody, bad, newId, num, oneOf, str } from '../util';
import { ProjectsService } from './projects.service';

const COLOR = /^#[0-9a-fA-F]{6}$/;

/** Roles, sections and labels of a project. */
@Injectable()
export class ProjectParts {
  constructor(
    private readonly db: Db,
    private readonly outbox: Outbox,
    private readonly access: Access,
    private readonly projects: ProjectsService,
    private readonly urns: Urns,
  ) {}

  // ---- members ----

  async members(lens: Lens, projectId: string) {
    await this.projects.viewable(lens, projectId);
    const { rows } = await this.db.query<{
      subject_type: 'user' | 'team';
      subject_id: string;
      role: string;
      name: string | null;
    }>(
      `SELECT m.subject_type, m.subject_id, m.role, coalesce(u.name, t.name) AS name
       FROM project_members m
       LEFT JOIN directory_users u ON m.subject_type = 'user' AND u.user_id = m.subject_id
       LEFT JOIN directory_teams t ON m.subject_type = 'team' AND t.team_id = m.subject_id
       WHERE m.project_id = $1 ORDER BY array_position(ARRAY['owner','editor','reader'], m.role), m.subject_id`,
      [projectId],
    );
    return rows.map((r) => ({
      subjectType: r.subject_type,
      subjectId: r.subject_id,
      role: r.role,
      ...(r.name ? { name: r.name } : {}),
    }));
  }

  async setMembers(lens: Lens, projectId: string, raw: unknown) {
    const p = await this.projects.forChange(lens, projectId, 'owner');
    if (!Array.isArray(raw)) bad('the members are a list');
    const next: Member[] = [];
    for (const x of raw as unknown[]) {
      const m = asBody(x);
      const member: Member = {
        subjectType: oneOf(m, 'subjectType', ['user', 'team'] as const, true) as 'user' | 'team',
        subjectId: str(m, 'subjectId', true) as string,
        role: oneOf(m, 'role', ['owner', 'editor', 'reader'] as const, true) as Member['role'],
      };
      if (next.some((n) => n.subjectType === member.subjectType && n.subjectId === member.subjectId))
        bad('a person or group is listed twice');
      next.push(member);
    }
    if (!next.some((m) => m.role === 'owner')) bad('at least one owner must remain');
    if (p.kind === 'personal') bad('a personal list has no members');
    const before = await this.projects.membersOf(this.db, projectId);
    const key = (m: Member) => `${m.subjectType}:${m.subjectId}:${m.role}`;
    const fx = new Effects();
    for (const m of before.filter((b) => !next.some((n) => key(n) === key(b))))
      fx.remove.push(this.access.memberTuple(projectId, m));
    for (const m of next.filter((n) => !before.some((b) => key(b) === key(n))))
      fx.write.push(this.access.memberTuple(projectId, m));
    await this.db.tx(async (tx) => {
      await tx.query('DELETE FROM project_members WHERE project_id = $1', [projectId]);
      for (const m of next)
        await tx.query(
          'INSERT INTO project_members (project_id, subject_type, subject_id, role) VALUES ($1,$2,$3,$4)',
          [projectId, m.subjectType, m.subjectId, m.role],
        );
      const owner = next.find((m) => m.role === 'owner' && m.subjectType === 'user');
      if (owner)
        await tx.query('UPDATE projects SET owner_id = $2, updated_at = now() WHERE id = $1', [
          projectId,
          owner.subjectId,
        ]);
      const urn = this.urns.project(projectId);
      await this.outbox.add(
        tx,
        'app.tunako.tasks.project.members.changed',
        urn,
        {
          projectUrn: urn,
          grants: this.projects.grantsOf(next, p.visible_to_all),
          previousGrants: this.projects.grantsOf(before, p.visible_to_all),
          refs: [],
        },
        lens.userId,
      );
    });
    await this.access.apply(fx);
    lens.refresh();
    return this.members(lens, projectId);
  }

  // ---- sections ----

  async sections(lens: Lens, projectId: string) {
    await this.projects.viewable(lens, projectId);
    const { rows } = await this.db.query<{
      id: string;
      project_id: string;
      name: string;
      position: number;
      task_count: string;
      done_count: string;
    }>(
      `SELECT s.id, s.project_id, s.name, s.position,
         (SELECT count(*) FROM tasks t WHERE t.section_id = s.id AND t.parent_id IS NULL) AS task_count,
         (SELECT count(*) FROM tasks t WHERE t.section_id = s.id AND t.parent_id IS NULL AND t.status = 'done') AS done_count
       FROM sections s WHERE s.project_id = $1 ORDER BY s.position, s.name`,
      [projectId],
    );
    return rows.map((s) => ({
      id: s.id,
      projectId: s.project_id,
      name: s.name,
      position: s.position,
      taskCount: Number(s.task_count),
      doneCount: Number(s.done_count),
    }));
  }

  private async section(lens: Lens, id: string) {
    const { rows } = UUID.test(id)
      ? await this.db.query<{ id: string; project_id: string; name: string; position: number }>(
          'SELECT * FROM sections WHERE id = $1',
          [id],
        )
      : { rows: [] };
    if (!rows[0]) throw new ForbiddenException('not allowed');
    await this.projects.forChange(lens, rows[0].project_id, 'editor');
    return rows[0];
  }

  async createSection(lens: Lens, projectId: string, raw: unknown) {
    await this.projects.forChange(lens, projectId, 'editor');
    const b = asBody(raw);
    const name = str(b, 'name', true) as string;
    if (name.length > 120) bad('name is at most 120 characters');
    const { rows } = await this.db.query<{ n: number }>(
      'SELECT coalesce(max(position), -1) + 1 AS n FROM sections WHERE project_id = $1',
      [projectId],
    );
    const position = Math.min(num(b, 'position') ?? rows[0].n, rows[0].n);
    const id = newId();
    await this.db.tx(async (tx) => {
      await tx.query('UPDATE sections SET position = position + 1 WHERE project_id = $1 AND position >= $2', [
        projectId,
        position,
      ]);
      await tx.query('INSERT INTO sections (id, project_id, name, position) VALUES ($1,$2,$3,$4)', [
        id,
        projectId,
        name,
        position,
      ]);
    });
    return { id, projectId, name, position, taskCount: 0, doneCount: 0 };
  }

  async updateSection(lens: Lens, id: string, raw: unknown) {
    const s = await this.section(lens, id);
    const b = asBody(raw);
    const name = str(b, 'name') ?? s.name;
    if (name === '' || name.length > 120) bad('name has 1 to 120 characters');
    const position = num(b, 'position');
    await this.db.tx(async (tx) => {
      if (position !== undefined && position !== s.position) {
        // Take it out of the order, then slide the others to make room.
        await tx.query(
          'UPDATE sections SET position = position - 1 WHERE project_id = $1 AND position > $2',
          [s.project_id, s.position],
        );
        await tx.query(
          'UPDATE sections SET position = position + 1 WHERE project_id = $1 AND position >= $2 AND id <> $3',
          [s.project_id, position, id],
        );
        await tx.query('UPDATE sections SET position = $2 WHERE id = $1', [id, position]);
      }
      await tx.query('UPDATE sections SET name = $2 WHERE id = $1', [id, name]);
    });
    return (await this.sections(lens, s.project_id)).find((x) => x.id === id);
  }

  async deleteSection(lens: Lens, id: string, moveTo?: string) {
    const s = await this.section(lens, id);
    if (moveTo) {
      const { rows } = UUID.test(moveTo)
        ? await this.db.query('SELECT 1 FROM sections WHERE id = $1 AND project_id = $2 AND id <> $3', [
            moveTo,
            s.project_id,
            id,
          ])
        : { rows: [] };
      if (!rows.length) throw new BadRequestException('moveTo is not another section of this project');
    }
    await this.db.tx(async (tx) => {
      if (moveTo) await tx.query('UPDATE tasks SET section_id = $2 WHERE section_id = $1', [id, moveTo]);
      await tx.query('DELETE FROM sections WHERE id = $1', [id]);
      await tx.query('UPDATE sections SET position = position - 1 WHERE project_id = $1 AND position > $2', [
        s.project_id,
        s.position,
      ]);
    });
  }

  // ---- labels ----

  async labels(lens: Lens, projectId: string) {
    await this.projects.viewable(lens, projectId);
    const { rows } = await this.db.query<{ id: string; project_id: string; name: string; color: string }>(
      'SELECT id, project_id, name, color FROM labels WHERE project_id = $1 ORDER BY lower(name)',
      [projectId],
    );
    return rows.map((l) => ({ id: l.id, projectId: l.project_id, name: l.name, color: l.color }));
  }

  private readLabel(raw: unknown) {
    const b = asBody(raw);
    const name = str(b, 'name', true) as string;
    const color = str(b, 'color', true) as string;
    if (name.length > 40) bad('name is at most 40 characters');
    if (!COLOR.test(color)) bad('color is #rrggbb');
    return { name, color };
  }

  async createLabel(lens: Lens, projectId: string, raw: unknown) {
    await this.projects.forChange(lens, projectId, 'editor');
    const { name, color } = this.readLabel(raw);
    const id = newId();
    try {
      await this.db.query('INSERT INTO labels (id, project_id, name, color) VALUES ($1,$2,$3,$4)', [
        id,
        projectId,
        name,
        color,
      ]);
    } catch (err) {
      if ((err as { code?: string }).code === '23505')
        throw new ConflictException('this label name is already used in the project');
      throw err;
    }
    return { id, projectId, name, color };
  }

  private async label(lens: Lens, id: string) {
    const { rows } = UUID.test(id)
      ? await this.db.query<{ id: string; project_id: string }>(
          'SELECT id, project_id FROM labels WHERE id = $1',
          [id],
        )
      : { rows: [] };
    if (!rows[0]) throw new ForbiddenException('not allowed');
    await this.projects.forChange(lens, rows[0].project_id, 'editor');
    return rows[0];
  }

  async updateLabel(lens: Lens, id: string, raw: unknown) {
    const l = await this.label(lens, id);
    const { name, color } = this.readLabel(raw);
    try {
      await this.db.query('UPDATE labels SET name = $2, color = $3 WHERE id = $1', [id, name, color]);
    } catch (err) {
      if ((err as { code?: string }).code === '23505')
        throw new ConflictException('this label name is already used in the project');
      throw err;
    }
    return { id, projectId: l.project_id, name, color };
  }

  async deleteLabel(lens: Lens, id: string) {
    await this.label(lens, id);
    await this.db.query('DELETE FROM labels WHERE id = $1', [id]);
  }
}
