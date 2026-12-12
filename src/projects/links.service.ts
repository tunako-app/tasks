import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { parseUrn } from '@tunako/contracts';
import { Fga, type Tuple } from '@tunako/nest';
import type { Lens, Member } from '../access';
import { SettingsService } from '../admin/settings.service';
import { Peers } from '../peers';
import { Urns } from '../urns';

interface Wanted {
  drive: boolean;
  chat: boolean;
}

export interface Made {
  driveFolderUrn: string | null;
  chatChannelUrn: string | null;
  warnings: string[];
}

/**
 * The Drive folder and the Chat channel a project may be made with (TSK-07, TSK-08). Each only when the app is
 * enabled and the admin offers it, each with the creator's token, each best effort: a project is never refused
 * because Chat or Drive was away, the creation answers with `warnings` instead.
 */
@Injectable()
export class ProjectLinks {
  constructor(
    private readonly peers: Peers,
    private readonly settings: SettingsService,
    private readonly fga: Fga,
    private readonly urns: Urns,
  ) {}

  async create(
    p: { id: string; name: string; members: Member[]; ownerId: string },
    want: Wanted,
    token?: string,
  ): Promise<Made> {
    const made: Made = { driveFolderUrn: null, chatChannelUrn: null, warnings: [] };
    const offer = await this.settings.get();
    if (want.drive) {
      if (!offer.offerDriveFolder || !this.peers.enabled('drive'))
        made.warnings.push('Drive is not offered: no folder was made');
      else made.driveFolderUrn = await this.folder(p.name, token, made.warnings);
    }
    if (want.chat) {
      if (!offer.offerChatChannel || !this.peers.enabled('chat'))
        made.warnings.push('Chat is not offered: no channel was made');
      else made.chatChannelUrn = await this.channel(p, token, made.warnings);
    }
    return made;
  }

  /** A folder in the creator's personal space, named after the project. */
  private async folder(name: string, token: string | undefined, warnings: string[]): Promise<string | null> {
    try {
      const spaces = await this.peers.call<Array<{ id: string; spaceKind?: string | null }>>(
        'drive',
        token,
        'GET',
        '/api/folders',
      );
      const parent = spaces.body?.find?.((s) => s.spaceKind === 'personal');
      if (spaces.status !== 200 || !parent) throw new Error('no personal space');
      const res = await this.peers.call<{ id: string; urn?: string }>(
        'drive',
        token,
        'POST',
        '/api/folders',
        { name, parentId: parent.id },
      );
      if (res.status !== 201) throw new Error(`Drive answered ${res.status}`);
      return res.body.urn ?? this.urns.folder(res.body.id);
    } catch (err) {
      warnings.push(`The Drive folder could not be made (${(err as Error).message})`);
      return null;
    }
  }

  private async channel(
    p: { id: string; name: string; members: Member[]; ownerId: string },
    token: string | undefined,
    warnings: string[],
  ): Promise<string | null> {
    const users = [
      ...new Set([p.ownerId, ...p.members.filter((m) => m.subjectType === 'user').map((m) => m.subjectId)]),
    ];
    try {
      const res = await this.peers.call<{ urn: string }>('chat', token, 'POST', '/api/channels', {
        name: channelName(p.name),
        description: p.name,
        visibility: 'private',
        memberIds: users.slice(0, 500),
        teamIds: p.members
          .filter((m) => m.subjectType === 'team')
          .map((m) => m.subjectId)
          .slice(0, 20),
        linkedProjectUrn: this.urns.project(p.id),
        // The files of the project live in its Drive folder, not in a second one.
        createDriveFolder: false,
      });
      if (res.status !== 201) throw new Error(`Chat answered ${res.status}`);
      return res.body.urn;
    } catch (err) {
      warnings.push(`The Chat channel could not be made (${(err as Error).message})`);
      return null;
    }
  }

  /** The folder is editable by the project's editors and readable by everyone who views it. */
  tuples(projectId: string, spec: { driveFolderUrn?: string | null }): Tuple[] {
    const folder = spec.driveFolderUrn ? parseUrn(spec.driveFolderUrn) : null;
    if (!folder) return [];
    const object = `folder:${folder.id}`;
    return [
      { user: `project:${projectId}#can_edit`, relation: 'editor', object },
      { user: `project:${projectId}#viewer`, relation: 'reader', object },
    ];
  }

  /** `null` unlinks; a URN links an existing folder or channel the caller may edit or be in. */
  async relink(lens: Lens, type: 'folder' | 'channel', value: unknown): Promise<string | null> {
    if (value === null) return null;
    if (typeof value !== 'string') throw new BadRequestException(`the ${type} link is a URN or null`);
    const p = parseUrn(value);
    if (!p || p.type !== type || p.app !== (type === 'folder' ? 'drive' : 'chat'))
      throw new BadRequestException(`not a ${type === 'folder' ? 'Drive folder' : 'Chat channel'} URN`);
    const ok = await this.fga.check(
      `user:${lens.userId}`,
      type === 'folder' ? 'can_edit' : 'member',
      `${type}:${p.id}`,
    );
    if (!ok) throw new ForbiddenException(`you may not edit that ${type}`);
    return value;
  }
}

/** The name of a Chat channel: lower case, no space, 80 characters at most. */
export function channelName(project: string): string {
  const slug = project
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return slug || 'projet';
}
