import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { TunakoEvent } from '@tunako/contracts';
import { Events } from '@tunako/nest';
import type { PoolClient } from 'pg';
import { HandoverService } from './handover.service';
import { LifecycleService } from './lifecycle.service';

export const INBOUND_DURABLE = 'tasks-inbound';

/**
 * What the other apps tell Tasks: People's arrivals and departures, ID's accounts (names, disabled, back) and
 * groups, Chat's archived channels. The lifecycle handlers make their own transactions (they write several
 * things and publish events): a redelivery is harmless because each one is idempotent per record.
 */
@Injectable()
export class InboundConsumers implements OnModuleInit {
  constructor(
    private readonly events: Events,
    private readonly lifecycle: LifecycleService,
    private readonly handover: HandoverService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.events.subscribe({
      durable: INBOUND_DURABLE,
      subjects: [
        'app.tunako.people.employee.joined',
        'app.tunako.people.employee.left',
        'app.tunako.id.user.created',
        'app.tunako.id.user.disabled',
        'app.tunako.id.user.enabled',
        'app.tunako.id.team.created',
        'app.tunako.chat.channel.archived',
      ],
      handler: (e, tx) => this.handle(e, tx),
    });
  }

  async handle(event: TunakoEvent, tx: PoolClient): Promise<void> {
    const data = event.data as never as Record<string, string>;
    switch (event.type) {
      case 'app.tunako.people.employee.joined':
        return this.lifecycle.arrival(data as never);
      case 'app.tunako.people.employee.left':
        return this.lifecycle.departure(data as never);
      case 'app.tunako.id.user.created':
        await tx.query(
          `INSERT INTO directory_users (user_id, name, email, kind) VALUES ($1,$2,$3,$4)
           ON CONFLICT (user_id) DO UPDATE SET name = $2, email = $3, kind = coalesce($4, directory_users.kind)`,
          [data.userId, data.name, data.email ?? null, data.kind ?? null],
        );
        return;
      case 'app.tunako.id.user.disabled':
        // A departure is the leaver checklist's business (People tells us to whom); the rest waits for an owner.
        if (data.reason === 'departed') {
          await tx.query('UPDATE directory_users SET disabled = true WHERE user_id = $1', [data.userId]);
          return;
        }
        return this.handover.accountDisabled(data.userId);
      case 'app.tunako.id.user.enabled':
        return this.handover.accountEnabled(data.userId);
      case 'app.tunako.id.team.created':
        await tx.query(
          'INSERT INTO directory_teams (team_id, name) VALUES ($1, $2) ON CONFLICT (team_id) DO UPDATE SET name = $2',
          [String(data.teamUrn).split(':').pop(), data.name],
        );
        return;
      case 'app.tunako.chat.channel.archived':
        await tx.query('UPDATE projects SET chat_channel_archived = true WHERE chat_channel_urn = $1', [
          data.channelUrn,
        ]);
        return;
    }
  }
}
