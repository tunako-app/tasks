import { Inject, Injectable } from '@nestjs/common';
import { formatUrn } from '@tunako/contracts';
import { TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';

/** `urn:tunako:<org>:tasks:<type>:<id>` for the objects of this app. */
@Injectable()
export class Urns {
  constructor(@Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig) {}

  task = (id: string) => formatUrn({ org: this.cfg.org, app: 'tasks', type: 'task', id });
  project = (id: string) => formatUrn({ org: this.cfg.org, app: 'tasks', type: 'project', id });
  employee = (id: string) => formatUrn({ org: this.cfg.org, app: 'people', type: 'employee', id });
  folder = (id: string) => formatUrn({ org: this.cfg.org, app: 'drive', type: 'folder', id });
  user = (id: string) => formatUrn({ org: this.cfg.org, app: 'id', type: 'user', id });
}

/** The id at the end of a URN, whatever its type. */
export const idOfUrn = (urn: string): string => urn.split(':').slice(-1)[0];
